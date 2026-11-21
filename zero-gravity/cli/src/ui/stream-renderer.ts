import { sanitizeForDisplay } from "../utils/text";

export interface StreamRendererOptions {
  write: (text: string) => void;
  /** Called at every wrap decision, so a terminal resize takes effect on the next word. */
  width: () => number;
  /** Prefix for every output line. */
  indent?: string;
}

function isWide(cp: number): boolean {
  return (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x3400 && cp <= 0x9fff) || (cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x20000 && cp <= 0x2ffff);
}

/**
 * Incremental word-wrapping writer for streamed text.
 *
 * - Text is written as soon as a word is complete (a word is buffered until the next space/newline,
 *   or immediately for CJK, which has no spaces). `finish()` flushes the rest.
 * - Lines wrap at the CURRENT terminal width with a hanging indent. Existing line breaks and
 *   leading spaces (code, lists) are preserved; spaces at a wrap point are dropped.
 * - Each character is written exactly once; control characters (including ESC) are removed, so
 *   model output cannot inject terminal escape sequences.
 * - Output is plain text: colours are not applied to model text, only to the surrounding UI.
 */
export class StreamRenderer {
  readonly #write: (text: string) => void;
  readonly #width: () => number;
  readonly #indent: string;
  #word = "";
  #wordCols = 0;
  #spaces = "";
  #col = 0;
  #atLineStart = true;
  #wrote = false;

  constructor(options: StreamRendererOptions) {
    this.#write = options.write;
    this.#width = options.width;
    this.#indent = options.indent ?? "    ";
  }

  get wrote(): boolean {
    return this.#wrote;
  }

  push(text: string): void {
    const clean = sanitizeForDisplay(text.replace(/\r/g, ""));
    for (const ch of clean) {
      if (ch === "\n") {
        this.#flushWord();
        this.#out("\n");
        this.#spaces = "";
        this.#col = 0;
        this.#atLineStart = true;
      } else if (ch === " ") {
        this.#flushWord();
        this.#spaces += ch;
      } else if (isWide(ch.codePointAt(0) ?? 0)) {
        this.#flushWord();
        this.#word = ch;
        this.#wordCols = 2;
        this.#flushWord();
      } else {
        this.#word += ch;
        this.#wordCols += 1;
      }
    }
  }

  /** Flush buffered text and end the last line. Returns true if anything was ever written. */
  finish(): boolean {
    this.#flushWord();
    if (!this.#atLineStart) this.#out("\n");
    this.#atLineStart = true;
    this.#col = 0;
    this.#spaces = "";
    return this.#wrote;
  }

  #out(text: string): void {
    this.#wrote = true;
    this.#write(text);
  }

  #limit(): number {
    const w = Math.floor(this.#width());
    return Math.max(this.#indent.length + 8, (Number.isFinite(w) ? w : 80) - 1);
  }

  #flushWord(): void {
    if (this.#word === "") return;
    const limit = this.#limit();
    let word = this.#word;
    let cols = this.#wordCols;
    this.#word = "";
    this.#wordCols = 0;

    let out = "";
    if (this.#atLineStart) {
      out += this.#indent + this.#spaces;
      this.#col = this.#indent.length + this.#spaces.length;
      this.#atLineStart = false;
    } else if (this.#col + this.#spaces.length + cols <= limit) {
      out += this.#spaces;
      this.#col += this.#spaces.length;
    } else {
      out += `\n${this.#indent}`;
      this.#col = this.#indent.length;
    }
    this.#spaces = "";

    // A single word wider than a whole line is split at the limit.
    if (this.#col + cols > limit) {
      for (const ch of word) {
        const c = isWide(ch.codePointAt(0) ?? 0) ? 2 : 1;
        if (this.#col + c > limit) {
          out += `\n${this.#indent}`;
          this.#col = this.#indent.length;
        }
        out += ch;
        this.#col += c;
      }
      word = "";
      cols = 0;
    }
    out += word;
    this.#col += cols;
    this.#out(out);
  }
}
