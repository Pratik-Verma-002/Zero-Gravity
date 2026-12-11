import readline from "node:readline";
import type { LineSource } from "../../chat/line-source";
import type { Style } from "../style";
import { EditBuffer, History, hasControl } from "./buffer";
import { type Frame, renderComposer } from "./render";
import { type CommandEntry, SuggestionList } from "./suggest";

const ESC = String.fromCharCode(27);

interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  sequence?: string;
}

type TtyInput = NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (raw: boolean) => unknown; isRaw?: boolean };
type TtyOutput = NodeJS.WritableStream & { columns?: number; rows?: number };

export interface ComposerOptions {
  input: TtyInput;
  output: TtyOutput;
  style: Style;
  /** The slash commands to suggest. */
  commands: () => readonly CommandEntry[];
  /** Provider and model, shown in the box's top border. */
  right: () => string;
  placeholder: string;
  /** Spaces before the box. */
  indent: () => number;
  historySize?: number;
}

/**
 * The interactive input box: a bordered, multi-line composer with live slash-command suggestions.
 * It reads keys itself (raw mode) and redraws only its own rows with plain ANSI cursor movement.
 * Everything else the chat prints stays ordinary scrolling text.
 */
export class Composer implements LineSource {
  private readonly buf = new EditBuffer();
  private readonly history: History;
  private readonly list = new SuggestionList(6);
  private readonly queue: string[] = [];
  private readonly waiters: Array<(r: IteratorResult<string>) => void> = [];
  private readonly handlers: { SIGINT: Array<() => void>; close: Array<() => void> } = { SIGINT: [], close: [] };
  private footer: readonly string[] = [];
  private active = false;
  private closed = false;
  private pasting = false;
  private dirty = false;
  private frameCursorRow = 0;
  private lastFrame: Frame | null = null;
  private wasRaw = false;
  private readonly onKey = (str: string | undefined, key: Key | undefined): void => this.keypress(str, key ?? {});
  private readonly onEnd = (): void => this.close();
  private readonly onResize = (): void => {
    if (this.active) this.redraw();
  };
  private readonly onExit = (): void => {
    this.o.output.write(`${ESC}[?2004l`);
  };

  constructor(private readonly o: ComposerOptions) {
    this.history = new History(o.historySize ?? 200);
    readline.emitKeypressEvents(o.input as NodeJS.ReadableStream);
    o.input.on("keypress", this.onKey);
    o.input.on("end", this.onEnd);
    (o.output as NodeJS.EventEmitter).on?.("resize", this.onResize);
    if (o.input.isTTY && typeof o.input.setRawMode === "function") {
      this.wasRaw = Boolean(o.input.isRaw);
      o.input.setRawMode(true);
    }
    (o.input as { resume?: () => void }).resume?.();
    o.output.write(`${ESC}[?2004h`); // bracketed paste: pasted line breaks are text, not "send"
    process.once("exit", this.onExit);
  }

  /** Rows shown under the shortcut hint until the first message is sent (the welcome screen's buttons and status). */
  setFooter(lines: readonly string[]): void {
    this.footer = lines;
  }

  get line(): string {
    return this.buf.text;
  }

  on(event: "SIGINT" | "close", listener: () => void): this {
    this.handlers[event].push(listener);
    return this;
  }

  pause(): void {}
  resume(): void {}

  clearLine(): void {
    this.buf.clear();
    this.history.reset();
    this.refresh();
  }

  /** Draw the box and start accepting a message. Call when the cursor is at the start of an empty row. */
  prompt(): void {
    if (this.closed) return;
    this.buf.clear();
    this.history.reset();
    this.list.update(this.o.commands(), "");
    this.active = true;
    this.lastFrame = null;
    this.frameCursorRow = 0;
    this.redraw();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.active = false;
    this.o.input.off("keypress", this.onKey);
    this.o.input.off("end", this.onEnd);
    (this.o.output as NodeJS.EventEmitter).off?.("resize", this.onResize);
    process.off("exit", this.onExit);
    if (this.o.input.isTTY && typeof this.o.input.setRawMode === "function") this.o.input.setRawMode(this.wasRaw);
    this.o.output.write(`${ESC}[?2004l`);
    if (this.lastFrame) this.finishFrame(false);
    for (const h of this.handlers.close) h();
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: () => {
        const next = this.queue.shift();
        if (next !== undefined) return Promise.resolve({ value: next, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<string>>((resolve) => this.waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }

  // ---- keys ----

  private keypress(str: string | undefined, key: Key): void {
    if (this.closed) return;
    const name = key.name;
    if (key.ctrl && name === "c") {
      for (const h of this.handlers.SIGINT) h();
      return;
    }
    if (key.ctrl && name === "d") {
      if (this.buf.isEmpty || !this.active) this.close();
      else {
        this.buf.del();
        this.refresh();
      }
      return;
    }
    if (name === "paste-start") {
      this.pasting = true;
      return;
    }
    if (name === "paste-end") {
      this.pasting = false;
      return;
    }
    if (!this.active) return; // a request is running: only Ctrl+C and Ctrl+D count

    if (this.pasting) {
      if (name === "return" || name === "enter") this.buf.insert("\n");
      else if (name === "tab") this.buf.insert("  ");
      else if (str !== undefined && !key.ctrl) this.buf.insert(str);
      this.refresh();
      return;
    }

    const panel = this.list.open;
    switch (name) {
      case "return":
      case "enter":
        // Alt+Enter and Ctrl+J (a bare line feed) add a line; a plain Enter sends.
        if (key.meta || name === "enter") {
          this.buf.newline();
          this.refresh();
        } else this.enter();
        return;
      case "tab":
        if (panel && this.list.current) {
          this.buf.text = `/${this.list.current.name} `;
          this.refresh();
        }
        return;
      case "escape":
        if (panel) {
          this.list.dismiss();
          this.refresh();
        }
        return;
      case "up":
        if (panel && this.list.items.length > 0) this.list.move(-1);
        else if (!this.buf.up()) this.browse("older");
        this.refresh(false);
        return;
      case "down":
        if (panel && this.list.items.length > 0) this.list.move(1);
        else if (!this.buf.down()) this.browse("newer");
        this.refresh(false);
        return;
      case "left":
        if (key.ctrl || key.meta) this.buf.wordLeft();
        else this.buf.left();
        break;
      case "right":
        if (key.ctrl || key.meta) this.buf.wordRight();
        else this.buf.right();
        break;
      case "home":
        this.buf.home();
        break;
      case "end":
        this.buf.end();
        break;
      case "backspace":
        if (key.meta) this.buf.deleteWordBack();
        else this.buf.backspace();
        break;
      case "delete":
        this.buf.del();
        break;
      default:
        if (key.ctrl) {
          if (name === "a") this.buf.home();
          else if (name === "e") this.buf.end();
          else if (name === "b") this.buf.left();
          else if (name === "f") this.buf.right();
          else if (name === "u") this.buf.killToLineStart();
          else if (name === "k") this.buf.killToLineEnd();
          else if (name === "w") this.buf.deleteWordBack();
          else return;
        } else if (key.meta) {
          if (name === "b") this.buf.wordLeft();
          else if (name === "f") this.buf.wordRight();
          else return;
        } else if (str !== undefined && str !== "" && !hasControl(str)) {
          this.buf.insert(str);
        } else return;
    }
    this.refresh();
  }

  private browse(dir: "older" | "newer"): void {
    const next = dir === "older" ? this.history.older(this.buf.text) : this.history.newer();
    if (next !== null) this.buf.text = next;
  }

  private enter(): void {
    const sel = this.list.open ? this.list.current : null;
    const text = this.buf.text;
    if (sel && text !== `/${sel.name}` && !this.list.items.some((s) => `/${s.name}` === text)) {
      this.buf.text = `/${sel.name}`; // Enter on a suggestion fills it in; Enter again runs it
      this.refresh();
      return;
    }
    // A trailing backslash continues the message on the next line.
    if (text.endsWith("\\") && this.buf.row === this.buf.lines.length - 1) {
      this.buf.backspace();
      this.buf.newline();
      this.refresh();
      return;
    }
    this.history.push(text);
    this.active = false;
    this.footer = [];
    this.finishFrame(true);
    this.lastFrame = null;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: text, done: false });
    else this.queue.push(text);
  }

  // ---- drawing ----

  /** Recompute suggestions and schedule one redraw (a paste delivers many keys in one tick). */
  private refresh(recompute = true): void {
    if (recompute) this.list.update(this.o.commands(), this.buf.lines.length === 1 ? this.buf.text : "");
    if (this.dirty) return;
    this.dirty = true;
    queueMicrotask(() => {
      this.dirty = false;
      if (this.active && !this.closed) this.redraw();
    });
  }

  private frame(sent: boolean): Frame {
    const width = this.o.output.columns ?? 80;
    const rows = this.o.output.rows ?? null;
    this.list.setPageSize(Math.max(3, Math.min(6, (rows ?? 30) - 14)));
    const make = (footer: readonly string[]): Frame => this.build(sent, width, rows, footer);
    let f = make(this.footer);
    // On a short terminal a frame taller than the screen cannot be redrawn in place: shed the extras first.
    if (rows !== null && f.lines.length >= rows) f = make([]);
    if (rows !== null && f.lines.length >= rows) {
      this.list.setPageSize(3);
      f = make([]);
    }
    return f;
  }

  private build(sent: boolean, width: number, rows: number | null, footer: readonly string[]): Frame {
    return renderComposer(this.o.style, {
      lines: this.buf.lines,
      row: this.buf.row,
      col: this.buf.col,
      width,
      rows,
      indent: this.o.indent(),
      right: this.o.right(),
      placeholder: this.o.placeholder,
      suggestions: this.list,
      footer,
      sent,
    });
  }

  private redraw(): void {
    const f = this.frame(false);
    const out: string[] = [`${ESC}[?25l`];
    if (this.lastFrame) out.push(`${ESC}[${this.frameCursorRow}A`);
    out.push(`\r${ESC}[J`, f.lines.join("\n"));
    const up = f.lines.length - 1 - f.cursorRow;
    if (up > 0) out.push(`${ESC}[${up}A`);
    out.push(`\r${ESC}[${f.cursorCol + 1}G`, `${ESC}[?25h`);
    this.o.output.write(out.join(""));
    this.lastFrame = f;
    this.frameCursorRow = f.cursorRow;
  }

  /** Step off the live frame: leave a quiet record of the sent message, or erase the frame, then start a fresh row. */
  private finishFrame(keepRecord: boolean): void {
    if (!this.lastFrame) return;
    const out: string[] = [];
    if (this.frameCursorRow > 0) out.push(`${ESC}[${this.frameCursorRow}A`);
    out.push(`\r${ESC}[J`);
    if (keepRecord) out.push(this.frame(true).lines.join("\n"), "\n");
    this.o.output.write(out.join(""));
    this.lastFrame = null;
  }
}
