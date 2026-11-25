import type { CommandResult } from "./command-result";

const MAX_HISTORY = 50;
const OUTPUT_KEPT = 2_000;

export interface HistoryEntry extends Omit<CommandResult, "output"> {
  /** Last part of the output (bounded, redacted). Cleared by /exec clear. */
  outputTail: string;
}

/** What ran in this chat session. In memory only; nothing is saved to disk. */
export class CommandSession {
  readonly #entries: HistoryEntry[] = [];

  record(result: CommandResult): void {
    const { output, ...rest } = result;
    this.#entries.push({ ...rest, outputTail: output.length > OUTPUT_KEPT ? `[...]\n${output.slice(-OUTPUT_KEPT)}` : output });
    while (this.#entries.length > MAX_HISTORY) this.#entries.shift();
  }

  list(): readonly HistoryEntry[] {
    return this.#entries;
  }

  /** Clears the stored output of past commands. The list itself (what ran, exit codes) is kept as a record. */
  clearOutput(): number {
    let n = 0;
    for (const e of this.#entries) {
      if (e.outputTail !== "") n++;
      e.outputTail = "";
    }
    return n;
  }
}
