export interface SseEvent {
  event: string | undefined;
  data: string;
}

/**
 * Incremental Server-Sent Events parser. Handles events split across network
 * chunks, CRLF/LF/CR line endings, multi-line data and comment lines.
 * An incomplete trailing event (no terminating blank line) is dropped on purpose:
 * it is evidence of an interrupted stream, not a complete event.
 */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder("utf-8");
  const reader = body.getReader();
  let buffer = "";
  let event: string | undefined;
  let data: string[] = [];

  const flush = (): SseEvent | null => {
    if (data.length === 0) {
      event = undefined;
      return null;
    }
    const out: SseEvent = { event, data: data.join("\n") };
    event = undefined;
    data = [];
    return out;
  };

  function* drain(): Generator<SseEvent> {
    let idx: number;
    // Split on any line terminator; a trailing lone "\r" may be half of "\r\n", so keep it buffered.
    while ((idx = buffer.search(/\r\n|\n|\r(?!$)/)) !== -1) {
      const m = /^(\r\n|\n|\r)/.exec(buffer.slice(idx));
      const termLen = m?.[0].length ?? 1;
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + termLen);
      if (line === "") {
        const ev = flush();
        if (ev) yield ev;
      } else if (line.startsWith(":")) {
        continue;
      } else {
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let val = colon === -1 ? "" : line.slice(colon + 1);
        if (val.startsWith(" ")) val = val.slice(1);
        if (field === "data") data.push(val);
        else if (field === "event") event = val;
      }
    }
  }

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        // A lone "\r" at the very end is a complete line terminator.
        if (buffer.endsWith("\r")) buffer += "\n";
        yield* drain();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      yield* drain();
    }
  } finally {
    reader.releaseLock();
  }
}

/** Newline-delimited JSON lines (Ollama). Yields each non-empty line; a partial last line is dropped. */
export async function* parseNdjson(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8");
  const reader = body.getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) yield line;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
