/**
 * Blanks out comments (and optionally string contents) while keeping every character position and every line break, so
 * patterns applied afterwards cannot match inside a comment and line numbers stay exact.
 */
export type CommentStyle = "c" | "hash" | "python" | "html" | "css" | "none";

export function mask(text: string, style: CommentStyle, keepStrings: boolean): string {
  const out: string[] = [];
  const n = text.length;
  let i = 0;
  const blank = (c: string): string => (c === "\n" || c === "\r" ? c : " ");
  const lineComment = style === "c" ? "//" : style === "hash" || style === "python" ? "#" : "";
  const blockOpen = style === "c" || style === "css" ? "/*" : style === "html" ? "<!--" : "";
  const blockClose = style === "c" || style === "css" ? "*/" : style === "html" ? "-->" : "";
  while (i < n) {
    const c = text[i] as string;
    if (lineComment && text.startsWith(lineComment, i)) {
      while (i < n && text[i] !== "\n") {
        out.push(" ");
        i++;
      }
      continue;
    }
    if (blockOpen && text.startsWith(blockOpen, i)) {
      const end = text.indexOf(blockClose, i + blockOpen.length);
      const stop = end === -1 ? n : end + blockClose.length;
      for (; i < stop; i++) out.push(blank(text[i] as string));
      continue;
    }
    if (style === "python" && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const q = text.slice(i, i + 3);
      const end = text.indexOf(q, i + 3);
      const stop = end === -1 ? n : end + 3;
      for (; i < stop; i++) out.push(keepStrings ? (text[i] as string) : blank(text[i] as string));
      continue;
    }
    if (style !== "none" && style !== "html" && (c === '"' || c === "'" || (c === "`" && style === "c"))) {
      const q = c;
      out.push(q);
      i++;
      while (i < n) {
        const d = text[i] as string;
        if (d === "\\" && i + 1 < n) {
          out.push(keepStrings ? d : " ", keepStrings ? (text[i + 1] as string) : blank(text[i + 1] as string));
          i += 2;
          continue;
        }
        if (d === q) break;
        if (d === "\n" && q !== "`") break; // unterminated single-line string: stop at the line end
        out.push(keepStrings ? d : blank(d));
        i++;
      }
      if (i < n && text[i] === q) {
        out.push(q);
        i++;
      }
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join("");
}

/** Brace depth at the start and end of each line of masked text. */
export function braceDepths(masked: string[]): { start: number[]; end: number[] } {
  const start: number[] = [];
  const end: number[] = [];
  let d = 0;
  for (const line of masked) {
    start.push(d);
    for (const ch of line) {
      if (ch === "{") d++;
      else if (ch === "}") d = Math.max(0, d - 1);
    }
    end.push(d);
  }
  return { start, end };
}

/** The last line of the block that opens at or after `from` (0-based indexes). Falls back to the statement's own line. */
export function blockEnd(masked: string[], depths: { start: number[]; end: number[] }, from: number): number {
  const base = depths.start[from] ?? 0;
  for (let j = from; j < Math.min(masked.length, from + 40); j++) {
    const line = masked[j] as string;
    const opens = line.includes("{");
    if (opens) {
      if ((depths.end[j] as number) <= base) return j; // opened and closed on the same line
      for (let k = j + 1; k < masked.length; k++) if ((depths.end[k] as number) <= base) return k;
      return masked.length - 1;
    }
    if (j > from && /;\s*$/.test(line) && j === from) return from;
    if (/;\s*$/.test(line)) return j;
  }
  return from;
}

/** The comment directly above 0-based line `i` in `original`, or undefined. */
export function docAbove(original: string[], i: number, style: CommentStyle): string | undefined {
  const parts: string[] = [];
  let j = i - 1;
  if (style === "c" && j >= 0 && /\*\/\s*$/.test(original[j] as string)) {
    for (; j >= 0; j--) {
      parts.unshift((original[j] as string).replace(/^\s*(\/\*+|\*+\/?|\*)\s?/, "").replace(/\*\/\s*$/, "").trim());
      if (/\/\*/.test(original[j] as string)) break;
    }
  } else {
    const marker = style === "c" ? /^\s*(\/\/\/?|\/\/!)\s?/ : style === "hash" || style === "python" ? /^\s*#\s?/ : null;
    if (!marker) return undefined;
    while (j >= 0 && marker.test(original[j] as string)) {
      parts.unshift((original[j] as string).replace(marker, "").trim());
      j--;
    }
  }
  const text = parts.filter((p) => p && !p.startsWith("@")).join(" ").trim();
  return text === "" ? undefined : text.length > 200 ? `${text.slice(0, 197)}...` : text;
}
