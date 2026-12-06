import path from "node:path";
import { extractC, extractGo, extractJvm, extractRust } from "./adapters-c";
import { extractJs, extractPython } from "./adapters-js";
import { extractCss, extractHtml, extractJson } from "./adapters-web";
import type { FileFacts, LanguageAdapter } from "./types";

const detectOnly = (id: string, name: string, extensions: string[], filenames?: string[]): LanguageAdapter => ({ id, name, extensions, ...(filenames ? { filenames } : {}), support: "detect-only" });

const BUILTIN: LanguageAdapter[] = [
  { id: "typescript", name: "TypeScript", extensions: [".ts", ".tsx", ".mts", ".cts"], support: "syntax", extract: (t) => extractJs(t, true) },
  { id: "javascript", name: "JavaScript", extensions: [".js", ".jsx", ".mjs", ".cjs"], support: "syntax", extract: (t) => extractJs(t, false) },
  { id: "python", name: "Python", extensions: [".py", ".pyi"], support: "syntax", extract: extractPython },
  { id: "java", name: "Java", extensions: [".java"], support: "syntax", extract: (t) => extractJvm(t, false) },
  { id: "kotlin", name: "Kotlin", extensions: [".kt", ".kts"], support: "syntax", extract: (t) => extractJvm(t, true) },
  { id: "c", name: "C", extensions: [".c", ".h"], support: "syntax", extract: (t) => extractC(t, false) },
  { id: "cpp", name: "C++", extensions: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"], support: "syntax", extract: (t) => extractC(t, true) },
  { id: "go", name: "Go", extensions: [".go"], support: "syntax", extract: extractGo },
  { id: "rust", name: "Rust", extensions: [".rs"], support: "syntax", extract: extractRust },
  { id: "html", name: "HTML", extensions: [".html", ".htm"], support: "structure", extract: extractHtml },
  { id: "css", name: "CSS", extensions: [".css", ".scss", ".less"], support: "structure", extract: extractCss },
  { id: "json", name: "JSON", extensions: [".json", ".jsonc"], support: "structure", extract: extractJson },
  detectOnly("markdown", "Markdown", [".md", ".mdx"]),
  detectOnly("yaml", "YAML", [".yml", ".yaml"]),
  detectOnly("toml", "TOML", [".toml"]),
  detectOnly("shell", "Shell", [".sh", ".bash", ".zsh"]),
  detectOnly("ruby", "Ruby", [".rb"], ["Gemfile", "Rakefile"]),
  detectOnly("php", "PHP", [".php"]),
  detectOnly("swift", "Swift", [".swift"]),
  detectOnly("csharp", "C#", [".cs"]),
  detectOnly("sql", "SQL", [".sql"]),
  detectOnly("xml", "XML", [".xml", ".gradle"]),
  detectOnly("dockerfile", "Dockerfile", [], ["Dockerfile", "Containerfile"]),
  detectOnly("makefile", "Makefile", [".mk"], ["Makefile", "makefile"]),
];

/** Registry of language adapters. Add a language by registering an adapter; nothing else needs to change. */
export class LanguageRegistry {
  readonly #byId = new Map<string, LanguageAdapter>();
  readonly #byExt = new Map<string, LanguageAdapter>();
  readonly #byName = new Map<string, LanguageAdapter>();

  constructor(adapters: readonly LanguageAdapter[] = BUILTIN) {
    for (const a of adapters) this.register(a);
  }

  register(a: LanguageAdapter): void {
    this.#byId.set(a.id, a);
    for (const e of a.extensions) this.#byExt.set(e.toLowerCase(), a);
    for (const f of a.filenames ?? []) this.#byName.set(f.toLowerCase(), a);
  }

  get(id: string): LanguageAdapter | undefined {
    return this.#byId.get(id);
  }

  all(): LanguageAdapter[] {
    return [...this.#byId.values()];
  }

  /** The language of a path (by file name, then extension), or null when it is not recognised. */
  detect(rel: string): LanguageAdapter | null {
    const base = path.posix.basename(rel).toLowerCase();
    return this.#byName.get(base) ?? this.#byExt.get(path.posix.extname(base)) ?? null;
  }

  /** Facts for a file's text. A language with no extractor yields only a line count. */
  extract(rel: string, text: string): FileFacts | null {
    const a = this.detect(rel);
    if (!a) return null;
    if (!a.extract) return { language: a.id, lines: text.split("\n").length, symbols: [], imports: [], exports: [], notes: [`${a.name} is recognised, but zg has no symbol adapter for it.`] };
    return a.extract(text);
  }
}

export const defaultLanguages = new LanguageRegistry();
