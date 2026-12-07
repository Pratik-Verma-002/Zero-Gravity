import type { Style } from "../style";

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, "g");

/** Printable width of a string once colour codes are removed. Every glyph the welcome screen uses is one column wide. */
export function visibleWidth(text: string): number {
  return [...text.replace(ANSI, "")].length;
}

/** Pad (or never cut) a styled string to an exact number of columns. */
export function padTo(text: string, width: number): string {
  const gap = width - visibleWidth(text);
  return gap > 0 ? text + " ".repeat(gap) : text;
}

/** Cut a plain string to `width` columns, ending with an ellipsis when it was cut. */
export function clip(text: string, width: number, unicode: boolean): string {
  const chars = [...text];
  if (chars.length <= width) return text;
  const ell = unicode ? "…" : ".";
  return width <= 1 ? chars.slice(0, Math.max(0, width)).join("") : chars.slice(0, width - 1).join("") + ell;
}

export interface BoxChars {
  tl: string;
  tr: string;
  bl: string;
  br: string;
  h: string;
  v: string;
}

export function boxChars(unicode: boolean): BoxChars {
  return unicode ? { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" } : { tl: "+", tr: "+", bl: "+", br: "+", h: "-", v: "|" };
}

/**
 * A rounded box exactly `width` columns wide. `lines` are already styled; they are padded, not wrapped,
 * so callers must size their text to `width - 4`. `paint` colours the border.
 */
export function box(style: Style, lines: readonly string[], width: number, paint: (s: string) => string): string[] {
  const c = boxChars(style.unicode);
  const inner = Math.max(2, width - 2);
  const out = [paint(`${c.tl}${c.h.repeat(inner)}${c.tr}`)];
  for (const line of lines) out.push(`${paint(c.v)} ${padTo(line, inner - 2)} ${paint(c.v)}`);
  out.push(paint(`${c.bl}${c.h.repeat(inner)}${c.br}`));
  return out;
}

/** Lay two blocks side by side; the shorter one is padded with blank rows. */
export function sideBySide(left: readonly string[], leftWidth: number, right: readonly string[], gap = 1): string[] {
  const rows = Math.max(left.length, right.length);
  const out: string[] = [];
  for (let i = 0; i < rows; i++) out.push(`${padTo(left[i] ?? "", leftWidth)}${" ".repeat(gap)}${right[i] ?? ""}`);
  return out;
}
