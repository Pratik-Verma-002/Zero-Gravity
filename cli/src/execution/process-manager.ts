import { spawn, type ChildProcess } from "node:child_process";
import { ExecutionError } from "./errors/execution-errors";
import { terminateTree, type Termination } from "./cancellation";
import type { OutputCollector } from "./output-stream";

export interface SpawnPlan {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  windowsVerbatimArguments?: boolean;
}

export type RunStatus = "completed" | "failed" | "timed-out" | "cancelled" | "spawn-error";

export interface RunResult {
  status: RunStatus;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  /** How a timeout or cancellation went. */
  termination?: Termination;
  spawnError?: { kind: "not-found" | "permission" | "other"; message: string };
}

export interface RunOptions {
  timeoutMs: number;
  graceMs: number;
  signal?: AbortSignal;
  collector: OutputCollector;
  windows: boolean;
  /** Environment used only to find taskkill on Windows. */
  parentEnv: Readonly<Record<string, string | undefined>>;
  onHeartbeat?: (elapsedMs: number) => void;
  heartbeatMs?: number;
}

export interface ActiveProcess {
  id: string;
  pid: number | undefined;
  startedAt: number;
  state: "starting" | "running" | "stopping";
}

type SpawnFn = typeof spawn;

/**
 * Starts and stops processes. It accepts only a SpawnPlan, which the command engine builds from an
 * approved command, and it never uses a shell by itself. It enforces the concurrency limit, refuses to
 * run the same operation id twice, applies the timeout and cleans up the whole process tree.
 */
export class ProcessManager {
  readonly #active = new Map<string, { info: ActiveProcess; cancel: () => void }>();
  readonly #used = new Set<string>();
  readonly #max: () => number;
  readonly #spawn: SpawnFn;

  constructor(opts: { maxConcurrent: () => number; spawnFn?: SpawnFn }) {
    this.#max = opts.maxConcurrent;
    this.#spawn = opts.spawnFn ?? spawn;
  }

  active(): ActiveProcess[] {
    return [...this.#active.values()].map((a) => ({ ...a.info }));
  }

  /** Ask a running operation to stop. Returns false when nothing with that id (or nothing at all) is running. */
  cancel(id?: string): boolean {
    const targets = id === undefined ? [...this.#active.values()] : this.#active.has(id) ? [this.#active.get(id) as { cancel: () => void }] : [];
    for (const t of targets) t.cancel();
    return targets.length > 0;
  }

  async run(id: string, plan: SpawnPlan, opts: RunOptions): Promise<RunResult> {
    if (this.#used.has(id)) throw new ExecutionError("duplicate", "This command was already started. It will not be run a second time.", "Ask for a new proposal if you want to run it again.");
    if (this.#active.size >= this.#max()) throw new ExecutionError("too-many-processes", `The limit of ${this.#max()} running command(s) is reached.`, "Wait for it to finish or cancel it.");
    this.#used.add(id);
    const startedAt = Date.now();
    const info: ActiveProcess = { id, pid: undefined, startedAt, state: "starting" };

    let child: ChildProcess;
    try {
      child = this.#spawn(plan.file, plan.args, {
        cwd: plan.cwd,
        env: plan.env,
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        detached: !opts.windows,
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (err) {
      return { status: "spawn-error", exitCode: null, signal: null, durationMs: Date.now() - startedAt, spawnError: classifySpawn(err) };
    }
    info.pid = child.pid;

    let exited = false;
    let exitCode: number | null = null;
    let exitSignal: string | null = null;
    let spawnErr: RunResult["spawnError"];
    const exitWaiters: (() => void)[] = [];
    const markExit = (): void => {
      exited = true;
      for (const w of exitWaiters.splice(0)) w();
    };
    const waitForExit = (ms: number): Promise<boolean> =>
      exited
        ? Promise.resolve(true)
        : new Promise((resolve) => {
            const t = setTimeout(() => resolve(exited), ms);
            exitWaiters.push(() => {
              clearTimeout(t);
              resolve(true);
            });
          });

    let closed!: () => void;
    const closedP = new Promise<void>((r) => (closed = r));
    child.stdout?.on("data", (b: Buffer) => opts.collector.push("stdout", b));
    child.stderr?.on("data", (b: Buffer) => opts.collector.push("stderr", b));
    child.once("error", (err) => {
      if (child.pid === undefined) spawnErr = classifySpawn(err);
      markExit();
      closed();
    });
    child.once("exit", (code, signal) => {
      exitCode = code;
      exitSignal = signal;
      markExit();
    });
    child.once("close", () => {
      markExit();
      closed();
    });

    let reason: "timeout" | "cancel" | null = null;
    let termination: Termination | undefined;
    let stopping: Promise<void> | null = null;
    const stop = (why: "timeout" | "cancel"): void => {
      if (reason !== null) return;
      reason = why;
      info.state = "stopping";
      stopping = terminateTree({ pid: child.pid, exited: () => exited, waitForExit }, { windows: opts.windows, graceMs: opts.graceMs, env: opts.parentEnv }).then((t) => {
        termination = t;
        // Children that kept the pipes open must not keep us waiting.
        child.stdout?.destroy();
        child.stderr?.destroy();
        markExit();
        closed();
      });
    };
    this.#active.set(id, { info, cancel: () => stop("cancel") });
    info.state = "running";

    const timer = setTimeout(() => stop("timeout"), opts.timeoutMs);
    const onAbort = (): void => stop("cancel");
    if (opts.signal?.aborted) stop("cancel");
    else opts.signal?.addEventListener("abort", onAbort, { once: true });
    const beat = opts.onHeartbeat ? setInterval(() => opts.onHeartbeat?.(Date.now() - startedAt), opts.heartbeatMs ?? 10_000) : null;
    const idle = setInterval(() => opts.collector.flush(), 400);

    try {
      await closedP;
      if (stopping) await stopping;
    } finally {
      clearTimeout(timer);
      if (beat) clearInterval(beat);
      clearInterval(idle);
      opts.signal?.removeEventListener("abort", onAbort);
      this.#active.delete(id);
      opts.collector.end();
    }

    const durationMs = Date.now() - startedAt;
    if (spawnErr) return { status: "spawn-error", exitCode: null, signal: null, durationMs, spawnError: spawnErr };
    if (reason === "timeout") return { status: "timed-out", exitCode, signal: exitSignal, durationMs, ...(termination ? { termination } : {}) };
    if (reason === "cancel") return { status: "cancelled", exitCode, signal: exitSignal, durationMs, ...(termination ? { termination } : {}) };
    return { status: exitCode === 0 ? "completed" : "failed", exitCode, signal: exitSignal, durationMs };
  }
}

function classifySpawn(err: unknown): NonNullable<RunResult["spawnError"]> {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return { kind: "not-found", message: "The program could not be found when it was started." };
  if (code === "EACCES" || code === "EPERM") return { kind: "permission", message: "The system refused to run the program (permission denied)." };
  if (code === "EINVAL") return { kind: "other", message: "The system rejected the command (invalid arguments for this platform)." };
  return { kind: "other", message: "The program could not be started." };
}
