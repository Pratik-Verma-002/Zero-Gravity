import type { CatalogEntry, Category } from "./types";

export function searchEntries(entries: readonly CatalogEntry[], query: string, opts: { category?: Category } = {}): CatalogEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const scored: { e: CatalogEntry; score: number }[] = [];
  for (const e of entries) {
    if (opts.category && e.category !== opts.category) continue;
    const hay = `${e.id} ${e.name} ${e.category} ${e.description} ${e.publisher} ${e.availability}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const score = words.reduce((s, w) => s + (e.id === w || e.name.toLowerCase() === w ? 10 : e.id.includes(w) ? 5 : e.name.toLowerCase().includes(w) ? 3 : 1), 0);
    scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name)).map((x) => x.e);
}
