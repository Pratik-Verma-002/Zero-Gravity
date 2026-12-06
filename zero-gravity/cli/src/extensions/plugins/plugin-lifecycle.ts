import { ExtensionError } from "../errors";
import { PluginProcess, type StartOptions } from "./plugin-process";
import type { PluginState } from "./plugin-types";

/**
 * The run state of one enabled plugin. It starts lazily (on first use), is never restarted automatically after a failure
 * (no restart loops), and every failure is turned into an ExtensionError so a broken plugin cannot break zg.
 *   enabled -> starting -> active -> stopped        (normal)
 *   starting|active -> failed -> (user restarts) -> starting
 */
export class PluginRuntime {
  state: PluginState = "enabled";
  lastError: string | null = null;
  #proc: PluginProcess | null = null;
  #starting: Promise<PluginProcess> | null = null;
  readonly #make: () => StartOptions;

  constructor(make: () => StartOptions) {
    this.#make = make;
  }

  get pid(): number | null {
    return this.#proc?.pid ?? null;
  }

  async ensure(): Promise<PluginProcess> {
    if (this.#proc && !this.#proc.closed) return this.#proc;
    if (this.state === "failed") throw new ExtensionError("plugin-failed", `The plugin failed earlier: ${this.lastError ?? "unknown error"}`, "Restart it with: zg plugins restart <id>");
    if (this.#starting) return this.#starting;
    this.state = "starting";
    this.#starting = (async () => {
      try {
        const p = await PluginProcess.start(this.#make());
        p.onClosed(() => {
          if (this.#proc === p && this.state === "active") {
            this.state = "failed";
            this.lastError = "The plugin process stopped unexpectedly.";
          }
        });
        this.#proc = p;
        this.state = "active";
        this.lastError = null;
        return p;
      } catch (err) {
        this.state = "failed";
        this.lastError = err instanceof Error ? err.message : "The plugin could not be started.";
        throw err;
      } finally {
        this.#starting = null;
      }
    })();
    return this.#starting;
  }

  /** Mark a failure seen by a caller (a timeout or an error that stopped the process). */
  noteFailure(err: unknown): void {
    const p = this.#proc;
    if (p?.closed || this.state !== "active") {
      this.state = "failed";
      this.lastError = err instanceof Error ? err.message : "failed";
    }
  }

  async stop(): Promise<void> {
    const p = this.#proc;
    this.#proc = null;
    await p?.stop();
    if (this.state !== "failed") this.state = "stopped";
  }

  /** Clear a failure so the next use starts the plugin again. */
  reset(): void {
    this.state = "enabled";
    this.lastError = null;
  }
}
