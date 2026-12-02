import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { encodeMessage, MessageParser } from "./jsonrpc";
import { LspUnavailable } from "./types";

/** Environment names a language server may inherit. API keys and tokens are NOT among them. */
const ENV_ALLOW = ["PATH", "Path", "PATHEXT", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "SystemRoot", "ComSpec", "PREFIX", "JAVA_HOME", "GOPATH", "GOROOT", "GOCACHE", "CARGO_HOME", "RUSTUP_HOME", "NODE_PATH"];

export function serverEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ENV_ALLOW) {
    const v = env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

type Json = Record<string, unknown>;
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; method: string };

/**
 * One running language server. This is the only place in zg that starts one: the program is started directly with an argument
 * list (never a shell), with a small environment, and is always stopped when zg stops using it.
 */
export class LspConnection {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #parser = new MessageParser();
  readonly #pending = new Map<number, Pending>();
  readonly #notify = new Map<string, ((params: unknown) => void)[]>();
  #next = 1;
  #closed: Error | null = null;
  stderrTail = "";

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.#child = child;
    child.stdout.on("data", (c: Buffer) => this.#onData(c));
    child.stderr.on("data", (c: Buffer) => {
      this.stderrTail = (this.stderrTail + c.toString("utf8")).slice(-2000);
    });
    child.on("error", (e) => this.#fail(new LspUnavailable("start-failed", `The language server could not be started: ${e.message}`)));
    child.on("exit", (code, sig) => this.#fail(new LspUnavailable("protocol", `The language server stopped (${sig ?? `exit ${code ?? "?"}`}).`)));
    child.stdin.on("error", () => undefined);
  }

  static start(file: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string | undefined>>): LspConnection {
    const child = spawn(file, [...args], { cwd, env: serverEnv(env), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
    return new LspConnection(child);
  }

  get alive(): boolean {
    return this.#closed === null;
  }

  #fail(err: Error): void {
    if (this.#closed) return;
    this.#closed = err;
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.#pending.clear();
  }

  #onData(chunk: Buffer): void {
    let msgs: unknown[];
    try {
      msgs = this.#parser.push(chunk);
    } catch (e) {
      this.#fail(new LspUnavailable("protocol", (e as Error).message));
      this.kill();
      return;
    }
    for (const m of msgs as Json[]) {
      if (typeof m["id"] === "number" && ("result" in m || "error" in m) && !("method" in m)) {
        const p = this.#pending.get(m["id"]);
        if (!p) continue;
        this.#pending.delete(m["id"]);
        clearTimeout(p.timer);
        if (m["error"]) p.reject(new LspUnavailable("protocol", `The language server refused ${p.method}: ${String((m["error"] as Json)["message"] ?? "error").slice(0, 200)}`));
        else p.resolve(m["result"]);
      } else if (typeof m["method"] === "string") {
        if (m["id"] !== undefined) this.#send({ jsonrpc: "2.0", id: m["id"], result: null }); // server-to-client requests get an empty answer; zg grants nothing
        for (const h of this.#notify.get(m["method"]) ?? []) h(m["params"]);
      }
    }
  }

  #send(msg: unknown): void {
    if (this.#closed || !this.#child.stdin.writable) return;
    this.#child.stdin.write(encodeMessage(msg));
  }

  on(method: string, handler: (params: unknown) => void): void {
    this.#notify.set(method, [...(this.#notify.get(method) ?? []), handler]);
  }

  notify(method: string, params: unknown): void {
    this.#send({ jsonrpc: "2.0", method, params });
  }

  request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (this.#closed) return Promise.reject(this.#closed);
    if (signal?.aborted) return Promise.reject(new LspUnavailable("cancelled", "Cancelled."));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        this.#pending.delete(id);
        clearTimeout(timer);
        this.notify("$/cancelRequest", { id });
        reject(new LspUnavailable("cancelled", "Cancelled."));
      };
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        this.notify("$/cancelRequest", { id });
        reject(new LspUnavailable("timeout", `The language server did not answer ${method} within ${Math.round(timeoutMs / 1000)}s.`, "Raise advanced.lsp.requestTimeoutSeconds, or use the index-based fallback."));
      }, timeoutMs);
      timer.unref?.();
      this.#pending.set(id, { resolve: (v) => (signal?.removeEventListener("abort", onAbort), resolve(v)), reject: (e) => (signal?.removeEventListener("abort", onAbort), reject(e)), timer, method });
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  kill(): void {
    try {
      this.#child.kill();
    } catch {
      /* already gone */
    }
  }

  /** Ask the server to shut down politely, then make sure it is gone. */
  async stop(): Promise<void> {
    if (this.alive) {
      try {
        await this.request("shutdown", null, 2000);
        this.notify("exit", null);
      } catch {
        /* the kill below is enough */
      }
    }
    await new Promise<void>((resolve) => {
      if (this.#child.exitCode !== null || this.#child.killed) return resolve();
      const t = setTimeout(() => (this.kill(), resolve()), 1000);
      t.unref?.();
      this.#child.once("exit", () => (clearTimeout(t), resolve()));
      this.kill();
    });
    this.#fail(new LspUnavailable("cancelled", "stopped"));
  }
}
