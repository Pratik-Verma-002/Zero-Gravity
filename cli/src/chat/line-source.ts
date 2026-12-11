import type readline from "node:readline";

/**
 * Where the chat loop gets its lines of input from: the interactive composer on a terminal,
 * or plain readline when input is piped. The loop only needs this much.
 */
export interface LineSource extends AsyncIterable<string> {
  /** The text typed so far and not yet sent. */
  readonly line: string;
  prompt(): void;
  pause(): void;
  resume(): void;
  close(): void;
  /** Throw away the typed text. */
  clearLine(): void;
  on(event: "SIGINT" | "close", listener: () => void): this;
}

/** Wrap a readline interface (piped input) as a line source. */
export function fromReadline(rl: readline.Interface): LineSource {
  const source: LineSource = {
    get line() {
      return rl.line;
    },
    prompt: () => rl.prompt(),
    pause: () => void rl.pause(),
    resume: () => void rl.resume(),
    close: () => rl.close(),
    clearLine: () => rl.write(null as unknown as string, { ctrl: true, name: "u" }),
    on(event, listener) {
      rl.on(event, listener);
      return source;
    },
    [Symbol.asyncIterator]: () => rl[Symbol.asyncIterator](),
  };
  return source;
}
