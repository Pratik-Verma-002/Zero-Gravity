import type { ApprovalMode, ExecutionSettings } from "../config/schema";
import type { PathValidator } from "../filesystem/path-validator";
import { redactSecrets } from "../utils/redact";
import { ApprovedCommand } from "./command-approval";
import { parseUserCommand, type ShellFlavor } from "./command-parser";
import type { CommandResult } from "./command-result";
import { CommandSession } from "./command-session";
import type { CommandRequest, CommandSource } from "./command-types";
import { prepareCommand, type PreparedCommand } from "./command-validator";
import { ExecutionError } from "./errors/execution-errors";
import { cmdScriptInvocation } from "./executable-resolver";
import { buildChildEnv, secretValuesToHide } from "./execution-env";
import { OutputCollector, type OutputLine } from "./output-stream";
import { ProcessManager, type ActiveProcess, type SpawnPlan } from "./process-manager";

export interface PlatformFacts {
  os: "linux" | "macos" | "windows" | "android" | "other";
  isTermux: boolean;
}

export interface CommandEngineDeps {
  validator: PathValidator;
  settings: () => ExecutionSettings;
  approvalMode: () => ApprovalMode;
  platform: PlatformFacts;
  env: Readonly<Record<string, string | undefined>>;
  /** Name of the custom endpoint's key variable (its value is hidden from output and never passed on). */
  customEnvVar?: () => string | null;
  /** Tests inject a manager with a fake spawn. */
  processes?: ProcessManager;
  now?: () => Date;
}

export interface ExecuteOptions {
  signal?: AbortSignal;
  onStart?: (p: PreparedCommand) => void;
  onOutput?: (line: OutputLine) => void;
  onHeartbeat?: (elapsedMs: number) => void;
  heartbeatMs?: number;
}

/**
 * The only way a command runs. Preparing (validation, risk, preview data) and executing are separate
 * steps: `execute` needs an ApprovedCommand for the exact prepared command and re-checks everything
 * (permissions, working folder, program, fingerprint) immediately before starting the process.
 */
export class CommandEngine {
  readonly session = new CommandSession();
  readonly #d: CommandEngineDeps;
  readonly #processes: ProcessManager;
  readonly #executed = new Set<string>();

  constructor(deps: CommandEngineDeps) {
    this.#d = deps;
    this.#processes = deps.processes ?? new ProcessManager({ maxConcurrent: () => deps.settings().maxConcurrent });
  }

  get flavor(): ShellFlavor {
    return this.#d.platform.os === "windows" ? "windows" : "posix";
  }

  /** Why commands cannot run at all right now, or null. */
  unavailable(): string | null {
    if (this.#d.platform.os === "other") return "Command execution is not supported on this operating system (zg supports Linux, macOS, Windows and Android/Termux).";
    if (this.#d.settings().permission === "deny") return "Running commands is turned off (execution.permission is deny).";
    if (this.#d.approvalMode() === "read-only") return "Your approval mode is read-only, which does not allow running commands.";
    return null;
  }

  /** Parse text the user typed and prepare it. */
  async prepareTyped(line: string, cwd = ""): Promise<PreparedCommand> {
    const parsed = parseUserCommand(line, this.flavor);
    if (!parsed.ok) throw new ExecutionError("invalid-command", parsed.error);
    return this.prepare({ spec: parsed.spec, cwd, purpose: "Typed by you", expectedEffect: "As written", source: "typed" }, parsed.warnings, parsed.blocked);
  }

  async prepare(request: CommandRequest, warnings: readonly string[] = [], parserBlocked: readonly string[] = []): Promise<PreparedCommand> {
    const why = this.unavailable();
    if (why) throw new ExecutionError("denied", why);
    return prepareCommand(
      {
        validator: this.#d.validator,
        settings: this.#d.settings,
        flavor: this.flavor,
        windows: this.#d.platform.os === "windows",
        env: this.#d.env,
        customEnvVar: this.#d.customEnvVar ?? (() => null),
        warnings,
        parserBlocked,
      },
      request,
    );
  }

  active(): ActiveProcess[] {
    return this.#processes.active();
  }

  /** Stop what is running (graceful first). Returns whether anything was running. */
  cancelActive(): boolean {
    return this.#processes.cancel();
  }

  async execute(prepared: PreparedCommand, approval: ApprovedCommand, opts: ExecuteOptions = {}): Promise<CommandResult> {
    const settings = this.#d.settings();
    const why = this.unavailable();
    if (why) throw new ExecutionError("denied", why);
    if (approval.proposalId !== prepared.id) throw new ExecutionError("not-approved", "That approval belongs to a different command.");
    if (prepared.assessment.risk === "blocked") throw new ExecutionError("blocked", `This command is blocked and cannot be run: ${prepared.assessment.reasons[0] ?? "it is not allowed"}.`);
    if (prepared.assessment.needsConfirm && !approval.confirmed) throw new ExecutionError("not-approved", "This command needs the stronger confirmation (it is high risk or uses a shell).", "Review it, then approve with: confirm");
    if (this.#executed.has(prepared.id)) throw new ExecutionError("duplicate", "This command was already run. It will not be run a second time.");

    // Re-check right before starting: the folder, the program and the whole reviewed command must be unchanged.
    const fresh = await this.prepare(prepared.request);
    if (fresh.fingerprint !== prepared.fingerprint || fresh.assessment.risk === "blocked" || fresh.assessment.risk !== prepared.assessment.risk) {
      throw new ExecutionError("stale", "The project or the program changed since you reviewed this command, so it was not run.", "Ask for the command again to review it afresh.");
    }
    this.#executed.add(prepared.id);

    const win = this.#d.platform.os === "windows";
    const customVar = this.#d.customEnvVar?.() ?? null;
    const childEnv = buildChildEnv(this.#d.env, { windows: win, allowlist: settings.envAllowlist, denyNames: [customVar] }).env;
    const plan = this.#plan(prepared, childEnv, win);
    const collector = new OutputCollector({ maxBytes: settings.maxOutputBytes, hidden: secretValuesToHide(this.#d.env, [customVar]), ...(opts.onOutput ? { onLine: opts.onOutput } : {}) });
    const startedAt = (this.#d.now ?? (() => new Date()))();
    opts.onStart?.(prepared);
    const run = await this.#processes
      .run(prepared.id, plan, {
      timeoutMs: prepared.timeoutSeconds * 1_000,
      graceMs: settings.killGraceSeconds * 1_000,
      collector,
      windows: win,
      parentEnv: this.#d.env,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.onHeartbeat ? { onHeartbeat: opts.onHeartbeat } : {}),
      ...(opts.heartbeatMs ? { heartbeatMs: opts.heartbeatMs } : {}),
      })
      .catch((err: unknown) => {
        if (err instanceof ExecutionError && err.code === "too-many-processes") this.#executed.delete(prepared.id);
        throw err;
      });
    const snap = collector.snapshot();
    const result: CommandResult = {
      id: prepared.id,
      command: redactSecrets(prepared.display),
      cwd: prepared.cwdRel,
      risk: prepared.assessment.risk,
      status: run.status,
      exitCode: run.exitCode,
      signal: run.signal,
      durationMs: run.durationMs,
      ...(run.termination ? { termination: run.termination } : {}),
      ...(run.spawnError ? { spawnError: run.spawnError } : {}),
      output: snap.text,
      outputTruncated: snap.truncated,
      omittedBytes: snap.omittedBytes,
      startedAt: startedAt.toISOString(),
      source: prepared.request.source as CommandSource,
    };
    this.session.record(result);
    return result;
  }

  #plan(p: PreparedCommand, env: Record<string, string>, win: boolean): SpawnPlan {
    if (p.request.spec.kind === "shell") {
      if (!p.shell) throw new ExecutionError("unsupported-platform", "No shell is available for shell mode.");
      const line = p.request.spec.line;
      return { file: p.shell.file, args: [...p.shell.leading, win ? `"${line}"` : line], cwd: p.cwdAbs, env, ...(p.shell.verbatim ? { windowsVerbatimArguments: true } : {}) };
    }
    if (!p.executable) throw new ExecutionError("not-found", "The program was not resolved.");
    if (p.executable.cmdScript) {
      const cmd = this.#d.env["ComSpec"] ?? this.#d.env["COMSPEC"];
      if (!cmd) throw new ExecutionError("unsupported-platform", "cmd.exe could not be found (ComSpec is not set), which is needed for .cmd programs.");
      return { file: cmd, args: cmdScriptInvocation(p.executable.file, p.request.spec.args), cwd: p.cwdAbs, env, windowsVerbatimArguments: true };
    }
    return { file: p.executable.file, args: p.request.spec.args, cwd: p.cwdAbs, env };
  }
}
