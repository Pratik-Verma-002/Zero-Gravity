import { StringDecoder } from "node:string_decoder";
import { redactSecrets } from "../utils/redact";

export type OutputStreamName = "stdout" | "stderr";
export interface OutputLine {
  stream: OutputStreamName;
  text: string;
}

export interface OutputSnapshot {
  lines: OutputLine[];
  text: string;
  truncated: boolean;
  omittedBytes: number;
  totalBytes: number;
}

const MAX_PARTIAL = 4_096;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const KEY_VALUE = /\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)[A-Z0-9_]*)=(\S+)/g;

/** Make one line of command output safe to show, keep and send onward: no terminal control codes, no secrets. */
export function cleanLine(raw: string, hidden: readonly string[]): string {
  let out = raw.replace(ANSI, "");
  let flat = "";
  for (const ch of out) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\t") flat += "  ";
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    else flat += ch;
  }
  out = redactSecrets(flat).replace(KEY_VALUE, "$1=[REDACTED]");
  for (const secret of hidden) if (secret.length >= 8) out = out.split(secret).join("[REDACTED]");
  return out;
}

/** What the process manager needs from an output collector. */
export interface OutputSink {
  push(stream: OutputStreamName, chunk: Buffer): void;
  flush(stream?: OutputStreamName): void;
  end(): void;
}

export interface CollectorOptions {
  maxBytes: number;
  /** Values (provider keys) that must never appear, whatever the program prints. */
  hidden?: readonly string[];
  onLine?: (line: OutputLine) => void;
}

/**
 * Turns raw process output into clean, redacted lines. Memory is bounded: the first half and the last
 * half of the budget are kept and the middle is dropped (errors usually come last). Live display stops
 * at the budget with one notice, but the process is always drained so it never blocks on a full pipe.
 */
export class OutputCollector implements OutputSink {
  readonly #opts: CollectorOptions;
  readonly #decoders: Record<OutputStreamName, StringDecoder> = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
  readonly #partial: Record<OutputStreamName, string> = { stdout: "", stderr: "" };
  readonly #inKey: Record<OutputStreamName, boolean> = { stdout: false, stderr: false };
  readonly #head: OutputLine[] = [];
  readonly #tail: OutputLine[] = [];
  #headBytes = 0;
  #tailBytes = 0;
  #omitted = 0;
  #total = 0;
  #shown = 0;
  #noticeShown = false;

  constructor(opts: CollectorOptions) {
    this.#opts = opts;
  }

  push(stream: OutputStreamName, chunk: Buffer): void {
    this.#total += chunk.length;
    const text = this.#partial[stream] + this.#decoders[stream].write(chunk);
    const pieces = text.split(/\r\n|\n|\r/);
    this.#partial[stream] = pieces.pop() ?? "";
    for (const p of pieces) this.#line(stream, p);
    while (this.#partial[stream].length > MAX_PARTIAL) {
      this.#line(stream, this.#partial[stream].slice(0, MAX_PARTIAL));
      this.#partial[stream] = this.#partial[stream].slice(MAX_PARTIAL);
    }
  }

  /** Emit text that has not ended in a newline yet (used when the program has been quiet for a moment, and at the end). */
  flush(stream?: OutputStreamName): void {
    for (const s of stream ? [stream] : (["stdout", "stderr"] as const)) {
      const rest = this.#partial[s] + (stream === undefined ? this.#decoders[s].end() : "");
      this.#partial[s] = "";
      if (rest !== "") this.#line(s, rest);
    }
  }

  end(): void {
    this.flush();
  }

  #line(stream: OutputStreamName, raw: string): void {
    let text: string;
    // A private key block is hidden entirely, not just its header line.
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw)) {
      this.#inKey[stream] = true;
      text = "[REDACTED private key]";
    } else if (this.#inKey[stream]) {
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(raw)) this.#inKey[stream] = false;
      return;
    } else text = cleanLine(raw, this.#opts.hidden ?? []);
    const line: OutputLine = { stream, text };
    const size = Buffer.byteLength(text) + 1;
    const half = Math.floor(this.#opts.maxBytes / 2);
    if (this.#headBytes + size <= half && this.#tail.length === 0) {
      this.#head.push(line);
      this.#headBytes += size;
    } else {
      this.#tail.push(line);
      this.#tailBytes += size;
      const limit = this.#opts.maxBytes - half;
      while (this.#tailBytes > limit && this.#tail.length > 0) {
        const old = this.#tail.shift() as OutputLine;
        const b = Buffer.byteLength(old.text) + 1;
        this.#tailBytes -= b;
        this.#omitted += b;
      }
    }
    if (this.#shown + size <= this.#opts.maxBytes) {
      this.#shown += size;
      this.#opts.onLine?.(line);
    } else if (!this.#noticeShown) {
      this.#noticeShown = true;
      this.#opts.onLine?.({ stream: "stderr", text: "[live output limit reached; the end of the output is kept for the summary]" });
    }
  }

  snapshot(): OutputSnapshot {
    const lines = [...this.#head];
    if (this.#omitted > 0) lines.push({ stream: "stderr", text: `[... ${this.#omitted} bytes of output omitted ...]` });
    lines.push(...this.#tail);
    return { lines, text: lines.map((l) => l.text).join("\n"), truncated: this.#omitted > 0, omittedBytes: this.#omitted, totalBytes: this.#total };
  }
}

export interface RawSnapshot {
  /** Standard output exactly as the program wrote it (UTF-8 decoded), cut at `maxBytes`. */
  stdout: string;
  truncated: boolean;
  totalBytes: number;
  /** Standard error as clean, redacted lines. */
  stderr: string;
}

/**
 * Collector for machine-readable output (Git's porcelain formats, unified diffs): standard output is kept
 * exactly as written, up to a byte limit, while standard error is cleaned and redacted like normal output.
 * Callers must treat the text as untrusted and clean it before showing it (see git-text).
 */
export class RawStdoutCollector implements OutputSink {
  readonly #max: number;
  readonly #decoder = new StringDecoder("utf8");
  readonly #err: OutputCollector;
  #out = "";
  #kept = 0;
  #total = 0;
  #truncated = false;

  constructor(opts: { maxBytes: number; hidden?: readonly string[] }) {
    this.#max = opts.maxBytes;
    this.#err = new OutputCollector({ maxBytes: 16_384, ...(opts.hidden ? { hidden: opts.hidden } : {}) });
  }

  push(stream: OutputStreamName, chunk: Buffer): void {
    if (stream === "stderr") return this.#err.push("stderr", chunk);
    this.#total += chunk.length;
    if (this.#kept >= this.#max) {
      this.#truncated = true;
      return;
    }
    const room = this.#max - this.#kept;
    const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (chunk.length > room) this.#truncated = true;
    this.#kept += part.length;
    this.#out += this.#decoder.write(part);
  }

  flush(stream?: OutputStreamName): void {
    if (stream !== "stdout") this.#err.flush("stderr");
  }

  end(): void {
    this.#out += this.#decoder.end();
    this.#err.end();
  }

  snapshot(): RawSnapshot {
    return { stdout: this.#out, truncated: this.#truncated, totalBytes: this.#total, stderr: this.#err.snapshot().text };
  }
}
