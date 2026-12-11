/** True for the second half of a surrogate pair, so cursor moves never split an emoji. */
function isLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Drop control characters (and so escape codes), keeping line feeds. */
export function stripControl(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 10 || (code >= 32 && code !== 127)) out += ch;
  }
  return out;
}

/** True when the text holds any control character. */
export function hasControl(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

const WORD = /[\p{L}\p{N}_]/u;

/**
 * Multi-line text being edited. Pure data and logic (no terminal), so it can be tested on its own.
 * `col` counts UTF-16 units; moves step over whole characters.
 */
export class EditBuffer {
  lines: string[] = [""];
  row = 0;
  col = 0;
  /** Column the cursor wants when moving up and down across shorter lines. */
  private want = 0;

  get text(): string {
    return this.lines.join("\n");
  }

  set text(value: string) {
    this.lines = value.split("\n");
    this.row = this.lines.length - 1;
    this.col = this.lines[this.row]!.length;
    this.want = this.col;
  }

  get isEmpty(): boolean {
    return this.lines.length === 1 && this.lines[0] === "";
  }

  clear(): void {
    this.lines = [""];
    this.row = 0;
    this.col = 0;
    this.want = 0;
  }

  /** Insert text at the cursor. Line breaks start new lines; carriage returns and control characters are dropped. */
  insert(input: string): void {
    const clean = stripControl(input.replace(/\r\n?/g, "\n"));
    const parts = clean.split("\n");
    const line = this.lines[this.row]!;
    const head = line.slice(0, this.col);
    const tail = line.slice(this.col);
    if (parts.length === 1) {
      this.lines[this.row] = head + parts[0] + tail;
      this.col += parts[0]!.length;
    } else {
      const last = parts[parts.length - 1]!;
      this.lines.splice(this.row, 1, head + parts[0], ...parts.slice(1, -1), last + tail);
      this.row += parts.length - 1;
      this.col = last.length;
    }
    this.want = this.col;
  }

  newline(): void {
    this.insert("\n");
  }

  backspace(): void {
    if (this.col > 0) {
      const line = this.lines[this.row]!;
      let n = 1;
      if (isLow(line.charCodeAt(this.col - 1)) && this.col > 1) n = 2;
      this.lines[this.row] = line.slice(0, this.col - n) + line.slice(this.col);
      this.col -= n;
    } else if (this.row > 0) {
      const prev = this.lines[this.row - 1]!;
      this.lines.splice(this.row - 1, 2, prev + this.lines[this.row]!);
      this.row -= 1;
      this.col = prev.length;
    }
    this.want = this.col;
  }

  del(): void {
    const line = this.lines[this.row]!;
    if (this.col < line.length) {
      const n = line.charCodeAt(this.col) >= 0xd800 && line.charCodeAt(this.col) <= 0xdbff ? 2 : 1;
      this.lines[this.row] = line.slice(0, this.col) + line.slice(this.col + n);
    } else if (this.row < this.lines.length - 1) {
      this.lines.splice(this.row, 2, line + this.lines[this.row + 1]!);
    }
  }

  left(): void {
    if (this.col > 0) {
      this.col -= isLow(this.lines[this.row]!.charCodeAt(this.col - 1)) && this.col > 1 ? 2 : 1;
    } else if (this.row > 0) {
      this.row -= 1;
      this.col = this.lines[this.row]!.length;
    }
    this.want = this.col;
  }

  right(): void {
    const line = this.lines[this.row]!;
    if (this.col < line.length) {
      const c = line.charCodeAt(this.col);
      this.col += c >= 0xd800 && c <= 0xdbff ? 2 : 1;
    } else if (this.row < this.lines.length - 1) {
      this.row += 1;
      this.col = 0;
    }
    this.want = this.col;
  }

  /** Move up one line. Returns false when already on the first line (the caller may then use history). */
  up(): boolean {
    if (this.row === 0) return false;
    this.row -= 1;
    this.col = Math.min(this.want, this.lines[this.row]!.length);
    return true;
  }

  down(): boolean {
    if (this.row === this.lines.length - 1) return false;
    this.row += 1;
    this.col = Math.min(this.want, this.lines[this.row]!.length);
    return true;
  }

  home(): void {
    this.col = 0;
    this.want = 0;
  }

  end(): void {
    this.col = this.lines[this.row]!.length;
    this.want = this.col;
  }

  wordLeft(): void {
    let { row, col } = this;
    let line = this.lines[row]!;
    if (col === 0 && row > 0) {
      row -= 1;
      line = this.lines[row]!;
      col = line.length;
    }
    while (col > 0 && !WORD.test(line[col - 1]!)) col--;
    while (col > 0 && WORD.test(line[col - 1]!)) col--;
    this.row = row;
    this.col = col;
    this.want = col;
  }

  wordRight(): void {
    let { row, col } = this;
    let line = this.lines[row]!;
    if (col >= line.length && row < this.lines.length - 1) {
      row += 1;
      line = this.lines[row]!;
      col = 0;
    }
    while (col < line.length && !WORD.test(line[col]!)) col++;
    while (col < line.length && WORD.test(line[col]!)) col++;
    this.row = row;
    this.col = col;
    this.want = col;
  }

  deleteWordBack(): void {
    const before = this.col;
    const row = this.row;
    this.wordLeft();
    if (this.row === row) {
      const line = this.lines[row]!;
      this.lines[row] = line.slice(0, this.col) + line.slice(before);
    } else {
      this.row = row;
      this.col = before;
      this.backspace();
    }
    this.want = this.col;
  }

  /** Ctrl+U: delete from the start of the line to the cursor. */
  killToLineStart(): void {
    const line = this.lines[this.row]!;
    this.lines[this.row] = line.slice(this.col);
    this.col = 0;
    this.want = 0;
  }

  /** Ctrl+K: delete from the cursor to the end of the line. */
  killToLineEnd(): void {
    this.lines[this.row] = this.lines[this.row]!.slice(0, this.col);
  }
}

/** Sent messages, newest last, with the unsent draft kept while the user browses. */
export class History {
  private entries: string[] = [];
  private index = -1;
  private draft = "";

  constructor(private readonly limit = 200) {}

  push(text: string): void {
    this.index = -1;
    if (text.trim() === "" || this.entries[this.entries.length - 1] === text) return;
    this.entries.push(text);
    if (this.entries.length > this.limit) this.entries.shift();
  }

  /** Older entry, or null when there is none. `current` is saved as the draft on the first step back. */
  older(current: string): string | null {
    if (this.entries.length === 0) return null;
    if (this.index === -1) {
      this.draft = current;
      this.index = this.entries.length - 1;
    } else if (this.index > 0) {
      this.index -= 1;
    } else {
      return null;
    }
    return this.entries[this.index]!;
  }

  newer(): string | null {
    if (this.index === -1) return null;
    if (this.index < this.entries.length - 1) {
      this.index += 1;
      return this.entries[this.index]!;
    }
    this.index = -1;
    return this.draft;
  }

  reset(): void {
    this.index = -1;
  }

  get browsing(): boolean {
    return this.index !== -1;
  }
}
