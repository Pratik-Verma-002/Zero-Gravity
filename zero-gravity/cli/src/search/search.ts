import type { IndexData, IndexedFile } from "../indexing/types";
import { splitIdentifier } from "../indexing/tokens";
import type { SymbolInfo, SymbolKind } from "../intelligence/types";

export interface FileHit {
  path: string;
  score: number;
  language: string;
  matchedTerms: string[];
  symbols: { name: string; kind: SymbolKind; line: number }[];
  isTest: boolean;
}

export interface SymbolHit {
  path: string;
  symbol: SymbolInfo;
  score: number;
  match: "exact" | "prefix" | "substring" | "parts";
}

const WORD = /[A-Za-z_$][A-Za-z0-9_$]*/g;

export function queryTerms(q: string): string[] {
  const out = new Set<string>();
  for (const m of q.matchAll(WORD)) {
    const lower = m[0].toLowerCase();
    if (lower.length > 1) out.add(lower);
    for (const p of splitIdentifier(m[0])) if (p.length > 1) out.add(p);
  }
  return [...out];
}

/** Keyword search over the index: term frequency weighted by rarity, with boosts for symbol and path matches. */
export function searchFiles(data: IndexData, query: string, o: { limit?: number; includeTests?: boolean; language?: string; under?: string } = {}): FileHit[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const files = Object.values(data.files).filter((f) => (o.includeTests ?? true) || !f.isTest).filter((f) => !o.language || f.language === o.language).filter((f) => !o.under || f.path.startsWith(o.under.replace(/\/?$/, "/")));
  const df = new Map<string, number>();
  for (const t of terms) df.set(t, files.filter((f) => f.terms[t] !== undefined).length);
  const hits: FileHit[] = [];
  for (const f of files) {
    let score = 0;
    const matched: string[] = [];
    const lowerPath = f.path.toLowerCase();
    for (const t of terms) {
      const tf = f.terms[t] ?? 0;
      const idf = Math.log(1 + files.length / (1 + (df.get(t) as number)));
      if (tf > 0) {
        score += (1 + Math.log(tf)) * idf;
        matched.push(t);
      }
      if (lowerPath.includes(t)) {
        score += 3 * idf;
        if (!matched.includes(t)) matched.push(t);
      }
      for (const s of f.symbols) {
        const n = s.name.toLowerCase();
        if (n === t) score += 6 * idf;
        else if (n.includes(t)) score += 2 * idf;
        if (n.includes(t) && !matched.includes(t)) matched.push(t);
      }
    }
    if (score > 0) {
      const sym = f.symbols.filter((s) => terms.some((t) => s.name.toLowerCase().includes(t))).slice(0, 5).map((s) => ({ name: s.name, kind: s.kind, line: s.line }));
      // a file matching more of the distinct query terms ranks above one repeating a single term
      score *= 1 + 0.5 * (matched.length / terms.length);
      hits.push({ path: f.path, score: Math.round(score * 100) / 100, language: f.language, matchedTerms: matched, symbols: sym, isTest: f.isTest });
    }
  }
  return hits.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)).slice(0, o.limit ?? 20);
}

function subsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (const c of hay) if (c === needle[i] && ++i === needle.length) return true;
  return needle.length === 0;
}

/** Symbol search: exact, then prefix, then substring, then camelCase-part matches ("pfr" finds ParseFileRequest). */
export function searchSymbols(data: IndexData, name: string, o: { kind?: string; exportedOnly?: boolean; limit?: number } = {}): SymbolHit[] {
  const q = name.toLowerCase();
  const hits: SymbolHit[] = [];
  for (const f of Object.values(data.files)) {
    for (const s of f.symbols) {
      if (o.kind && s.kind !== o.kind) continue;
      if (o.exportedOnly && !s.exported) continue;
      const n = s.name.toLowerCase();
      let match: SymbolHit["match"] | null = null;
      let score = 0;
      if (n === q) {
        match = "exact";
        score = 100;
      }
      else if (n.startsWith(q)) {
        match = "prefix";
        score = 60 - Math.min(20, n.length - q.length);
      }
      else if (n.includes(q)) {
        match = "substring";
        score = 35;
      }
      else if (q.length >= 2 && subsequence(q, splitIdentifier(s.name).map((p) => p[0]).join(""))) {
        match = "parts";
        score = 20;
      }
      if (!match) continue;
      if (s.exported) score += 3;
      if (f.isTest) score -= 5;
      if (s.kind === "class" || s.kind === "function" || s.kind === "interface") score += 2;
      hits.push({ path: f.path, symbol: s, score, match });
    }
  }
  return hits.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.symbol.line - b.symbol.line)).slice(0, o.limit ?? 30);
}

/** Lines in a file's text that contain any of the terms (for result snippets). */
export function snippetLines(text: string, terms: readonly string[], max = 3): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const l = (lines[i] as string).toLowerCase();
    if (terms.some((t) => l.includes(t))) out.push({ line: i + 1, text: (lines[i] as string).trim().slice(0, 160) });
  }
  return out;
}

export type { IndexedFile };
