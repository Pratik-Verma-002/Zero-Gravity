import type { ApprovalMode, ExecutionSettings } from "../config/schema";
import type { PathValidator } from "../filesystem/path-validator";
import { redactSecrets } from "../utils/redact";
import { commandRequest } from "../security/guards";
import type { SecurityGuard } from "../security/types";
import { ApprovedCommand } from "./command-approval";
import { parseUserCommand, type ShellFlavor } from "./command-parser";
import type { CommandResult } from "./command-result";
import { CommandSession } from "./command-session";
import type { CommandRequest, CommandSource } from "./command-types";
import { prepareCommand, type PreparedCommand } from "./command-validator";
import { ExecutionError } from "./errors/execution-errors";
import { cmdScriptInvocation } from "./executable-resolver";
import { buildChildEnv, secretValuesToHide } from "./execution-env";
import { OutputCollector, RawStdoutCollector, type OutputLine } from "./output-stream";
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
  /** Fixed, validated variables for the Git module (see checkedExtraEnv). */
  extraEnv?: Readonly<Record<string, string>>;
  /** Raises or lowers the output cap for this run (the Git module sizes it for diffs). */
  maxOutputBytes?: number;
  /** Keep standard output exactly as written (for machine-readable Git output); see CommandResult.stdoutRaw. */
  rawStdout?: boolean;
}

const ALLOWED_EXTRA_ENV = /^(GIT_CONFIG_COUNT|GIT_CONFIG_(KEY|VALUE)_\d{1,2}|GIT_OPTIONAL_LOCKS|GIT_TERMINAL_PROMPT|GIT_LITERAL_PATHSPECS|LC_ALL)$/;

/** Only a short fixed list of harmless Git/locale variables may be added to a command's environment. */
function checkedExtraEnv(extra: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (!ALLOWED_EXTRA_ENV.test(k) || typeof v !== "string" || v.length > 500 || v.includes("\0")) throw new ExecutionError("invalid-command", `The environment variable ${k} cannot be set for a command.`);
    out[k] = v;
  }
  return out;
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
  #security: SecurityGuard | null = null;

  constructor(deps: CommandEngineDeps) {
    this.#d = deps;
    this.#processes = deps.processes ?? new ProcessManager({ maxConcurrent: () => deps.settings().maxConcurrent });
  }

  /** Attach the central security engine: every execute is then checked and audited right before the process starts. */
  setSecurity(guard: SecurityGuard | null): void {
    this.#security = guard;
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

  /** Prepare a read-only Git inspection: it works in every approval mode, because it cannot change anything. */
  async prepareRead(request: CommandRequest): Promise<PreparedCommand> {
    if (this.#d.platform.os === "other") throw new ExecutionError("unsupported-platform", "Command execution is not supported on this operating system.");
    if (this.#d.settings().permission === "deny") throw new ExecutionError("denied", "Running commands is turned off (execution.permission is deny).");
    return prepareCommand(this.#validatorDeps(), request);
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
    // Git writes are authorized by the Git module (level 6) with the exact Git command; everything else is checked here.
    const decision = this.#security && prepared.request.source !== "git" ? await this.#security.authorize(commandRequest(prepared), { approved: true }) : null;
    this.#executed.add(prepared.id);
    if (!decision) return this.#start(prepared, opts, true);
    try {
      const res = await this.#start(prepared, opts, true);
      await this.#security?.complete(decision, "completed", `exit ${String((res as { exitCode?: unknown }).exitCode ?? "?")}`);
      return res;
    } catch (err) {
      await this.#security?.complete(decision, "failed", err instanceof Error ? err.message.slice(0, 120) : "failed");
      throw err;
    }
  }

  /**
   * Read-only Git inspection: the single place a command runs without a per-command approval. It accepts
   * only commands that the Git module prepared (source "git"), that run the git program directly and that
   * the risk policy rates LOW (it only reads repository data). Anything else needs `execute` and an approval.
   */
  async executeReadOnly(prepared: PreparedCommand, opts: ExecuteOptions = {}): Promise<CommandResult> {
    if (this.#d.platform.os === "other") throw new ExecutionError("unsupported-platform", "Command execution is not supported on this operating system.");
    if (this.#d.settings().permission === "deny") throw new ExecutionError("denied", "Running commands is turned off (execution.permission is deny).");
    const spec = prepared.request.spec;
    const program = spec.kind === "direct" ? spec.program.replace(/\.(exe|cmd|bat)$/i, "").toLowerCase() : "";
    if (prepared.request.source !== "git" || program !== "git") throw new ExecutionError("not-approved", "Only read-only Git inspection can run without approval.");
    if (prepared.assessment.risk !== "low" || prepared.assessment.needsConfirm || prepared.assessment.usesShell) throw new ExecutionError("not-approved", "Only low-risk, read-only commands can run without approval.");
    const fresh = await prepareCommand(this.#validatorDeps(), prepared.request);
    if (fresh.fingerprint !== prepared.fingerprint || fresh.assessment.risk !== "low") throw new ExecutionError("stale", "The project or the program changed, so the command was not run.");
    return this.#start(prepared, opts, false);
  }

  #validatorDeps(): Parameters<typeof prepareCommand>[0] {
    return {
      validator: this.#d.validator,
      settings: this.#d.settings,
      flavor: this.flavor,
      windows: this.#d.platform.os === "windows",
      env: this.#d.env,
      customEnvVar: this.#d.customEnvVar ?? (() => null),
      warnings: [],
      parserBlocked: [],
    };
  }

  async #start(prepared: PreparedCommand, opts: ExecuteOptions, record: boolean): Promise<CommandResult> {
    const settings = this.#d.settings();
    const win = this.#d.platform.os === "windows";
    const customVar = this.#d.customEnvVar?.() ?? null;
    const childEnv: Record<string, string> = { ...buildChildEnv(this.#d.env, { windows: win, allowlist: settings.envAllowlist, denyNames: [customVar] }).env, ...checkedExtraEnv(opts.extraEnv) };
    const plan = this.#plan(prepared, childEnv, win);
    const hidden = secretValuesToHide(this.#d.env, [customVar]);
    const maxBytes = opts.maxOutputBytes ?? settings.maxOutputBytes;
    const raw = opts.rawStdout === true ? new RawStdoutCollector({ maxBytes, hidden }) : null;
    const collector = raw ?? new OutputCollector({ maxBytes, hidden, ...(opts.onOutput ? { onLine: opts.onOutput } : {}) });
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
    const snap = raw ? { text: raw.snapshot().stderr, truncated: raw.snapshot().truncated, omittedBytes: 0 } : (collector as OutputCollector).snapshot();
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
      source: prepared.request.source,
      ...(raw ? { stdoutRaw: raw.snapshot().stdout } : {}),
    };
    if (record) this.session.record(result);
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
