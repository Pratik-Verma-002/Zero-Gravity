/** JSON-RPC 2.0 message framing for the Language Server Protocol (`Content-Length` headers). Pure functions, easy to test. */

export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export function encodeMessage(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
}

/** Collects bytes and yields complete messages. A malformed header or an oversized message throws. */
export class MessageParser {
  #buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.#buf = this.#buf.length ? Buffer.concat([this.#buf, chunk]) : chunk;
    const out: unknown[] = [];
    for (;;) {
      const headerEnd = this.#buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (this.#buf.length > 8192) throw new Error("language server sent an oversized header");
        return out;
      }
      const header = this.#buf.subarray(0, headerEnd).toString("ascii");
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) throw new Error("language server sent a message without Content-Length");
      const len = Number(m[1]);
      if (len > MAX_MESSAGE_BYTES) throw new Error("language server sent a message larger than the limit");
      const start = headerEnd + 4;
      if (this.#buf.length < start + len) return out;
      const body = this.#buf.subarray(start, start + len).toString("utf8");
      this.#buf = this.#buf.subarray(start + len);
      try {
        out.push(JSON.parse(body));
      } catch {
        throw new Error("language server sent invalid JSON");
      }
    }
  }
}
