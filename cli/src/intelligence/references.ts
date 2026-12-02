import type { IndexData, IndexedFile } from "../indexing/types";
import type { LanguageRegistry } from "./languages";
import { mask, type CommentStyle } from "./mask";
import type { SymbolInfo } from "./types";

export interface Reference {
  path: string;
  line: number;
  column: number;
  /** definition: the declaring line; import: an import statement; usage: any other mention in code. */
  role: "definition" | "import" | "usage";
  text: string;
}

export interface ReferenceResult {
  name: string;
  definitions: { file: string; symbol: SymbolInfo }[];
  references: Reference[];
  filesScanned: number;
  truncated: boolean;
  /** Always "textual": zg matched the name, it did not resolve scopes or types. */
  method: "textual";
  caveat: string;
}

export const REFERENCE_CAVEAT = "Textual match: every code mention of this exact name is listed, including same-named symbols in other scopes or files. Comments and string contents are skipped. Use a language server (zg lsp) for semantic references.";

export function styleFor(lang: string): CommentStyle {
  if (lang === "python") return "python";
  if (lang === "shell" || lang === "yaml" || lang === "toml" || lang === "ruby" || lang === "dockerfile" || lang === "makefile") return "hash";
  if (lang === "html" || lang === "xml") return "html";
  if (lang === "css") return "css";
  if (lang === "json" || lang === "markdown" || lang === "sql") return "none";
  return "c";
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** All definitions of a name in the index (exact name match). */
export function findDefinitions(data: IndexData, name: string, kind?: string): { file: string; symbol: SymbolInfo }[] {
  const out: { file: string; symbol: SymbolInfo }[] = [];
  for (const f of Object.values(data.files)) for (const s of f.symbols) if (s.name === name && (!kind || s.kind === kind)) out.push({ file: f.path, symbol: s });
  return out;
}

/**
 * Finds code mentions of `name`. Only files whose index terms contain the name are read. The text of a file is read through
 * `read` (the Phase 6 reader), so protected files and size limits keep applying.
 */
export async function findReferences(data: IndexData, langs: LanguageRegistry, read: (rel: string) => Promise<string | null>, name: string, o: { maxResults?: number; signal?: AbortSignal; kind?: string } = {}): Promise<ReferenceResult> {
  const max = o.maxResults ?? 500;
  const re = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`, "g");
  const definitions = findDefinitions(data, name, o.kind);
  const defLines = new Set(definitions.map((d) => `${d.file}:${d.symbol.line}`));
  const candidates: IndexedFile[] = Object.values(data.files).filter((f) => f.terms[name.toLowerCase()] !== undefined || f.symbols.some((s) => s.name === name) || f.imports.some((i) => i.names.includes(name)));
  const references: Reference[] = [];
  let truncated = false;
  let scanned = 0;
  for (const f of candidates.sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (o.signal?.aborted) break;
    const text = await read(f.path);
    if (text === null) continue;
    scanned++;
    const style = styleFor(f.language);
    const code = mask(text, style, false).split("\n");
    const original = text.split("\n");
    const importLines = new Set(f.imports.map((i) => i.line));
    for (let i = 0; i < code.length; i++) {
      re.lastIndex = 0;
      const line = code[i] as string;
      // import lines keep their module text in strings, so look at the original for those
      const hay = importLines.has(i + 1) ? (original[i] as string) : line;
      let m: RegExpExecArray | null;
      while ((m = re.exec(hay)) !== null) {
        if (references.length >= max) {
          truncated = true;
          break;
        }
        const role: Reference["role"] = defLines.has(`${f.path}:${i + 1}`) ? "definition" : importLines.has(i + 1) ? "import" : "usage";
        references.push({ path: f.path, line: i + 1, column: m.index + 1, role, text: (original[i] as string).trim().slice(0, 200) });
        if (role === "definition") break;
      }
      if (truncated) break;
    }
    if (truncated) break;
  }
  void langs;
  return { name, definitions, references, filesScanned: scanned, truncated, method: "textual", caveat: REFERENCE_CAVEAT };
}
