import type { ChangeSet, FileOperation } from "../filesystem/operations";
import { FsError } from "../filesystem/filesystem-errors";
import type { FilesystemManager } from "../filesystem/filesystem-manager";
import { renderChangePreview, summaryLine } from "../filesystem/change-preview";
import { UserApproval } from "../filesystem/fs-permissions";
import type { GitManager } from "../git/git-manager";
import type { CodeIntel } from "../intelligence/code-intel";
import { renderArchitecture } from "../intelligence/architecture";
import type { AiDeps } from "../intelligence/ai-assist";
import { analyzeDependencies, renderDependencies } from "../dependencies/analyze";
import { analyzeFailure, type DebugReport } from "../debugging/analyze";
import { reviewDiffTargets, reviewFiles } from "../review/engine";
import { renderReview } from "../review/format";
import type { ReviewReport } from "../review/types";
import { analyzeRefactoring, renderSuggestions } from "../refactoring/analysis";
import { buildRenameOperations } from "../refactoring/rename";
import { discoverTests, renderTestOverview } from "../testing/detect";
import { generateTest, suggestEdgeCases } from "../testing/generate";
import { draftDoc, draftOperations, type DocKind } from "../documentation/generate";
import type { LspManager, Answer } from "../lsp/manager";
import { aiReview, explainFile, explainSymbol, planWorkflow, suggestRefactor } from "./ai";
import { impactOf } from "./impact";
import { redactSecrets } from "../utils/redact";

export interface PendingChange {
  id: string;
  title: string;
  set: ChangeSet;
  preview: string;
  /** Things to know before approving (for example "this is a textual rename"). */
  warnings: string[];
}

export class AdvancedError extends Error {
  readonly hint: string | undefined;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = "AdvancedError";
    this.hint = hint;
  }
}

export interface AdvancedDeps {
  intel: CodeIntel;
  lsp: LspManager;
  fs: FilesystemManager;
  git: () => GitManager | null;
  ai: AiDeps;
  width?: () => number;
}

export interface Reply {
  text: string;
  pending?: PendingChange;
}

const out = (t: string): string => redactSecrets(t);
/** How long a finished index refresh is reused (see #refresh). */
export const REFRESH_WINDOW_MS = 2_000;

/**
 * The one place the advanced commands (CLI and chat) get their answers from. Reads go through the Phase 6 reader; every change is
 * only PLANNED here (Phase 6 change set with a diff). Applying needs an explicit approval call, and nothing is ever run.
 */
export class AdvancedService {
  readonly #d: AdvancedDeps;
  readonly #pending = new Map<string, PendingChange>();

  constructor(d: AdvancedDeps) {
    this.#d = d;
  }

  get intel(): CodeIntel {
    return this.#d.intel;
  }

  get lsp(): LspManager {
    return this.#d.lsp;
  }

  get #w(): number {
    return Math.max(40, Math.min(100, this.#d.width?.() ?? 80));
  }

  pending(id?: string): PendingChange | undefined {
    return id ? this.#pending.get(id) : [...this.#pending.values()].pop();
  }

  discard(id: string): boolean {
    return this.#pending.delete(id);
  }

  async #stage(title: string, operations: FileOperation[], warnings: string[]): Promise<PendingChange> {
    if (operations.length === 0) throw new AdvancedError("There is nothing to change.");
    let set: ChangeSet;
    try {
      set = await this.#d.fs.plan(operations);
    } catch (e) {
      if (e instanceof FsError) throw new AdvancedError(e.message, e.hint);
      throw e;
    }
    const p: PendingChange = { id: set.id, title, set, preview: renderChangePreview(set, { backups: this.#d.fs.settings.backups }), warnings };
    this.#pending.set(set.id, p);
    return p;
  }

  /** Applies a staged change set after explicit approval. Phase 6 checks that files are unchanged since the preview and keeps backups. */
  async apply(id: string, o: { confirmDelete?: boolean } = {}): Promise<string> {
    const p = this.#pending.get(id);
    if (!p) throw new AdvancedError("That change is no longer pending (it was applied, discarded, or this session restarted). Run the command again.");
    try {
      const r = await this.#d.fs.apply(p.set, UserApproval.grant(p.id, o.confirmDelete === true));
      this.#pending.delete(id);
      this.#stale = true;
      this.#d.intel.indexer.update({ persist: this.#d.intel.settings.indexing.enabled }).catch(() => undefined);
      return [`Applied: ${summaryLine(p.set)}`, ...r.applied.map((a) => `  ${a.kind} ${a.path}`), r.backup ? `Backup of the originals: ${r.backup.id} (undo with /fs restore ${r.backup.id} or zg's restore command).` : "No backup was made.", "Nothing was run. Run your tests through approved command execution (/exec) to check the result."].join("\n");
    } catch (e) {
      if (e instanceof FsError) throw new AdvancedError(e.message, e.hint);
      throw e;
    }
  }

  // ---------- index ----------
  async index(o: { rebuild?: boolean; clear?: boolean; status?: boolean; signal?: AbortSignal; onProgress?: (d: number, t: number) => void }): Promise<string> {
    const i = this.#d.intel;
    this.#stale = true;
    if (o.clear) {
      const r = await i.indexer.clear();
      return r.cleared ? "Index cleared. Your files were not touched." : "There was no index to clear.";
    }
    if (o.status) return renderStatus(await i.indexer.status());
    const on = i.settings.indexing.enabled;
    const r = await i.index({ persist: on, rebuild: o.rebuild === true, ...(o.signal ? { signal: o.signal } : {}), ...(o.onProgress ? { onProgress: o.onProgress } : {}) });
    const lines = [`${o.rebuild ? "Rebuilt" : "Updated"} the index: ${r.total} files (${r.added} new, ${r.changed} changed, ${r.removed} removed, ${r.unchanged} unchanged) in ${r.durationMs} ms.`];
    if (r.cancelled) lines.push("Cancelled before finishing; nothing was saved from this run.");
    if (r.truncated) lines.push(`Stopped at the file limit (advanced.indexing.maxFiles). Some files are not indexed.`);
    const sk = Object.entries(r.skipped).map(([k, n]) => `${n} ${k}`).join(", ");
    if (sk) lines.push(`Skipped: ${sk}.`);
    lines.push(on ? "Saved in zg's data folder (file text and secrets are never stored)." : "Not saved: indexing is off, so this index lives only for this command. To keep one: zg config set advanced.indexing.enabled true");
    return lines.join("\n");
  }

  #lastRefresh = 0;
  #stale = true;

  /**
   * Bring the saved index up to date before answering. A full re-check stats every file, so repeated questions within a few
   * seconds reuse the result, unless zg itself changed files in between (apply marks the index stale). The window is short on
   * purpose: edits made by other programs show up within REFRESH_WINDOW_MS.
   */
  async #refresh(signal?: AbortSignal): Promise<void> {
    const i = this.#d.intel;
    if (!i.settings.indexing.enabled) return;
    if (!this.#stale && Date.now() - this.#lastRefresh < REFRESH_WINDOW_MS) return;
    const r = await i.index({ persist: true, ...(signal ? { signal } : {}) });
    if (!r.cancelled) {
      this.#lastRefresh = Date.now();
      this.#stale = false;
    }
  }

  // ---------- analyze ----------
  async analyze(o: { file?: string; architecture?: boolean; dependencies?: boolean; signal?: AbortSignal }): Promise<string> {
    await this.#refresh(o.signal);
    const i = this.#d.intel;
    if (o.dependencies) return out(renderDependencies(await analyzeDependencies(i, o.signal ? { signal: o.signal } : {}), this.#w));
    if (o.file) {
      const f = await i.file(o.file);
      if (!f) throw new AdvancedError(`${o.file} is not in the index (unknown path, unsupported type, ignored or protected).`, "Check the path (relative to the project) or run `zg index`.");
      const imp = await impactOf(i, f.path);
      const g = await i.graph(o.signal);
      const lines = [`${f.path}  (${f.language}, ${f.lines} lines)`, "", `Symbols (${f.symbols.length}):`, ...f.symbols.slice(0, 60).map((s) => `  ${String(s.line).padStart(5)}  ${s.kind.padEnd(9)} ${s.container ? `${s.container}.` : ""}${s.name}${s.exported ? "  (exported)" : ""}`), "", `Imports (${f.imports.length}): ${f.imports.map((x) => x.spec).slice(0, 25).join(", ") || "none"}`, `Resolved project imports: ${(g.imports.get(f.path) ?? []).join(", ") || "none"}`, `Imported by: ${(g.importers.get(f.path) ?? []).slice(0, 20).join(", ") || "nobody in the index"}`, "", imp.summary, "", "Method: text patterns over the file (not a compiler)."];
      return out(lines.join("\n"));
    }
    const a = await i.architecture(o.signal);
    void o.architecture;
    return out(renderArchitecture(a).join("\n"));
  }

  // ---------- search ----------
  async search(query: string, o: { symbol?: boolean; limit?: number; includeTests?: boolean; signal?: AbortSignal } = {}): Promise<string> {
    await this.#refresh(o.signal);
    const i = this.#d.intel;
    if (o.symbol) {
      const hits = await i.symbols(query, { limit: o.limit ?? 25 });
      if (hits.length === 0) return `No symbol matches "${query}" in the index. This is a name search over declarations found by text patterns; try \`zg search ${query}\` for keywords.`;
      const refs = hits.some((h) => h.match === "exact") ? await i.references(query, { maxResults: 200, ...(o.signal ? { signal: o.signal } : {}) }) : null;
      const lines = [`${hits.length} symbol${hits.length === 1 ? "" : "s"} matching "${query}" (index, text patterns - not semantic):`, ...hits.map((h) => `  ${h.path}:${h.symbol.line}  ${h.symbol.kind} ${h.symbol.container ? `${h.symbol.container}.` : ""}${h.symbol.name}  [${h.match}]${h.symbol.exported ? " exported" : ""}`)];
      if (refs) lines.push("", `Textual mentions of "${query}": ${refs.references.length}${refs.truncated ? "+" : ""} in ${new Set(refs.references.map((r) => r.path)).size} files. ${refs.caveat}`);
      return out(lines.join("\n"));
    }
    const hits = await i.search(query, { limit: o.limit ?? 20, includeTests: o.includeTests !== false });
    if (hits.length === 0) return `No files match "${query}". This is a keyword search over the index (words and symbol names, not meaning).`;
    return out([`${hits.length} file${hits.length === 1 ? "" : "s"} for "${query}" (keyword + symbol index, ranked by term matches; not semantic search):`, ...hits.flatMap((h) => [`  ${h.path}  [${h.matchedTerms.join(", ")}]${h.isTest ? " (test)" : ""}`, ...h.symbols.slice(0, 3).map((s) => `      ${s.line}: ${s.kind} ${s.name}`)])].join("\n"));
  }

  // ---------- explain ----------
  async explain(o: { file?: string; symbol?: string }, signal: AbortSignal): Promise<string> {
    await this.#refresh(signal);
    if (!o.file && !o.symbol) throw new AdvancedError("Say what to explain: a file (zg explain src/app.ts) or --symbol <name>.");
    const r = o.symbol ? await explainSymbol(this.#d.ai, this.#d.intel, o.symbol, signal) : await explainFile(this.#d.ai, this.#d.intel, o.file!, signal);
    if (!r.ok) throw new AdvancedError(r.error);
    return out(`${r.text}\n\n(Written by the AI from the file text plus index facts; zg did not run the code.)`);
  }

  // ---------- debug ----------
  async debug(o: { text?: string; file?: string; signal?: AbortSignal }): Promise<string> {
    await this.#refresh(o.signal);
    const i = this.#d.intel;
    let text = o.text ?? "";
    if (o.file) {
      const adapter = i.languages.detect(o.file);
      const isLog = /\.(log|txt|out)$/i.test(o.file) || !adapter;
      if (!isLog) {
        const d = await this.#d.lsp.diagnostics(o.file, o.signal);
        const rev = await reviewFiles(i, [{ path: o.file }], o.file, o.signal ? { signal: o.signal } : {});
        const lines = [`Checking ${o.file} (${d.method}${d.server ? `: ${d.server}` : ""})`];
        if (d.method.startsWith("semantic")) lines.push(d.items.length ? `${d.items.length} diagnostic(s):` : "The language server reports no problems.", ...d.items.map((x) => `  ${x.path}:${x.line}:${x.column} ${x.severity}${x.code ? ` ${x.code}` : ""}: ${x.message}`));
        else lines.push("No language server answered, and zg does not compile code, so no compiler diagnostics are available for this file.", d.note ?? "", "To debug a failure, give zg its output: run the failing command via /exec, or pipe it: <command> 2>&1 | zg debug");
        if (rev.findings.length) lines.push("", "Suspicious patterns found by zg's rules:", ...rev.findings.slice(0, 15).map((f) => `  ${f.path}:${f.line} [${f.severity}/${f.confidence}] ${f.title}`));
        return out(lines.join("\n"));
      }
      const t = await i.read(o.file);
      if (t === null) throw new AdvancedError(`${o.file} cannot be read (missing, protected, binary or too large).`);
      text = t;
    }
    if (!text.trim()) throw new AdvancedError("There is no error output to analyze.", "Pipe it in (<command> 2>&1 | zg debug), pass a saved log with --file, or use /debug in chat after a failed /exec run.");
    return out(renderDebug(await analyzeFailure(i, text.slice(-200_000), o.signal ? { signal: o.signal } : {})));
  }

  // ---------- review ----------
  async review(o: { staged?: boolean; diff?: boolean; files?: string[]; ai?: boolean; signal: AbortSignal }): Promise<{ text: string; report: ReviewReport }> {
    await this.#refresh(o.signal);
    const i = this.#d.intel;
    let report: ReviewReport;
    if (o.files?.length) report = await reviewFiles(i, o.files.map((p) => ({ path: p })), o.files.join(", "), { signal: o.signal });
    else {
      const git = this.#d.git();
      if (!git) throw new AdvancedError("Reviewing changes needs Git, and Git is not available for this project.", "Review specific files instead: zg review <files...>");
      const diff = await git.diff(o.staged ? { kind: "staged" } : { kind: "working" });
      if (diff.files.length === 0) throw new AdvancedError(o.staged ? "Nothing is staged." : "There are no uncommitted changes to review.");
      report = await reviewFiles(i, reviewDiffTargets(diff), `${diff.title} (${diff.filesChanged} files, added lines only)`, { signal: o.signal });
      for (const f of diff.files) if (f.hidden) report.skipped.push({ path: f.path, reason: f.hidden });
    }
    if (o.ai) {
      for (const p of [...new Set(report.findings.map((f) => f.path).concat(o.files ?? []))].slice(0, 5)) {
        const r = await aiReview(this.#d.ai, i, p, o.signal);
        if (r.ok) report.findings.push(...r.findings);
        else report.notices.push(`AI review of ${p} failed: ${r.error}`);
      }
      report.notices.push("Findings marked 'written by the model' are the AI's opinion and were not verified by zg.");
    }
    return { text: out(renderReview(report, this.#w)), report };
  }

  // ---------- refactor ----------
  async refactor(o: { symbol?: string; to?: string; path?: string; ai?: boolean; signal: AbortSignal }): Promise<Reply> {
    await this.#refresh(o.signal);
    const i = this.#d.intel;
    if (o.symbol && o.to) {
      const defs = (await i.symbols(o.symbol, { limit: 20 })).filter((h) => h.symbol.name === o.symbol);
      if (defs.length === 0) throw new AdvancedError(`No symbol "${o.symbol}" in the index.`, "Check the spelling: zg search --symbol " + o.symbol);
      if (defs.length > 1) throw new AdvancedError(`"${o.symbol}" is defined in ${defs.length} places (${defs.map((d) => `${d.path}:${d.symbol.line}`).join(", ")}). Renaming by name would change all of them.`, "Use your editor's language-server rename, or pass the file: --path <file> after making the name unique.");
      const d = defs[0]!;
      const text = await i.read(d.path);
      const line = text?.split(/\r?\n/)[d.symbol.line - 1] ?? "";
      const col = line.indexOf(o.symbol) + 1;
      if (col < 1) throw new AdvancedError(`Could not find "${o.symbol}" on line ${d.symbol.line} of ${d.path}; the file may have changed. Run \`zg index\`.`);
      const ans = await this.#d.lsp.renamePreview(d.path, d.symbol.line, col, o.to, o.signal);
      let plan;
      try {
        plan = await buildRenameOperations(i, ans.items, { oldName: o.symbol, newName: o.to });
      } catch (e) {
        throw new AdvancedError((e as Error).message);
      }
      const warnings = [...plan.warnings];
      warnings.unshift(ans.method.startsWith("semantic") ? `Edits come from the language server (${ans.server}).` : "These edits are TEXTUAL: every code mention of the exact name, including same-named things in other scopes or files. Read the diff carefully; comments and strings are not changed.");
      if (ans.note) warnings.push(ans.note);
      const p = await this.#stage(`rename ${o.symbol} -> ${o.to}`, plan.operations, warnings);
      return { text: out([`Rename ${o.symbol} -> ${o.to}: ${plan.occurrences} occurrence(s) in ${plan.files} file(s) (${ans.method}).`, ...warnings.map((w) => `! ${w}`), "", p.preview, "", `Nothing is changed yet. Approve with: /refactor apply ${p.id}   (or discard: /refactor discard ${p.id})`].join("\n")), pending: p };
    }
    if (o.ai && o.path) {
      const r = await suggestRefactor(this.#d.ai, i, o.path, o.signal);
      if (!r.ok) throw new AdvancedError(r.error);
      return { text: out(`${r.text}\n\n(AI suggestions; no file was changed. To apply a rename use: /refactor --symbol <name> --to <new>.)`) };
    }
    return { text: out(renderSuggestions(await analyzeRefactoring(i, { ...(o.path ? { path: o.path } : {}), signal: o.signal }))) };
  }

  // ---------- tests ----------
  async testDiscover(o: { analyze?: boolean; signal?: AbortSignal } = {}): Promise<string> {
    await this.#refresh(o.signal);
    return out(renderTestOverview(await discoverTests(this.#d.intel, o.signal ? { signal: o.signal } : {}), o.analyze ? { analyze: true } : {}));
  }

  async testGenerate(file: string, o: { out?: string; signal: AbortSignal }): Promise<Reply> {
    await this.#refresh(o.signal);
    const g = await generateTest(this.#d.ai, this.#d.intel, file, o.signal);
    if (!g.ok) throw new AdvancedError(g.error);
    const ops: FileOperation[] = o.out ? [{ op: "create", path: o.out, content: g.test.content, createParents: true }] : g.test.operations;
    const edge = await suggestEdgeCases(this.#d.intel, file);
    const p = await this.#stage(`tests for ${file}`, ops, g.test.notes);
    return { text: out([`Draft test file for ${file}${g.test.framework ? ` (${g.test.framework})` : ""}:`, ...(edge.length ? ["Edge cases considered: " + edge.map((e) => `${e.symbol} (${e.cases.slice(0, 3).join(", ")})`).join("; ")] : []), "", p.preview, "", ...g.test.notes.map((n) => `! ${n}`), `Nothing is created yet. Approve with: /test apply ${p.id}   (or discard: /test discard ${p.id})`].join("\n")), pending: p };
  }

  // ---------- docs ----------
  async docsGenerate(kind: DocKind, o: { target?: string; out?: string; signal?: AbortSignal } = {}): Promise<Reply> {
    await this.#refresh(o.signal);
    let d;
    try {
      d = await draftDoc(this.#d.intel, kind, { ...(o.target ? { target: o.target } : {}), ...(o.signal ? { signal: o.signal } : {}) });
    } catch (e) {
      throw new AdvancedError((e as Error).message);
    }
    const { operations, path } = await draftOperations(this.#d.intel, d, o.out ? { out: o.out } : {});
    const p = await this.#stage(`${kind} doc`, operations, d.notes);
    return { text: out([`Draft ${kind} document for ${path} (built from: ${d.basis.join(", ")}):`, "", p.preview, "", ...d.notes.map((n) => `! ${n}`), `Nothing is written yet. Approve with: /docs apply ${p.id}   (or discard: /docs discard ${p.id})`].join("\n")), pending: p };
  }

  async plan(task: string, signal: AbortSignal): Promise<string> {
    await this.#refresh(signal);
    const r = await planWorkflow(this.#d.ai, this.#d.intel, task, signal);
    if (!r.ok) throw new AdvancedError(r.error);
    return out(`${r.text}\n\nContext used: ${(r.sources ?? []).slice(0, 12).join(", ") || "none"}\n(A plan only: no file was changed. Ask the assistant to make the edits, or use /refactor, /test generate and /docs generate, which all preview first.)`);
  }

  // ---------- lsp ----------
  async lspStatus(): Promise<string> {
    const i = this.#d.intel;
    const langs = (await i.facts()).languages.map((l) => l.id);
    const rows = await this.#d.lsp.status(langs);
    const lines = [`Language servers: ${this.#d.lsp.enabled ? "ON" : "OFF (turn on: zg config set advanced.lsp.enabled true)"}`, ""];
    for (const r of rows) lines.push(`  ${r.language.padEnd(11)} ${r.available ? `found: ${r.server} (${r.resolvedPath})` : r.server ? `not installed (${r.server})` : "no known server"}${!r.available && r.installHint ? `\n              install yourself: ${r.installHint}` : ""}`);
    lines.push("", "Without a server, zg uses its text-pattern index and labels those results 'textual'. zg never downloads or installs a server.");
    return out(lines.join("\n"));
  }
}

export function renderStatus(s: Awaited<ReturnType<CodeIntel["indexer"]["status"]>>): string {
  if (!s.exists) return "No index yet. Run `zg index` (needs advanced.indexing.enabled to be saved); other commands build a temporary one when needed.";
  const lines = [`Index: ${s.persisted ? "saved" : "in memory only (not saved)"}`, `Files: ${s.files}   Symbols: ${s.symbols}`, `Languages: ${Object.entries(s.languages).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}`, `Updated: ${s.updatedAt ?? "never"}`, `Changed since: ${s.stale === null ? "unknown" : `${s.stale} file(s)`}${s.stale ? " (run zg index to refresh)" : ""}`];
  const sk = Object.entries(s.skipped).map(([k, n]) => `${n} ${k}`).join(", ");
  if (sk) lines.push(`Skipped: ${sk}`);
  if (s.truncated) lines.push("Stopped at the file limit (advanced.indexing.maxFiles).");
  if (s.location) lines.push(`Location: ${s.location}`);
  return lines.join("\n");
}

export function renderDebug(r: DebugReport): string {
  const out2: string[] = [];
  if (r.groups.length === 0) out2.push("No recognizable errors found.");
  r.groups.forEach((g, n) => {
    out2.push(`${n + 1}. [${g.kind}] ${g.title}${g.count > 1 ? `  (x${g.count})` : ""}`);
    const first = g.items.find((d) => d.path);
    if (first) out2.push(`   at ${first.path}${first.line ? `:${first.line}` : ""}${first.column ? `:${first.column}` : ""}`);
    if (g.startHere) out2.push(`   start here: ${g.startHere.path}:${g.startHere.line} (${g.startHere.why})`);
    for (const l of g.leads) out2.push(`   lead: ${l}`);
    for (const s of g.snippets) for (const [k, l] of s.lines.entries()) out2.push(`   ${String(s.from + k).padStart(5)} | ${l}`);
    out2.push("");
  });
  if (r.parsed.stack.length) out2.push("Stack (inside your project first):", ...r.parsed.stack.filter((f) => f.inProject).slice(0, 8).map((f) => `   ${f.fn ?? "(anonymous)"}  ${f.path}:${f.line}`), "");
  out2.push("Plan:", ...r.plan.map((p, i) => `  ${i + 1}. ${p}`), "", r.notice);
  return out2.join("\n");
}

export type { Answer };
