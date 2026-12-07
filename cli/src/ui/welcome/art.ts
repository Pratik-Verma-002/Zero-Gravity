import type { Style } from "../style";

/** Three-row block letters. Only the letters of ZERO GRAVITY are defined. */
const GLYPHS: Record<string, readonly [string, string, string]> = {
  Z: ["▀▀█", "▄▀ ", "█▄▄"],
  E: ["█▀▀", "██▄", "█▄▄"],
  R: ["█▀█", "██▀", "█ █"],
  O: ["█▀█", "█ █", "█▄█"],
  G: ["█▀▀", "█ ▄", "█▄█"],
  A: ["▄▀▄", "█▀█", "▀ ▀"],
  V: ["█ █", "█ █", "▀▄▀"],
  I: ["█", "█", "█"],
  T: ["▀█▀", " █ ", " █ "],
  Y: ["█ █", "▀▄▀", " █ "],
  " ": ["  ", "  ", "  "],
};

function word(text: string): [string, string, string] {
  const rows: [string, string, string] = ["", "", ""];
  [...text].forEach((ch, i) => {
    const g = GLYPHS[ch] ?? GLYPHS[" "]!;
    for (let r = 0; r < 3; r++) rows[r] += (i === 0 ? "" : " ") + g[r]!;
  });
  return rows;
}

/** Width of the big title in columns. */
export const BIG_TITLE_WIDTH = word("ZERO GRAVITY")[0].length;

/**
 * "ZERO" in white, "GRAVITY" in electric cyan, three rows tall. Needs block characters,
 * so callers only use it when Unicode is available.
 */
export function bigTitle(style: Style): [string, string, string] {
  const zero = word("ZERO");
  const gravity = word("GRAVITY");
  const out: [string, string, string] = ["", "", ""];
  for (let r = 0; r < 3; r++) out[r] = `${style.bold(zero[r]!)}   ${style.brand(gravity[r]!)}`;
  return out;
}

/** Black hole with an accretion ring. Four rows, nine columns. */
export function logo(style: Style): [string, string, string, string] {
  if (!style.unicode) return ["   ___   ", " -/ O \\- ", "  \\___/  ", "         "];
  return [
    ` ${style.accent("▄")}${style.cyan("▄███▄")}${style.accent("▄")} `,
    `${style.gold("━━")}${style.cyan("██")}${style.dim("◉")}${style.cyan("██")}${style.accent("━━")}`,
    ` ${style.accent("▀")}${style.cyan("▀███▀")}${style.accent("▀")} `,
    "         ",
  ];
}
