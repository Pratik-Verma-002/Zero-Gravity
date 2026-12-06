import type { MemoryEntry, MemoryKind, SessionMeta, StoredMessage } from "./memory-types";

export interface SearchFilters {
  kind?: MemoryKind;
  /** Inclusive ISO dates (or date-times). */
  since?: string;
  until?: string;
  sessionId?: string;
  projectId?: string;
  role?: "user" | "assistant";
  limit?: number;
}

export interface EntryHit {
  entry: MemoryEntry;
  scope: "global" | "project";
  snippet: string;
}

export interface SessionHit {
  session: SessionMeta;
  where: "title" | "summary" | "message";
  seq?: number;
  snippet: string;
}

/** Case-insensitive exact-text matching on normalised (NFC, lower-case) text. */
export function includesText(haystack: string, needle: string): boolean {
  return haystack.normalize("NFC").toLowerCase().includes(needle.normalize("NFC").toLowerCase());
}

export function snippet(text: string, query: string, width = 100): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.normalize("NFC").toLowerCase().indexOf(query.normalize("NFC").toLowerCase());
  if (at < 0) return flat.length > width ? `${flat.slice(0, width)}…` : flat;
  const start = Math.max(0, at - Math.floor((width - query.length) / 2));
  const end = Math.min(flat.length, start + width);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

export function inRange(iso: string, f: Pick<SearchFilters, "since" | "until">): boolean {
  if (f.since && iso < f.since) return false;
  if (f.until && iso > (f.until.length <= 10 ? `${f.until}T23:59:59.999Z` : f.until)) return false;
  return true;
}

export function searchEntries(entries: readonly MemoryEntry[], query: string, f: SearchFilters, only?: Set<string> | null): MemoryEntry[] {
  const q = query.trim();
  if (q === "") return [];
  const out: MemoryEntry[] = [];
  for (const e of entries) {
    if (only && !only.has(e.id)) continue;
    if (f.kind && e.kind !== f.kind) continue;
    if (f.sessionId && e.sessionId !== f.sessionId) continue;
    if (!inRange(e.updatedAt, f)) continue;
    if (includesText(`${e.text}\n${e.tags.join(" ")}\n${e.kind}`, q)) out.push(e);
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, f.limit ?? 50);
}

export function matchSessionMeta(meta: SessionMeta, summary: string | null, query: string, f: SearchFilters): SessionHit[] {
  if (f.sessionId && meta.id !== f.sessionId) return [];
  if (f.projectId && meta.projectId !== f.projectId) return [];
  if (!inRange(meta.lastActivityAt, f)) return [];
  const out: SessionHit[] = [];
  if (includesText(meta.title, query)) out.push({ session: meta, where: "title", snippet: snippet(meta.title, query) });
  if (summary && includesText(summary, query)) out.push({ session: meta, where: "summary", snippet: snippet(summary, query) });
  return out;
}

export function matchMessage(meta: SessionMeta, m: StoredMessage, query: string, f: SearchFilters): SessionHit | null {
  if (f.role && m.role !== f.role) return null;
  if (!includesText(m.content, query)) return null;
  return { session: meta, where: "message", seq: m.seq, snippet: snippet(m.content, query) };
}
