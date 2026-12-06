import { createReadStream, promises as fsp } from "node:fs";
import { createInterface } from "node:readline";
import { FsError, fromNodeError } from "./filesystem-errors";
import { decodeUtf8, detectLineEnding, looksBinary, sha256, splitLines, type LineEnding } from "./file-metadata";
import type { PathValidator } from "./path-validator";

export interface ReadOptions {
  maxBytes: number;
  /** 1-based inclusive line range. */
  range?: { start: number; end: number };
  allowSensitive?: boolean;
  numbered?: boolean;
}

export interface ReadResult {
  path: string;
  size: number;
  /** sha256 of the whole file; null when only a range of a larger file was read. */
  hash: string | null;
  startLine: number;
  endLine: number;
  /** Total number of lines, when the whole file was read. */
  totalLines: number | null;
  content: string;
  truncated: boolean;
  eol: LineEnding;
  bom: boolean;
}

export const MAX_RANGE_LINES = 2_000;
const MAX_SCAN_BYTES = 32 * 1024 * 1024;

function numberLines(lines: readonly string[], first: number): string {
  const width = String(first + lines.length).length;
  return lines.map((l, i) => `${String(first + i).padStart(width)}  ${l}`).join("\n");
}

/** Read a text file safely: size limit, binary and encoding checks, optional line range without loading everything. */
export async function readTextFile(v: PathValidator, input: string, opts: ReadOptions): Promise<ReadResult> {
  const { rel, abs } = await v.resolveExisting(input, opts.allowSensitive ? { allowSensitive: true } : {});
  let handle;
  try {
    handle = await fsp.open(abs, "r");
  } catch (err) {
    throw fromNodeError(err, rel);
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new FsError(st.isDirectory() ? "is-directory" : "not-a-file", `${rel} is not a regular file.`);
    const head = Buffer.alloc(Math.min(8_192, st.size));
    if (head.length > 0) await handle.read(head, 0, head.length, 0);
    if (looksBinary(head)) throw new FsError("binary", `${rel} looks like a binary file and was not read.`);

    if (opts.range) {
      const { start, end } = opts.range;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) throw new FsError("invalid-operation", "The line range must be whole numbers with 1 <= start <= end.");
      if (end - start + 1 > MAX_RANGE_LINES) throw new FsError("too-large", `A range can cover at most ${MAX_RANGE_LINES} lines at a time.`);
      if (st.size <= opts.maxBytes) {
        const whole = await readWhole(handle, st.size, rel);
        return slice(rel, whole, opts, st.size);
      }
      return streamRange(handle, abs, rel, st.size, opts);
    }
    if (st.size > opts.maxBytes) throw new FsError("too-large", `${rel} is ${st.size.toLocaleString("en-US")} bytes; the limit is ${opts.maxBytes.toLocaleString("en-US")}.`, "Read a line range instead, for example /read <path> 1-120.");
    return slice(rel, await readWhole(handle, st.size, rel), opts, st.size);
  } finally {
    await handle.close();
  }
}

async function readWhole(handle: import("node:fs/promises").FileHandle, size: number, rel: string): Promise<Buffer> {
  const buf = Buffer.alloc(size);
  let off = 0;
  while (off < size) {
    const { bytesRead } = await handle.read(buf, off, size - off, off);
    if (bytesRead === 0) break;
    off += bytesRead;
  }
  if (off !== size) throw new FsError("stale", `${rel} changed while it was being read. Try again.`);
  return buf;
}

function slice(rel: string, buf: Buffer, opts: ReadOptions, size: number): ReadResult {
  const decoded = decodeUtf8(buf);
  if (!decoded) throw new FsError("invalid-encoding", `${rel} is not valid UTF-8 text, so it was not read.`, "Only UTF-8 text files are supported.");
  const eol = detectLineEnding(decoded.text);
  const lines = splitLines(decoded.text.replace(/\r\n/g, "\n"));
  const total = lines.length;
  const start = opts.range?.start ?? 1;
  const end = Math.min(opts.range?.end ?? total, total);
  if (opts.range && start > total) throw new FsError("invalid-operation", `${rel} has only ${total} line${total === 1 ? "" : "s"}.`);
  const picked = lines.slice(start - 1, end);
  const content = opts.numbered ? numberLines(picked, start) : picked.join("\n");
  return { path: rel, size, hash: sha256(buf), startLine: start, endLine: Math.max(start, end), totalLines: total, content, truncated: false, eol, bom: decoded.bom };
}

async function streamRange(handle: import("node:fs/promises").FileHandle, abs: string, rel: string, size: number, opts: ReadOptions): Promise<ReadResult> {
  void handle;
  const { start, end } = opts.range as { start: number; end: number };
  const picked: string[] = [];
  let n = 0;
  const stream = createReadStream(abs, { encoding: "utf8", end: Math.min(size, MAX_SCAN_BYTES) - 1 });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      n += 1;
      if (n >= start && n <= end) picked.push(line);
      if (n >= end) break;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  if (n < start) throw new FsError("invalid-operation", `Line ${start} was not found in the first part of ${rel}.`);
  const content = opts.numbered ? numberLines(picked, start) : picked.join("\n");
  return { path: rel, size, hash: null, startLine: start, endLine: start + picked.length - 1, totalLines: null, content, truncated: size > MAX_SCAN_BYTES, eol: "lf", bom: false };
}
