import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { ExtensionError } from "../errors";
import { redactSecrets } from "../../utils/redact";
import type { PluginPermission } from "./plugin-types";

/**
 * Runs one plugin in its own operating-system process and talks to it over stdin/stdout (one JSON object per line).
 * This is the only place in zg that starts a plugin. The program is started directly with an argument list (never a shell).
 */
export interface StartOptions {
  nodePath: string;
  hostFile: string;
  pluginDir: string;
  main: string;
  /** `--permission` (or the older flag), or null when this Node.js has none. */
  permissionFlag: string | null;
  /** The complete environment of the plugin process (already minimal). */
  env: Record<string, string>;
  init: { pluginId: string; permissions: PluginPermission[]; config: Record<string, string | number | boolean>; declaredTools: string[]; declaredCommands: string[] };
  startTimeoutMs: number;
  callTimeoutMs: number;
  maxMessageBytes: number;
  /** Requests the plugin makes of zg. `log` is fire-and-forget. Throw to refuse. */
  onHost: (method: string, params: unknown) => Promise<unknown>;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class PluginProcess {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #o: StartOptions;
  readonly #pending = new Map<number, Pending>();
  #buf = "";
  #next = 1;
  #stderr = "";
  #closed = false;
  #closeHandlers: (() => void)[] = [];
  declared: { tools: string[]; commands: string[] } = { tools: [], commands: [] };

  private constructor(child: ChildProcessWithoutNullStreams, o: StartOptions) {
    this.#child = child;
    this.#o = o;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => this.#onData(d));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => {
      this.#stderr = (this.#stderr + d).slice(-2000);
    });
    child.on("error", (err) => this.#fail(new ExtensionError("plugin-failed", `The plugin process could not be started (${(err as NodeJS.ErrnoException).code ?? "error"}).`)));
    child.on("close", () => this.#fail(new ExtensionError("plugin-failed", "The plugin process stopped.")));
    child.stdin.on("error", () => undefined);
  }

  static async start(o: StartOptions): Promise<PluginProcess> {
    const flags = o.permissionFlag ? [o.permissionFlag, `--allow-fs-read=${o.pluginDir}`, `--allow-fs-read=${path.dirname(o.hostFile)}`] : [];
    const child = spawn(o.nodePath, [...flags, "--no-warnings", o.hostFile, o.pluginDir, o.main], { cwd: o.pluginDir, env: o.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
    const p = new PluginProcess(child, o);
    try {
      const res = (await p.#request({ type: "init", ...o.init, permissions: o.init.permissions }, o.startTimeoutMs)) as { tools: string[]; commands: string[] };
      p.declared = { tools: res.tools ?? [], commands: res.commands ?? [] };
      return p;
    } catch (err) {
      const tail = redactSecrets(p.stderrTail);
      await p.stop();
      if (err instanceof ExtensionError) throw new ExtensionError(err.code, `${err.message}${tail ? ` Plugin output: ${tail.slice(-200)}` : ""}`);
      throw err;
    }
  }

  get pid(): number | null {
    return this.#child.pid ?? null;
  }
  get closed(): boolean {
    return this.#closed;
  }
  get stderrTail(): string {
    return this.#stderr.trim();
  }
  onClosed(fn: () => void): void {
    this.#closeHandlers.push(fn);
  }

  #fail(err: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const [, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.#pending.clear();
    for (const h of this.#closeHandlers) h();
  }

  #write(m: unknown): void {
    if (!this.#closed) this.#child.stdin.write(`${JSON.stringify(m)}\n`);
  }

  #onData(d: string): void {
    this.#buf += d;
    if (this.#buf.length > this.#o.maxMessageBytes * 2 && !this.#buf.includes("\n")) {
      this.#fail(new ExtensionError("plugin-failed", "The plugin sent a message larger than the limit and was stopped."));
      this.#child.kill();
      return;
    }
    for (let i = this.#buf.indexOf("\n"); i >= 0; i = this.#buf.indexOf("\n")) {
      const line = this.#buf.slice(0, i);
      this.#buf = this.#buf.slice(i + 1);
      if (line.length > this.#o.maxMessageBytes) {
        this.#fail(new ExtensionError("plugin-failed", "The plugin sent a message larger than the limit and was stopped."));
        this.#child.kill();
        return;
      }
      let msg: { type?: string; id?: number; ok?: boolean; result?: unknown; error?: string; reqId?: number; method?: string; params?: unknown };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        continue; // not protocol text
      }
      if (msg.type === "result" && typeof msg.id === "number") {
        const p = this.#pending.get(msg.id);
        if (!p) continue;
        this.#pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new ExtensionError("plugin-failed", `The plugin reported an error: ${redactSecrets(String(msg.error ?? "failed")).slice(0, 300)}`));
      } else if (msg.type === "host" && typeof msg.method === "string") void this.#hostRequest(msg.reqId ?? 0, msg.method, msg.params);
    }
  }

  async #hostRequest(reqId: number, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.#o.onHost(method, params);
      if (reqId) this.#write({ type: "host-result", reqId, ok: true, result });
    } catch (err) {
      if (reqId) this.#write({ type: "host-result", reqId, ok: false, error: err instanceof Error ? err.message.slice(0, 300) : "refused" });
    }
  }

  #request(msg: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(new ExtensionError("plugin-failed", "The plugin process is not running."));
      const id = this.#next++;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new ExtensionError("plugin-failed", `The plugin did not answer within ${Math.round(timeoutMs / 1000)} seconds and was stopped.`));
        void this.stop();
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      signal?.addEventListener(
        "abort",
        () => {
          if (!this.#pending.delete(id)) return;
          clearTimeout(timer);
          reject(new ExtensionError("plugin-failed", "Cancelled. The plugin was stopped."));
          void this.stop();
        },
        { once: true },
      );
      this.#write({ ...msg, id });
    });
  }

  async call(type: "call-tool" | "run-command", name: string, args: unknown, signal?: AbortSignal): Promise<{ text: string }> {
    const res = (await this.#request({ type, name, args }, this.#o.callTimeoutMs, signal)) as { text?: unknown };
    if (typeof res?.text !== "string") throw new ExtensionError("plugin-failed", "The plugin returned something that is not text.");
    return { text: res.text };
  }

  /** Ask the plugin to finish, then stop the process. Only this process is ever stopped (zg never kills by name). */
  async stop(): Promise<void> {
    if (this.#child.exitCode === null && !this.#closed) {
      this.#write({ type: "shutdown" });
    }
    const exited = new Promise<void>((resolve) => {
      if (this.#child.exitCode !== null || this.#closed) return resolve();
      this.#child.once("close", () => resolve());
    });
    const kill = setTimeout(() => this.#child.kill("SIGTERM"), 1500);
    const hard = setTimeout(() => this.#child.kill("SIGKILL"), 3500);
    await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 4500))]);
    clearTimeout(kill);
    clearTimeout(hard);
    this.#fail(new ExtensionError("plugin-failed", "The plugin process stopped."));
  }
}
