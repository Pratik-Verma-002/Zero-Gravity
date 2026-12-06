import type { ImportInfo, SymbolInfo } from "../intelligence/types";

export const INDEX_VERSION = 1;

export interface IndexedFile {
  path: string;
  language: string;
  size: number;
  mtimeMs: number;
  /** sha256 of the file's text. The text itself is never stored. */
  hash: string;
  lines: number;
  symbols: SymbolInfo[];
  imports: ImportInfo[];
  exports: string[];
  /** Word counts for keyword search (identifiers and words only; long random-looking strings are dropped). */
  terms: Record<string, number>;
  isTest: boolean;
  notes: string[];
}

export interface IndexData {
  version: number;
  root: string;
  createdAt: string;
  updatedAt: string;
  files: Record<string, IndexedFile>;
  /** Why files were left out, with counts (for `zg index --status`). */
  skipped: Record<string, number>;
  truncated: boolean;
}

export interface IndexUpdate {
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  skipped: Record<string, number>;
  total: number;
  truncated: boolean;
  cancelled: boolean;
  durationMs: number;
}

export interface IndexStatus {
  exists: boolean;
  persisted: boolean;
  files: number;
  symbols: number;
  languages: Record<string, number>;
  updatedAt: string | null;
  skipped: Record<string, number>;
  truncated: boolean;
  location: string | null;
  stale: number | null;
}
