/**
 * Owns the lifecycle of one request: a single AbortController, composed with an optional outer signal
 * (the user's Ctrl+C), an idle timer, and guaranteed cleanup.
 */
export type ControllerState = "idle" | "active" | "finished" | "cancelled" | "timed-out";

export class StreamController {
  readonly #abort = new AbortController();
  readonly #outer: AbortSignal | undefined;
  readonly #onOuterAbort = (): void => this.cancel();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #state: ControllerState = "idle";
  #waiter: ((reason: "cancelled" | "timed-out") => void) | null = null;
  readonly #aborted: Promise<"cancelled" | "timed-out">;

  constructor(outer?: AbortSignal) {
    this.#outer = outer;
    this.#aborted = new Promise((resolve) => {
      this.#waiter = resolve;
    });
    if (outer?.aborted) {
      this.#state = "cancelled";
      this.#abort.abort();
      this.#waiter?.("cancelled");
    } else {
      outer?.addEventListener("abort", this.#onOuterAbort, { once: true });
      this.#state = "active";
    }
  }

  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  get state(): ControllerState {
    return this.#state;
  }

  /** Resolves when the request is cancelled or times out. Never rejects. */
  get aborted(): Promise<"cancelled" | "timed-out"> {
    return this.#aborted;
  }

  cancel(): void {
    this.#end("cancelled");
  }

  /** (Re)start the idle timer. Call on every received event. `ms <= 0` disables it. */
  touch(ms: number): void {
    this.#clearTimer();
    if (this.#state !== "active" || ms <= 0) return;
    this.#timer = setTimeout(() => this.#end("timed-out"), ms);
  }

  /** Release the timer and listener. Safe to call more than once. */
  dispose(): void {
    this.#clearTimer();
    this.#outer?.removeEventListener("abort", this.#onOuterAbort);
    if (this.#state === "active") this.#state = "finished";
    // Abort the inner signal so a backend that is still reading drops its connection.
    if (!this.#abort.signal.aborted) this.#abort.abort();
  }

  #end(reason: "cancelled" | "timed-out"): void {
    if (this.#state !== "active") return;
    this.#state = reason;
    this.#clearTimer();
    this.#abort.abort();
    this.#waiter?.(reason);
  }

  #clearTimer(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
