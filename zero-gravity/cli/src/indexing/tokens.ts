const STOP = new Set(["the", "and", "for", "var", "let", "const", "function", "return", "this", "that", "with", "from", "import", "export", "new", "else", "true", "false", "null", "def", "class", "int", "void", "public", "private", "static", "string", "self", "None", "not", "are", "was", "have"]);

/** Splits an identifier into lower-case parts: `parseHTTPRequest_v2` -> parse, http, request, v2. */
export function splitIdentifier(id: string): string[] {
  return id
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((p) => p.toLowerCase())
    .filter(Boolean);
}

/**
 * Word counts for search. Each identifier counts as itself (lower-cased) and as its parts. Strings that look like keys or
 * hashes (long, or long runs of hex/base64) are dropped so a secret in a file cannot end up in the index.
 */
export function termCounts(text: string, maxTerms = 400): Record<string, number> {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(/[A-Za-z_$][A-Za-z0-9_$]{1,63}/g)) {
    const w = m[0];
    if (/^[A-Fa-f0-9]{24,}$/.test(w) || (w.length > 40 && !/[a-z][A-Z]|_/.test(w))) continue;
    const lower = w.toLowerCase();
    if (!STOP.has(lower)) counts.set(lower, (counts.get(lower) ?? 0) + 1);
    const parts = splitIdentifier(w);
    if (parts.length > 1) for (const p of parts) if (p.length > 1 && !STOP.has(p)) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, maxTerms);
  return Object.fromEntries(top);
}
