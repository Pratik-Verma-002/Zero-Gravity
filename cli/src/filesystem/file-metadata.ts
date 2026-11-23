import { createHash } from "node:crypto";

export type LineEnding = "lf" | "crlf";

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Heuristic used for search and previews: a NUL byte or many undecodable bytes in the first 8 KiB. */
export function looksBinary(head: Uint8Array): boolean {
  const n = Math.min(head.length, 8_192);
  for (let i = 0; i < n; i++) if (head[i] === 0) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(0, n));
    return false;
  } catch {
    // Mostly undecodable bytes means binary. A few (Latin-1 accents, or a character cut at the 8 KiB
    // boundary) is a text file in another encoding, which the readers report as an encoding problem.
    const lenient = new TextDecoder("utf-8").decode(head.subarray(0, n));
    const bad = lenient.split("\uFFFD").length - 1;
    return bad / Math.max(1, lenient.length) > 0.3;
  }
}

export interface Decoded {
  text: string;
  bom: boolean;
}

/** Strict UTF-8 decode. Returns null when the bytes are not valid UTF-8 (so nothing is silently corrupted). */
export function decodeUtf8(buf: Uint8Array): Decoded | null {
  let bom = false;
  let data = buf;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    bom = true;
    data = buf.subarray(3);
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(data), bom };
  } catch {
    return null;
  }
}

export function encodeUtf8(text: string, bom: boolean): Buffer {
  const body = Buffer.from(text, "utf8");
  return bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
}

export function detectLineEnding(text: string): LineEnding {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  return crlf > lf ? "crlf" : "lf";
}

export const toLf = (text: string): string => text.replace(/\r\n/g, "\n");
export const fromLf = (text: string, eol: LineEnding): string => (eol === "crlf" ? text.replace(/\n/g, "\r\n") : text);

/** Lines of a text without counting the empty piece after a final newline. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}
