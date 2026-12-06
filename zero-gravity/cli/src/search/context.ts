import { fenceUntrusted } from "../extensions/fence";
import type { IndexData } from "../indexing/types";
import { redactSecrets } from "../utils/redact";
import { queryTerms, searchFiles } from "./search";

export interface ContextSource {
  path: string;
  startLine: number;
  endLine: number;
  why: string;
}

export interface RetrievedContext {
  text: string;
  sources: ContextSource[];
  filesConsidered: number;
  truncated: boolean;
}

const numbered = (lines: string[], first: number): string => lines.map((l, i) => `${String(first + i).padStart(5)}  ${l}`).join("\n");

/**
 * Picks the code most relevant to a request and packs it into a budget (characters). For each file it prefers the bodies of
 * symbols whose names match the request, then the top of the file. The result is fenced as untrusted data and secrets are redacted.
 */
export async function retrieveContext(data: IndexData, read: (rel: string) => Promise<string | null>, query: string, o: { budgetChars: number; maxFiles?: number; include?: readonly string[]; signal?: AbortSignal }): Promise<RetrievedContext> {
  const terms = queryTerms(query);
  const hits = searchFiles(data, query, { limit: o.maxFiles ?? 8 });
  const order = [...(o.include ?? []).filter((p) => p in data.files), ...hits.map((h) => h.path).filter((p) => !(o.include ?? []).includes(p))];
  const sources: ContextSource[] = [];
  const parts: string[] = [];
  let used = 0;
  let truncated = false;
  for (const path of order) {
    if (o.signal?.aborted) break;
    const f = data.files[path];
    if (!f) continue;
    const text = await read(path);
    if (text === null) continue;
    const lines = text.split("\n");
    const ranges: { s: number; e: number; why: string }[] = [];
    for (const s of f.symbols) {
      if (terms.some((t) => s.name.toLowerCase().includes(t)) && (s.kind === "function" || s.kind === "method" || s.kind === "class" || s.kind === "interface" || s.kind === "type")) ranges.push({ s: Math.max(1, s.line - 1), e: Math.min(lines.length, Math.min(s.endLine, s.line + 60)), why: `${s.kind} ${s.name}` });
    }
    if (ranges.length === 0) ranges.push({ s: 1, e: Math.min(lines.length, 40), why: "top of the file" });
    const outline = f.symbols.filter((s) => !s.container).slice(0, 25).map((s) => `${s.kind} ${s.name}:${s.line}`).join(", ");
    const chunks: string[] = [`=== ${path} (${f.language}, ${f.lines} lines)${outline ? `\noutline: ${outline}` : ""}`];
    for (const r of ranges.slice(0, 4)) {
      const body = redactSecrets(numbered(lines.slice(r.s - 1, r.e), r.s));
      chunks.push(`--- lines ${r.s}-${r.e} (${r.why})\n${body}`);
      sources.push({ path, startLine: r.s, endLine: r.e, why: r.why });
    }
    const block = chunks.join("\n");
    if (used + block.length > o.budgetChars) {
      truncated = true;
      if (parts.length > 0) break;
      parts.push(block.slice(0, o.budgetChars));
      break;
    }
    parts.push(block);
    used += block.length;
  }
  const text = parts.length ? fenceUntrusted("project-code", parts.join("\n\n")) : "";
  return { text, sources, filesConsidered: order.length, truncated };
}
