import { spawn } from "node:child_process";
import path from "node:path";

export type Termination = "graceful" | "forced" | "failed";

export interface Killable {
  pid: number | undefined;
  exited: () => boolean;
  waitForExit: (ms: number) => Promise<boolean>;
}

export interface TerminateOptions {
  windows: boolean;
  graceMs: number;
  env: Readonly<Record<string, string | undefined>>;
  /** Injected in tests. */
  signalGroup?: (pid: number, signal: NodeJS.Signals | 0) => boolean;
  runTaskkill?: (args: string[]) => Promise<void>;
}

/** Arguments for taskkill: the process tree of ONE pid we started, never a name or a pattern. */
export function taskkillArgs(pid: number, force: boolean): string[] {
  return ["/pid", String(pid), "/t", ...(force ? ["/f"] : [])];
}

function defaultSignalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function defaultTaskkill(env: Readonly<Record<string, string | undefined>>): (args: string[]) => Promise<void> {
  const root = env["SystemRoot"] ?? env["SYSTEMROOT"];
  const exe = root ? path.join(root, "System32", "taskkill.exe") : "taskkill.exe";
  return (args) =>
    new Promise((resolve) => {
      try {
        const c = spawn(exe, args, { stdio: "ignore", windowsHide: true, shell: false });
        c.once("error", () => resolve());
        c.once("close", () => resolve());
      } catch {
        resolve();
      }
    });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const pause = (child: Killable): Promise<unknown> => (child.exited() ? sleep(50) : child.waitForExit(50));

/**
 * Stops a process we started, and its children. On POSIX the command runs in its own process group,
 * so signalling the group (never a pattern or a name) reaches its children and nothing else. On
 * Windows taskkill /t is pointed at our child's pid. A polite request goes first; force is used only
 * if the process is still there after the grace period.
 */
export async function terminateTree(child: Killable, opts: TerminateOptions): Promise<Termination> {
  const pid = child.pid;
  if (pid === undefined) return child.exited() ? "graceful" : "failed";
  if (opts.windows) {
    const kill = opts.runTaskkill ?? defaultTaskkill(opts.env);
    await kill(taskkillArgs(pid, false));
    if (await child.waitForExit(opts.graceMs)) return "graceful";
    await kill(taskkillArgs(pid, true));
    return (await child.waitForExit(2_000)) ? "forced" : "failed";
  }
  const signal = opts.signalGroup ?? defaultSignalGroup;
  const groupAlive = (): boolean => signal(pid, 0);
  if (!child.exited() || groupAlive()) signal(pid, "SIGTERM");
  const deadline = Date.now() + opts.graceMs;
  while (Date.now() < deadline) {
    if (child.exited() && !groupAlive()) return "graceful";
    await pause(child);
  }
  if (child.exited() && !groupAlive()) return "graceful";
  signal(pid, "SIGKILL");
  const end = Date.now() + 2_000;
  while (Date.now() < end) {
    if (child.exited() && !groupAlive()) return "forced";
    await pause(child);
  }
  return "failed";
}
