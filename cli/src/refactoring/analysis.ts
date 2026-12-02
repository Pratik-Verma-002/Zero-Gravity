import { createHash } from "node:crypto";
import type { CodeIntel } from "../intelligence/code-intel";
import { isTestPath } from "../indexing/indexer";
import { findCycles } from "../intelligence/graph";
import { mask } from "../intelligence/mask";
import { styleFor } from "../intelligence/references";

export interface Suggestion {
  kind: "unused-export" | "duplicate" | "large-module" | "long-function" | "cycle" | "naming" | "modernize";
  title: string;
  path: string;
  line: number;
  /** Facts the suggestion is based on. */
  evidence: string;
  /** What a person could do. zg changes nothing by itself. */
  action: string;
  confidence: "likely" | "possible";
}

/** Structure-only languages: their "symbols" are keys and selectors, not code that can be unused. */
const DATA_LANGS = new Set(["json", "html", "css"]);
const ENTRY = /(^|\/)(index|main|app|cli|server|__init__|__main__)\.[a-z]+$/;

/** Suggestions backed by index evidence. Each says what it is based on; none is applied automatically. */
export async function analyzeRefactoring(intel: CodeIntel, o: { path?: string; signal?: AbortSignal } = {}): Promise<Suggestion[]> {
  const data = await intel.data(o.signal);
  const graph = await intel.graph(o.signal);
  const out: Suggestion[] = [];
  const files = Object.values(data.files).filter((f) => !o.path || f.path === o.path || f.path.startsWith(`${o.path.replace(/\/$/, "")}/`));

  // Unused exports: exported name never imported by another file and never mentioned in another file's terms.
  for (const f of files) {
    if (isTestPath(f.path) || ENTRY.test(f.path) || DATA_LANGS.has(f.language)) continue;
    for (const s of f.symbols) {
      if (!s.exported || s.container) continue;
      const lower = s.name.toLowerCase();
      const importedElsewhere = Object.values(data.files).some((g) => g.path !== f.path && (g.imports.some((i) => i.names.includes(s.name)) || g.terms[lower] !== undefined));
      if (!importedElsewhere) out.push({ kind: "unused-export", title: `Exported ${s.kind} "${s.name}" is not used by any other indexed file`, path: f.path, line: s.line, evidence: `no other indexed file imports or mentions "${s.name}" (checked ${Object.keys(data.files).length - 1} files)`, action: "If it is not part of a public API, stop exporting it or remove it. Dynamic use and external consumers are invisible to zg.", confidence: "possible" });
    }
  }

  // Large modules and long functions.
  for (const f of files) {
    if (isTestPath(f.path)) continue;
    if (f.lines > 600) out.push({ kind: "large-module", title: `${f.path} is ${f.lines} lines and defines ${f.symbols.length} symbols`, path: f.path, line: 1, evidence: `${f.lines} lines, ${f.symbols.length} symbols`, action: "Consider splitting it by responsibility (group related symbols into new modules and re-export from the old one).", confidence: "possible" });
    for (const s of f.symbols) if ((s.kind === "function" || s.kind === "method") && s.endLine - s.line + 1 > 80) out.push({ kind: "long-function", title: `${s.name} is ${s.endLine - s.line + 1} lines long`, path: f.path, line: s.line, evidence: `lines ${s.line}-${s.endLine}`, action: "Look for steps that can be extracted into well-named helpers.", confidence: "possible" });
  }

  // Import cycles.
  for (const c of findCycles(graph)) if (!o.path || c.some((p: string) => p.startsWith(o.path!))) out.push({ kind: "cycle", title: `${c.length} files import each other in a loop`, path: c[0]!, line: 1, evidence: c.join(" -> "), action: "Move the shared parts into a third module that both import.", confidence: "likely" });

  // Duplicate function bodies (same text after whitespace/comment removal, >= 6 meaningful lines).
  const seen = new Map<string, { path: string; name: string; line: number }>();
  for (const f of files) {
    if (isTestPath(f.path)) continue;
    const text = await intel.read(f.path);
    if (text === null) continue;
    const adapter = intel.languages.detect(f.path);
    const masked = mask(text, styleFor(adapter?.id ?? ""), true).split(/\r?\n/);
    for (const s of f.symbols) {
      if (s.kind !== "function" && s.kind !== "method") continue;
      const body = masked.slice(s.line, s.endLine).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
      if (body.length < 6) continue;
      const h = createHash("sha1").update(body.join("\n")).digest("hex");
      const prev = seen.get(h);
      if (prev && prev.path !== f.path) out.push({ kind: "duplicate", title: `${s.name} has the same body as ${prev.name} in ${prev.path}:${prev.line}`, path: f.path, line: s.line, evidence: `${body.length} identical non-blank lines (comments ignored)`, action: "Consider one shared function used by both.", confidence: "likely" });
      else if (!prev) seen.set(h, { path: f.path, name: s.name, line: s.line });
    }
  }

  // Modernize (JS/TS only, text patterns).
  for (const f of files) {
    if (f.language !== "typescript" && f.language !== "javascript") continue;
    const text = await intel.read(f.path);
    if (text === null) continue;
    text.split(/\r?\n/).forEach((l, i) => {
      if (/^\s*var\s+\w/.test(l)) out.push({ kind: "modernize", title: "`var` declaration", path: f.path, line: i + 1, evidence: l.trim().slice(0, 120), action: "Use const (or let if reassigned).", confidence: "likely" });
      else if (f.path.endsWith(".ts") && /^\s*(const|let|var)\s.*=\s*require\(["'][^"']+["']\)/.test(l)) out.push({ kind: "modernize", title: "require() in a TypeScript file", path: f.path, line: i + 1, evidence: l.trim().slice(0, 120), action: "Use an import statement.", confidence: "possible" });
    });
  }
  const order = { cycle: 0, duplicate: 1, "large-module": 2, "long-function": 3, "unused-export": 4, naming: 5, modernize: 6 } as const;
  return out.sort((a, b) => order[a.kind] - order[b.kind] || (a.path < b.path ? -1 : 1) || a.line - b.line);
}

export function renderSuggestions(list: Suggestion[], perKind = 12): string {
  if (list.length === 0) return "No refactoring suggestions found from the index.";
  const counts = new Map<string, number>();
  for (const s of list) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const lines = [`${list.length} suggestion${list.length === 1 ? "" : "s"} (${[...counts].map(([k, n]) => `${k} ${n}`).join(", ")}). Text/index evidence; nothing is changed until you approve a change set:`, ""];
  const shown = new Map<string, number>();
  for (const s of list) {
    const n = shown.get(s.kind) ?? 0;
    if (n >= perKind) continue;
    shown.set(s.kind, n + 1);
    lines.push(`[${s.kind}] ${s.title}`, `  ${s.path}:${s.line}  (${s.confidence})`, `  evidence: ${s.evidence}`, `  ${s.action}`, "");
  }
  const hidden = list.length - [...shown.values()].reduce((a, b) => a + b, 0);
  if (hidden > 0) lines.push(`… ${hidden} more not shown (first ${perKind} of each kind). Narrow with a path: zg refactor --path <folder>.`);
  return lines.join("\n");
}
