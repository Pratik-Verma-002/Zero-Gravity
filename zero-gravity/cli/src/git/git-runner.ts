import { ApprovedCommand } from "../execution/command-approval";
import type { CommandEngine } from "../execution/command-engine";
import type { PreparedCommand } from "../execution/command-validator";
import { ExecutionError } from "../execution/errors/execution-errors";
import type { GitSettings } from "../config/schema";
import { GitError } from "./git-errors";
import { assertReadArgs, assertWriteArgs, type WriteShape } from "./git-validation";

export interface GitOutput {
  ok: boolean;
  exitCode: number | null;
  /** Standard output exactly as Git wrote it (untrusted text). */
  stdout: string;
  /** Standard error, cleaned and redacted. */
  stderr: string;
  /** The output limit was reached and the end was cut. */
  truncated: boolean;
}

export interface RunnerDeps {
  engine: CommandEngine;
  settings: () => GitSettings;
  windows: boolean;
}

/**
 * Settings handed to every Git process through the environment. They switch off the things a repository's
 * own configuration could use to run programs while we only want to look or make one small change:
 * file-system monitors, hooks, background maintenance, prompts. (Filter and textconv drivers named in a
 * repository's own configuration cannot be switched off this way; see docs/GIT.md.)
 */
export function hardeningEnv(windows: boolean, write: boolean): Record<string, string> {
  const pairs: [string, string][] = [
    ["core.fsmonitor", "false"],
    ["core.hooksPath", windows ? "NUL" : "/dev/null"],
    ["core.quotepath", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["color.ui", "false"],
  ];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length), GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1", LC_ALL: "C" };
  pairs.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  if (!write) env["GIT_OPTIONAL_LOCKS"] = "0";
  return env;
}

function translate(err: unknown): GitError {
  if (err instanceof GitError) return err;
  if (err instanceof ExecutionError) {
    switch (err.code) {
      case "not-found":
        return new GitError("not-installed", "Git is not installed (or is not on your PATH).", "Install Git (Termux: pkg install git) and try again. zg does not install programs.");
      case "denied":
        return new GitError("denied", err.message, err.hint);
      case "blocked":
      case "not-approved":
        return new GitError("blocked", err.message, err.hint);
      case "stale":
        return new GitError("stale", err.message, err.hint);
      case "duplicate":
        return new GitError("busy", err.message, err.hint);
      case "too-many-processes":
        return new GitError("busy", err.message, err.hint);
      case "unsupported-platform":
        return new GitError("failed", err.message, err.hint);
      case "outside-workspace":
      case "no-workspace":
        return new GitError("no-workspace", err.message, err.hint);
      default:
        return new GitError("failed", err.message, err.hint);
    }
  }
  return new GitError("failed", "The Git command could not be run.");
}

/**
 * The Git module's only way to run Git. It does not start processes itself: every command is prepared and
 * risk-checked by the Phase 7 command engine and started by its process manager. Reads (status, diff, log,
 * ...) run without a prompt because the engine accepts only commands rated low risk for this path;
 * changes (add, restore --staged, commit, switch) are prepared here, shown to the user, and run only with
 * a GitApproval-backed ApprovedCommand.
 */
export class GitRunner {
  readonly #d: RunnerDeps;

  constructor(deps: RunnerDeps) {
    this.#d = deps;
  }

  async read(args: readonly string[], opts: { maxBytes?: number; purpose?: string; signal?: AbortSignal } = {}): Promise<GitOutput> {
    assertReadArgs(args);
    try {
      const prepared = await this.#d.engine.prepareRead({
        spec: { kind: "direct", program: "git", args: [...args] },
        cwd: ".",
        purpose: opts.purpose ?? "Read repository information",
        expectedEffect: "Nothing is changed",
        timeoutSeconds: 30,
        source: "git",
      });
      const res = await this.#d.engine.executeReadOnly(prepared, {
        extraEnv: hardeningEnv(this.#d.windows, false),
        rawStdout: true,
        maxOutputBytes: opts.maxBytes ?? 200_000,
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (res.status === "spawn-error") throw new GitError(res.spawnError?.kind === "not-found" ? "not-installed" : "failed", res.spawnError?.kind === "not-found" ? "Git is not installed (or is not on your PATH)." : "Git could not be started.", res.spawnError?.kind === "not-found" ? "Install Git and try again." : undefined);
      if (res.status === "timed-out") throw new GitError("failed", "Git took too long and was stopped.", "A very large repository can be slow; try a smaller request.");
      if (res.status === "cancelled") throw new GitError("failed", "Cancelled.");
      return { ok: res.status === "completed", exitCode: res.exitCode, stdout: res.stdoutRaw ?? "", stderr: res.output, truncated: res.outputTruncated };
    } catch (err) {
      throw translate(err);
    }
  }

  /** Prepare (but do not run) a change. Throws when the command is not allowed. */
  async prepareWrite(shape: WriteShape, args: readonly string[], purpose: string, effect: string): Promise<PreparedCommand> {
    assertWriteArgs(shape, args);
    try {
      const prepared = await this.#d.engine.prepare({ spec: { kind: "direct", program: "git", args: [...args] }, cwd: ".", purpose, expectedEffect: effect, timeoutSeconds: 60, source: "git" });
      if (prepared.assessment.risk === "blocked") throw new GitError("blocked", `This Git command is blocked: ${prepared.assessment.reasons[0] ?? "it is not allowed"}.`);
      if (prepared.assessment.risk === "high" || prepared.assessment.needsConfirm) throw new GitError("blocked", `This Git command is rated high risk (${prepared.assessment.reasons[0] ?? "see the risk reasons"}), so zg will not run it.`);
      return prepared;
    } catch (err) {
      throw translate(err);
    }
  }

  async runWrite(prepared: PreparedCommand, signal?: AbortSignal): Promise<GitOutput> {
    try {
      const res = await this.#d.engine.execute(prepared, ApprovedCommand.grant(prepared.id, false), {
        extraEnv: hardeningEnv(this.#d.windows, true),
        ...(signal ? { signal } : {}),
      });
      if (res.status === "spawn-error") throw new GitError(res.spawnError?.kind === "not-found" ? "not-installed" : "failed", "Git could not be started.");
      if (res.status === "timed-out") throw new GitError("failed", "Git took too long and was stopped.");
      if (res.status === "cancelled") throw new GitError("failed", "Cancelled.");
      return { ok: res.status === "completed", exitCode: res.exitCode, stdout: res.output, stderr: res.output, truncated: res.outputTruncated };
    } catch (err) {
      throw translate(err);
    }
  }
}
