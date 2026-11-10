import readline from "node:readline";
import { symbolsFor } from "./symbols";
import type { Style } from "./style";

export interface SpinnerOptions {
  output: NodeJS.WritableStream;
  /** Disabled spinners print nothing at all (non-TTY output, CI, pipes). */
  enabled: boolean;
  style: Style;
  intervalMs?: number;
}

/** A single-line "working" indicator. Cleans up its line when stopped. */
export class Spinner {
  readonly #options: SpinnerOptions;
  readonly #frames: readonly string[];
  #timer: NodeJS.Timeout | null = null;
  #label = "";
  #frame = 0;

  constructor(options: SpinnerOptions) {
    this.#options = options;
    this.#frames = symbolsFor(options.style.unicode).spinner;
  }

  get active(): boolean {
    return this.#timer !== null;
  }

  start(label: string): void {
    if (!this.#options.enabled || this.active) return;
    this.#label = label;
    this.#frame = 0;
    this.tick();
    this.#timer = setInterval(() => this.tick(), this.#options.intervalMs ?? 90);
    this.#timer.unref();
  }

  /** Draw the next frame. Public so tests can step the animation without timers. */
  tick(): void {
    if (!this.#options.enabled) return;
    const { output, style } = this.#options;
    const frame = this.#frames[this.#frame % this.#frames.length] ?? "";
    this.#frame += 1;
    readline.cursorTo(output, 0);
    readline.clearLine(output, 0);
    output.write(`  ${style.cyan(frame)} ${style.dim(this.#label)}`);
  }

  stop(): void {
    if (this.#timer === null) return;
    clearInterval(this.#timer);
    this.#timer = null;
    readline.cursorTo(this.#options.output, 0);
    readline.clearLine(this.#options.output, 0);
  }
}
