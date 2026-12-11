import readline from "node:readline";
import type { TerminalIO } from "../ui/terminal";

const ESC = String.fromCharCode(27);

interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

/** Thrown when the user cancels (Ctrl+C, Ctrl+D on an empty answer, or the input ends). */
export class PromptCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "PromptCancelled";
  }
}

type RawInput = TerminalIO["input"] & { isTTY?: boolean; setRawMode?: (raw: boolean) => unknown; isRaw?: boolean };

/**
 * Asks questions one at a time. A secret answer (an API key) is never echoed: a bullet is shown for each
 * character. Answers typed ahead of the question are kept, so piped input works too.
 */
export class Prompter {
  private readonly lines: string[] = [];
  private waiter: ((line: string | null) => void) | null = null;
  private buf = "";
  private secret = false;
  private active = false;
  private ended = false;
  private wasRaw = false;
  private pasting = false;
  private readonly onKey = (str: string | undefined, key: Key | undefined): void => this.key(str, key ?? {});
  private readonly onEnd = (): void => {
    this.ended = true;
    this.waiter?.(null);
    this.waiter = null;
  };

  constructor(private readonly io: TerminalIO) {
    const input = io.input as RawInput;
    readline.emitKeypressEvents(input);
    input.on("keypress", this.onKey);
    input.on("end", this.onEnd);
    if (input.isTTY && typeof input.setRawMode === "function") {
      this.wasRaw = Boolean(input.isRaw);
      input.setRawMode(true);
    }
    (input as { resume?: () => void }).resume?.();
  }

  close(): void {
    const input = this.io.input as RawInput;
    input.off("keypress", this.onKey);
    input.off("end", this.onEnd);
    if (input.isTTY && typeof input.setRawMode === "function") input.setRawMode(this.wasRaw);
    (input as { pause?: () => void }).pause?.();
  }

  /** Ask a question. Resolves with the trimmed answer. */
  async ask(question: string, opts: { secret?: boolean } = {}): Promise<string> {
    this.io.output.write(question);
    this.secret = Boolean(opts.secret);
    this.active = true;
    try {
      const next = this.lines.shift();
      const line = next !== undefined ? next : this.ended ? null : await new Promise<string | null>((resolve) => (this.waiter = resolve));
      if (line === null) throw new PromptCancelled();
      return line.trim();
    } finally {
      this.active = false;
      this.secret = false;
      this.io.output.write("\n");
    }
  }

  private finishLine(): void {
    const line = this.buf;
    this.buf = "";
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w(line);
    } else this.lines.push(line);
  }

  private key(str: string | undefined, key: Key): void {
    const name = key.name;
    if (key.ctrl && name === "c") {
      this.waiter?.(null);
      this.waiter = null;
      this.ended = true;
      return;
    }
    if (key.ctrl && name === "d" && this.buf === "") {
      this.waiter?.(null);
      this.waiter = null;
      this.ended = true;
      return;
    }
    if (name === "paste-start") return void (this.pasting = true);
    if (name === "paste-end") return void (this.pasting = false);
    if (name === "return" || name === "enter") {
      if (this.pasting) return; // a pasted line break is not "submit"
      this.finishLine();
      return;
    }
    if (name === "backspace") {
      if (this.buf.length > 0) {
        const chars = [...this.buf];
        chars.pop();
        this.buf = chars.join("");
        if (this.active) this.io.output.write(`${ESC}[1D${ESC}[K`);
      }
      return;
    }
    if (key.ctrl || key.meta || str === undefined || str === "") return;
    let clean = "";
    for (const ch of str) {
      const code = ch.codePointAt(0)!;
      if (code >= 32 && code !== 127) clean += ch;
    }
    if (clean === "") return;
    this.buf += clean;
    if (this.active) this.io.output.write(this.secret ? "*".repeat([...clean].length) : clean);
  }
}
