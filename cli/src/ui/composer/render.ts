import type { Style } from "../style";
import { symbolsFor } from "../symbols";
import { boxChars, clip, padTo, visibleWidth } from "../welcome/panel";
import type { SuggestionList } from "./suggest";

export interface ComposerView {
  lines: readonly string[];
  row: number;
  col: number;
  width: number;
  rows: number | null;
  /** Spaces before the box (the welcome layout's sidebar). */
  indent: number;
  /** Text at the top-right of the box: provider and model. */
  right: string;
  placeholder: string;
  suggestions: SuggestionList | null;
  /** Rows under the shortcut hint (the welcome screen's buttons and status). */
  footer: readonly string[];
  /** After the message was sent: keep the box as a record, without the panel, hint and footer. */
  sent: boolean;
}

export interface Frame {
  lines: string[];
  /** Where the terminal cursor belongs, relative to the first frame row. */
  cursorRow: number;
  cursorCol: number;
}

const MAX_BOX_WIDTH = 110;

/** Width of the composer box for a terminal of this width. */
export function boxWidth(width: number, indent: number): number {
  return Math.max(20, Math.min(width - 1 - indent, MAX_BOX_WIDTH));
}

interface VisualRow {
  text: string;
  /** First visual row of the first buffer line: carries the prompt symbol. */
  lead: boolean;
}

/** Split buffer lines into rows of at most `w` characters, and find the cursor's row and column. */
export function layoutText(lines: readonly string[], row: number, col: number, w: number): { rows: VisualRow[]; cursorRow: number; cursorCol: number } {
  const rows: VisualRow[] = [];
  let cursorRow = 0;
  let cursorCol = 0;
  lines.forEach((line, r) => {
    const chars = [...line];
    const chunks: string[] = [];
    for (let i = 0; i < chars.length; i += w) chunks.push(chars.slice(i, i + w).join(""));
    if (chunks.length === 0) chunks.push("");
    const atEnd = r === row && col >= line.length;
    if (atEnd && chars.length > 0 && chars.length % w === 0) chunks.push("");
    if (r === row) {
      const before = [...line.slice(0, col)].length;
      const idx = Math.min(Math.floor(before / w), chunks.length - 1);
      cursorRow = rows.length + idx;
      cursorCol = before - idx * w;
    }
    chunks.forEach((text, i) => rows.push({ text, lead: r === 0 && i === 0 }));
  });
  return { rows, cursorRow, cursorCol };
}

/** Highlight the matched start of a command name. */
function highlight(style: Style, name: string, matched: number, selected: boolean): string {
  const head = name.slice(0, matched);
  const tail = name.slice(matched);
  return `${style.gold(style.bold(head))}${selected ? style.bold(tail) : tail}`;
}

function panel(style: Style, list: SuggestionList, width: number): string[] {
  const c = boxChars(style.unicode);
  const paint = style.accent;
  const inner = width - 4;
  const lines: string[] = [];
  if (list.items.length === 0) {
    lines.push(style.dim(clip("No matching commands. Type /help to list them all.", inner, style.unicode)));
  } else {
    const shown = list.visible;
    const nameW = Math.min(Math.max(...list.items.map((s) => s.name.length + (s.alias ? s.alias.length + 3 : 0))) + 1, Math.max(8, Math.floor(inner / 2)));
    shown.forEach((s, i) => {
      const isSel = list.offset + i === list.selected;
      const marker = isSel ? style.cyan(style.bold(style.unicode ? "›" : ">")) : " ";
      const shownName = s.alias ? `/${s.alias}` : `/${s.name}`;
      const left = s.alias ? `${highlight(style, shownName, s.matched + 1, isSel)}${style.dim(` → /${s.name}`)}` : highlight(style, shownName, s.matched + 1, isSel);
      const leftW = visibleWidth(left);
      const room = Math.max(0, inner - 2 - Math.max(nameW + 1, leftW) - 1);
      const desc = room >= 6 ? style.dim(clip(s.summary, room, style.unicode)) : "";
      lines.push(`${marker} ${padTo(left, Math.max(nameW + 1, leftW))} ${desc}`);
    });
  }
  const count = list.items.length > list.visible.length ? ` ${list.selected + 1}/${list.items.length} ` : "";
  const title = " Commands ";
  const top = paint(`${c.tl}${c.h}`) + style.dim(title) + paint(`${c.h.repeat(Math.max(0, width - 3 - title.length))}${c.tr}`);
  const bottom = paint(`${c.bl}${c.h.repeat(Math.max(0, width - 2 - count.length))}`) + style.dim(count) + paint(c.br);
  const out = [top];
  for (const l of lines) out.push(`${paint(c.v)} ${padTo(l, inner)} ${paint(c.v)}`);
  out.push(bottom);
  return out;
}

/** Shortcuts shown under the box; shorter versions for narrow terminals. */
export function hintText(width: number, suggesting: boolean, unicode: boolean): string {
  const dot = unicode ? " · " : " | ";
  const full = suggesting ? ["↑↓ choose", "Tab complete", "Enter select", "Esc close"] : ["Enter send", "Ctrl+J newline", "/ commands", "Ctrl+C clear"];
  const plain = suggesting ? ["Up/Down choose", "Tab complete", "Enter select", "Esc close"] : ["Enter send", "Ctrl+J newline", "/ commands", "Ctrl+C clear"];
  const parts = unicode ? full : plain;
  let n = parts.length;
  while (n > 1 && parts.slice(0, n).join(dot).length > width) n--;
  return parts.slice(0, n).join(dot);
}

/** Build every row of the composer for the current state. Pure: the controller prints it. */
export function renderComposer(style: Style, v: ComposerView): Frame {
  const c = boxChars(style.unicode);
  const sym = symbolsFor(style.unicode);
  const bw = boxWidth(v.width, v.indent);
  const inner = bw - 4;
  const textW = Math.max(1, inner - 2);
  const pad = " ".repeat(v.indent);
  const maxRows = v.sent ? 12 : Math.max(1, Math.min(8, (v.rows ?? 30) - 12));

  const lay = layoutText(v.lines, v.row, v.col, textW);
  let start = 0;
  if (lay.rows.length > maxRows && !v.sent) {
    start = Math.min(Math.max(0, lay.cursorRow - maxRows + 1), lay.rows.length - maxRows);
    if (lay.cursorRow < start) start = lay.cursorRow;
  }
  const shown = lay.rows.slice(start, start + maxRows);
  if (v.sent && lay.rows.length > maxRows) start = 0;
  const above = start;
  const below = lay.rows.length - start - shown.length;

  const lines: string[] = [];
  const edge = (s: string): string => style.cyan(s);

  // Suggestion panel above the box.
  if (!v.sent && v.suggestions?.open) for (const l of panel(style, v.suggestions, bw)) lines.push(pad + l);

  // Top border: title on the left, provider and model on the right.
  const label = " Ask Zero Gravity ";
  const right = v.right === "" ? "" : ` ${v.right} `;
  let topMid: string;
  const fill = bw - 2;
  if (label.length + right.length + 2 <= fill) {
    topMid = style.dim(label) + edge(c.h.repeat(fill - label.length - right.length - 1)) + style.dim(right) + edge(c.h);
  } else if (label.length + 1 <= fill) {
    topMid = style.dim(label) + edge(c.h.repeat(fill - label.length));
  } else {
    topMid = edge(c.h.repeat(fill));
  }
  lines.push(pad + edge(c.tl) + topMid + edge(c.tr));
  const boxTop = lines.length - 1;

  const empty = v.lines.length === 1 && v.lines[0] === "";
  shown.forEach((r, i) => {
    const lead = r.lead ? style.cyan(style.bold(sym.prompt)) : " ";
    let body: string;
    if (empty && !v.sent && i === 0) body = style.dim(clip(v.placeholder, textW, style.unicode));
    else body = r.text;
    const left = i === 0 ? style.bold(edge(style.unicode ? "┃" : c.v)) : edge(style.unicode ? "┃" : c.v);
    lines.push(`${pad}${left} ${lead} ${padTo(body, textW)} ${edge(c.v)}`);
  });

  const scrollNote = above > 0 || below > 0 ? ` ${above > 0 ? `${style.unicode ? "↑" : "^"}${above}` : ""}${above > 0 && below > 0 ? " " : ""}${below > 0 ? `${style.unicode ? "↓" : "v"}${below}` : ""} ` : "";
  const botFill = bw - 2 - scrollNote.length;
  lines.push(pad + edge(c.bl) + edge(c.h.repeat(Math.max(0, botFill))) + style.dim(scrollNote) + edge(c.br));

  if (!v.sent) {
    lines.push(`${pad} ${style.dim(hintText(bw - 2, Boolean(v.suggestions?.open), style.unicode))}`);
    for (const f of v.footer) lines.push(f);
  }

  const cursorRow = boxTop + 1 + (lay.cursorRow - start);
  // border + space + prompt symbol + space = 4 columns before the text
  const cursorCol = v.indent + 4 + lay.cursorCol;
  return { lines, cursorRow, cursorCol };
}
