
import { PLACEHOLDER } from "./index";
import type { Style } from "../style";
import { symbolsFor } from "../symbols";

const ESC = String.fromCharCode(27);

/** The input prompt: a glowing left bar and the prompt symbol. Used for every turn in an interactive terminal. */
export function renderInputPrompt(style: Style, indent = 0): string {
  const bar = style.unicode ? "┃" : "|";
  return `${" ".repeat(indent)}${style.cyan(bar)} ${style.cyan(style.bold(symbolsFor(style.unicode).prompt))} `;
}

interface KeyInfo {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

export interface DockOptions {
  input: NodeJS.EventEmitter;
  output: NodeJS.WritableStream;
  style: Style;
  /** Readline's current line text. */
  currentLine: () => string;
}

/**
 * Keeps the placeholder text in the empty input line and, optionally, the rows printed under the input
 * (buttons and status), the way the reference screen lays them out. Everything here is plain ANSI cursor
 * movement; no screen buffer and no raw-mode takeover, so readline keeps full control of editing.
 */
export class InputDock {
  private placeholderShown = false;
  private docked = false;
  private rowsBelow = 0;
  private belowLines: string[] = [];
  private readonly onKey = (_s: unknown, key: KeyInfo | undefined): void => this.keypress(key);

  constructor(private readonly o: DockOptions) {}

  start(): void {
    this.o.input.on("keypress", this.onKey);
  }

  stop(): void {
    this.o.input.off("keypress", this.onKey);
  }

  /** Print the rows under the input line, then move back up so the prompt is drawn above them. Call before the first prompt. */
  dock(below: readonly string[]): void {
    if (below.length === 0) return;
    this.belowLines = [...below];
    this.rowsBelow = below.length;
    this.o.output.write(`\n${below.join("\n")}\n${ESC}[${below.length + 1}A\r`);
    this.docked = true;
  }

  /** The user has submitted a line, or the chat is ending: move the cursor under the docked rows. */
  undock(afterEnter: boolean): void {
    if (!this.docked) return;
    this.docked = false;
    // After Enter readline already moved down one row, so one row less to travel.
    const down = afterEnter ? this.rowsBelow : this.rowsBelow + 1;
    this.o.output.write(`${ESC}[${down}B\r`);
  }

  /** Show the placeholder after the prompt has been drawn. Safe to call only when the line is empty. */
  showPlaceholder(): void {
    if (this.o.currentLine() !== "") return;
    const text = this.o.style.dim(PLACEHOLDER);
    this.o.output.write(`${text}${ESC}[${[...PLACEHOLDER].length}D`);
    this.placeholderShown = true;
  }

  private keypress(key: KeyInfo | undefined): void {
    const name = key?.name;
    if (name === "return" || name === "enter") {
      this.placeholderShown = false;
      return;
    }
    if (this.placeholderShown) {
      this.o.output.write(`${ESC}[K`);
      this.placeholderShown = false;
    }
    // Readline repaints with "clear everything below" for history, Ctrl+U and similar; put the rows back.
    const printable = key?.sequence !== undefined && key.sequence.length === 1 && key.sequence >= " " && !key.ctrl && !key.meta;
    if (this.docked && !printable) this.redrawBelow();
  }

  /** Call right after readline drew the prompt: that repaint clears everything below the cursor. */
  repaint(): void {
    if (this.docked) this.redrawBelow();
  }

  private redrawBelow(): void {
    const out = this.o.output;
    out.write(`${ESC}7`);
    for (const line of this.belowLines) out.write(`\n\r${ESC}[2K${line}`);
    out.write(`${ESC}8`);
  }

  /** Terminal was resized: the relative movement above is no longer reliable, so leave the layout alone. */
  abandon(): void {
    this.docked = false;
  }
}
