import { FORMAT_VERSION, type MemoryEntry } from "./memory-types";

/**
 * A small inverted index (word -> entry ids) kept next to each memory file. It only narrows the search;
 * results are always verified against the entry text, and the index is rebuilt whenever it is missing,
 * damaged or out of date. Nothing in the index is authoritative.
 */
export interface MemoryIndex {
  version: typeof FORMAT_VERSION;
  builtFor: string;
  entryCount: number;
  terms: Record<string, string[]>;
}

export function tokenize(text: string): string[] {
  return [...new Set(text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((t) => t.length >= 2 && t.length <= 40))];
}

export function buildIndex(entries: readonly MemoryEntry[], fileUpdatedAt: string): MemoryIndex {
  const terms: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  for (const e of entries) {
    for (const t of tokenize(`${e.text} ${e.tags.join(" ")} ${e.kind}`)) (terms[t] ??= []).push(e.id);
  }
  return { version: FORMAT_VERSION, builtFor: fileUpdatedAt, entryCount: entries.length, terms };
}

export function isFresh(index: unknown, entries: readonly MemoryEntry[], fileUpdatedAt: string): index is MemoryIndex {
  if (!index || typeof index !== "object") return false;
  const i = index as Partial<MemoryIndex>;
  return i.version === FORMAT_VERSION && i.builtFor === fileUpdatedAt && i.entryCount === entries.length && typeof i.terms === "object" && i.terms !== null;
}

/** Candidate ids that contain every query word as a prefix of an indexed word. Null means "use a full scan". */
export function candidates(index: MemoryIndex, query: string): Set<string> | null {
  const words = tokenize(query);
  if (words.length === 0) return null;
  let result = null as Set<string> | null;
  for (const w of words) {
    const hit = new Set<string>();
    for (const [term, ids] of Object.entries(index.terms)) if (term.startsWith(w) || term.includes(w)) for (const id of ids) hit.add(id);
    result = result === null ? hit : new Set([...(result as Set<string>)].filter((x) => hit.has(x)));
  }
  return result;
}
