/** Shared types for code intelligence. Everything here is SYNTAX-LEVEL: found by reading the text, not by compiling it. */

export type SymbolKind = "function" | "method" | "class" | "interface" | "type" | "enum" | "variable" | "constant" | "struct" | "trait" | "module" | "property" | "selector" | "key";

export interface SymbolInfo {
  name: string;
  kind: SymbolKind;
  /** 1-based. */
  line: number;
  endLine: number;
  exported: boolean;
  /** The class/struct/impl the symbol sits in, when it is a member. */
  container?: string;
  /** The declaration line, trimmed (for display only). */
  signature: string;
  /** The comment directly above it, shortened. */
  doc?: string;
}

export interface ImportInfo {
  /** The module as written: "./util", "react", "os.path", "java.util.List", "<stdio.h>". */
  spec: string;
  names: string[];
  line: number;
  kind: "import" | "require" | "dynamic" | "include" | "reexport";
  typeOnly?: boolean;
}

export interface FileFacts {
  language: string;
  lines: number;
  symbols: SymbolInfo[];
  imports: ImportInfo[];
  /** Names the file makes available to other files (by the language's own rules). */
  exports: string[];
  /** A notice about how reliable the facts are. */
  notes: string[];
}

export type Support = "syntax" | "structure" | "detect-only";

/** An adapter turns the text of one language into facts. New languages are added by registering another adapter. */
export interface LanguageAdapter {
  id: string;
  name: string;
  extensions: readonly string[];
  filenames?: readonly string[];
  /** syntax = symbols and imports from text patterns; structure = tags/selectors/keys only; detect-only = recognised, nothing extracted. */
  support: Support;
  extract?(text: string): FileFacts;
}
