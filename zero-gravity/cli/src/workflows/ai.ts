import type { CodeIntel } from "../intelligence/code-intel";
import { askModel, type AiDeps, type AiResult } from "../intelligence/ai-assist";
import { fenceUntrusted } from "../extensions/fence";
import type { Finding } from "../review/types";
import { createHash } from "node:crypto";

export const MAX_FILE_CHARS = 40_000;

async function fileBlock(intel: CodeIntel, rel: string): Promise<{ ok: true; block: string } | { ok: false; error: string }> {
  const t = await intel.read(rel);
  if (t === null) return { ok: false, error: `${rel} cannot be read (protected, binary, too large or missing).` };
  return { ok: true, block: fenceUntrusted(rel, t.length > MAX_FILE_CHARS ? `${t.slice(0, MAX_FILE_CHARS)}\n[cut at ${MAX_FILE_CHARS} characters]` : t) };
}

/** Plain-language explanation of a file. Uses index facts plus the file text; the model is told to stay within them. */
export async function explainFile(deps: AiDeps, intel: CodeIntel, rel: string, signal: AbortSignal): Promise<AiResult> {
  const b = await fileBlock(intel, rel);
  if (!b.ok) return b;
  const f = await intel.file(rel);
  const impact = await intel.impact(rel);
  const facts = [`Language: ${f?.language ?? "unknown"}`, `Imports: ${(f?.imports ?? []).map((i) => i.spec).slice(0, 30).join(", ") || "none"}`, `Imported by ${impact.length} file(s) (directly or indirectly): ${impact.slice(0, 15).map((i) => i.path).join(", ")}`, `Symbols: ${(f?.symbols ?? []).map((s) => `${s.kind} ${s.name}`).slice(0, 60).join("; ")}`].join("\n");
  return askModel(deps, "Explain what this file does for a developer new to it: purpose, main pieces, how it connects to the rest (use the facts given), and anything surprising. Be concise (under 300 words).", `${facts}\n\n${b.block}`, signal);
}

export async function explainSymbol(deps: AiDeps, intel: CodeIntel, name: string, signal: AbortSignal): Promise<AiResult | { ok: false; error: string }> {
  const hits = (await intel.symbols(name, { limit: 5 })).filter((h) => h.symbol.name === name);
  if (hits.length === 0) return { ok: false, error: `No symbol named "${name}" in the index. Run \`zg index\` or check the spelling (\`zg search --symbol ${name}\`).` };
  const h = hits[0]!;
  const t = await intel.read(h.path);
  if (t === null) return { ok: false, error: `${h.path} cannot be read.` };
  const body = t.split(/\r?\n/).slice(Math.max(0, h.symbol.line - 1), Math.min(h.symbol.endLine, h.symbol.line + 200)).join("\n");
  const refs = await intel.references(name, { maxResults: 20 });
  const use = refs.references.filter((r) => r.role === "usage").slice(0, 10).map((r) => `${r.path}:${r.line}  ${r.text.trim()}`);
  return askModel(deps, "Explain this symbol: what it does, its inputs/outputs, and how it is used (use the usage lines given). Be concise (under 250 words). If several symbols share the name, say you were shown the first.", `${hits.length > 1 ? `(${hits.length} symbols share this name; showing ${h.path}:${h.symbol.line})\n` : ""}${fenceUntrusted(`${h.path}:${h.symbol.line}`, body)}\n\nUsages (textual):\n${use.join("\n") || "(none found)"}`, signal);
}

/** Model-written review findings. They are labelled as unverified and can never be 'confirmed'. */
export async function aiReview(deps: AiDeps, intel: CodeIntel, rel: string, signal: AbortSignal): Promise<{ ok: true; findings: Finding[] } | { ok: false; error: string }> {
  const b = await fileBlock(intel, rel);
  if (!b.ok) return b;
  const text = (await intel.read(rel)) ?? "";
  const total = text.split(/\r?\n/).length;
  const r = await askModel(deps, 'Review this file for real defects (bugs, security problems, missing error handling). Output ONLY lines in the form: severity|line|title|explanation|suggestion  where severity is high, medium or low and line is the 1-based line number. Output NONE if there is nothing worth reporting. Do not report style preferences.', b.block, signal);
  if (!r.ok) return r;
  const findings: Finding[] = [];
  for (const raw of r.text.split(/\r?\n/)) {
    const p = raw.split("|").map((x) => x.trim());
    if (p.length < 5 || !/^(high|medium|low)$/i.test(p[0]!)) continue;
    const line = Number(p[1]);
    if (!Number.isInteger(line) || line < 1 || line > total) continue; // lines that do not exist are dropped, not guessed
    const ev = text.split(/\r?\n/)[line - 1]!.trim().slice(0, 200).replace(/(["'])[^"']{8,}\1/g, '"[redacted]"');
    findings.push({ id: createHash("sha1").update(`ai|${rel}|${raw}`).digest("hex").slice(0, 8), title: p[2]!.slice(0, 120), severity: p[0]!.toLowerCase() as Finding["severity"], path: rel, line, explanation: p[3]!.slice(0, 400), evidence: ev, suggestion: p.slice(4).join("|").slice(0, 300), confidence: "possible", origin: "ai" });
  }
  return { ok: true, findings };
}

/** Refactoring ideas for one file. Text only: no edits are made, and nothing is claimed to preserve behaviour. */
export async function suggestRefactor(deps: AiDeps, intel: CodeIntel, rel: string, signal: AbortSignal): Promise<AiResult> {
  const b = await fileBlock(intel, rel);
  if (!b.ok) return b;
  const impact = await intel.impact(rel);
  return askModel(deps, "Suggest up to 5 concrete refactorings for this file (extract function, split module, simplify, rename, remove dead code). For each give the line range, the reason, and the risk. Do not write the full new code and do not claim a change is safe without tests; mention which callers listed in the facts could be affected.", `Files that depend on this one: ${impact.slice(0, 20).map((i) => i.path).join(", ") || "none found"}\n\n${b.block}`, signal);
}

/** Ordinary-language plan for a multi-file request, with retrieved context. No file is changed. */
export async function planWorkflow(deps: AiDeps, intel: CodeIntel, task: string, signal: AbortSignal): Promise<AiResult & { sources?: string[] }> {
  const ctx = await intel.context(task, { signal });
  const r = await askModel(deps, "Plan the change below across files. List: files to create / modify / delete (with a one-line reason each), the order, risks, and how to verify (which tests or commands to run). Do not claim anything was done. Use only the files shown; say if you need to see others.", `Task: ${task}\n\n${ctx.text}`, signal);
  return r.ok ? { ...r, sources: ctx.sources.map((s) => (typeof s === "string" ? s : (s as { path: string }).path)) } : r;
}
