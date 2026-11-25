import { createHash, randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import type { ExecutionSettings } from "../config/schema";
import { FsError } from "../filesystem/filesystem-errors";
import type { PathValidator } from "../filesystem/path-validator";
import { assessCommand, type Assessment } from "./command-policy";
import type { ShellFlavor } from "./command-parser";
import { displayCommand, type CommandRequest } from "./command-types";
import { ExecutionError } from "./errors/execution-errors";
import { resolveExecutable, resolveShell, type ResolvedExecutable } from "./executable-resolver";
import { buildChildEnv } from "./execution-env";

export interface PreparedCommand {
  /** One-time operation id ("cmd-..."). Approval and execution are tied to it. */
  id: string;
  request: CommandRequest;
  display: string;
  cwdRel: string;
  cwdAbs: string;
  assessment: Assessment;
  /** Null when the command is blocked (it is shown but can never be run). */
  executable: ResolvedExecutable | null;
  shell: { file: string; leading: string[]; verbatim: boolean } | null;
  timeoutSeconds: number;
  /** Hash of what was reviewed (command, folder, resolved program). Checked again right before running. */
  fingerprint: string;
  createdAt: number;
}

export interface ValidatorDeps {
  validator: PathValidator;
  settings: () => ExecutionSettings;
  flavor: ShellFlavor;
  windows: boolean;
  env: Readonly<Record<string, string | undefined>>;
  customEnvVar: () => string | null;
  warnings?: readonly string[];
  parserBlocked?: readonly string[];
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function structural(req: CommandRequest): void {
  if (req.spec.kind === "direct") {
    const { program, args } = req.spec;
    if (program.trim() === "" || /[\s|&;<>$`()'"*?{}]/.test(program)) throw new ExecutionError("invalid-command", "The program name must be a single word such as \"npm\". Put the arguments in the argument list.");
    if (CONTROL.test(program) || args.some((a) => CONTROL.test(a))) throw new ExecutionError("invalid-command", "The command contains control characters.");
    if (args.length > 100 || args.some((a) => a.length > 2_000)) throw new ExecutionError("invalid-command", "The command has too many or too long arguments.");
  } else if (CONTROL.test(req.spec.line.replace(/\n/g, "")) || req.spec.line.length > 2_000) {
    throw new ExecutionError("invalid-command", "The command line contains control characters or is too long.");
  }
}

/**
 * Turns a command request into a PreparedCommand without running anything: validates the shape, the
 * working folder (inside the workspace, real path), the risk and the program that would be started.
 * Everything the user is shown comes from this object, and execution is tied to its fingerprint.
 */
export async function prepareCommand(deps: ValidatorDeps, request: CommandRequest): Promise<PreparedCommand> {
  const settings = deps.settings();
  if (settings.permission === "deny") throw new ExecutionError("denied", "Running commands is turned off (execution.permission is deny).");
  structural(request);
  if (request.spec.kind === "shell" && settings.shell === "deny") {
    throw new ExecutionError("shell-denied", "This command needs a shell (pipes, chains or redirects), and shell mode is off.", "Use a single program with arguments, or turn it on with: zg config set execution.shell ask");
  }

  const cwdInput = request.cwd.trim() === "" ? settings.defaultCwd : request.cwd;
  let cwdRel: string;
  let cwdAbs: string;
  try {
    const r = await deps.validator.resolveExisting(cwdInput, { allowRoot: true });
    cwdRel = r.rel === "" ? "." : r.rel;
    cwdAbs = r.abs;
    if (!(await fsp.stat(cwdAbs)).isDirectory()) throw new ExecutionError("invalid-command", `${cwdRel} is not a folder.`);
  } catch (err) {
    if (err instanceof ExecutionError) throw err;
    if (err instanceof FsError) throw new ExecutionError(err.code === "outside-workspace" || err.code === "symlink" ? "outside-workspace" : "invalid-command", `Working folder: ${err.message}`, err.hint);
    throw new ExecutionError("invalid-command", "The working folder could not be checked.");
  }

  const assessment = await assessCommand({
    spec: request.spec,
    cwdAbs,
    root: deps.validator.root,
    flavor: deps.flavor,
    settings,
    ...(deps.warnings ? { warnings: deps.warnings } : {}),
    ...(deps.parserBlocked ? { parserBlocked: deps.parserBlocked } : {}),
  });

  let executable: ResolvedExecutable | null = null;
  let shell: PreparedCommand["shell"] = null;
  if (assessment.risk !== "blocked") {
    const childEnv = buildChildEnv(deps.env, { windows: deps.windows, allowlist: settings.envAllowlist, denyNames: [deps.customEnvVar()] }).env;
    if (request.spec.kind === "direct") executable = await resolveExecutable({ program: request.spec.program, cwdAbs, root: deps.validator.root, env: childEnv, windows: deps.windows });
    else shell = await resolveShell({ env: deps.env, windows: deps.windows, root: deps.validator.root });
  }

  const timeoutSeconds = Math.min(request.timeoutSeconds ?? settings.timeoutSeconds, settings.timeoutSeconds);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ spec: request.spec, cwd: cwdAbs, exe: executable?.file ?? shell?.file ?? null }))
    .digest("hex");
  return {
    id: `cmd-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
    request,
    display: displayCommand(request.spec),
    cwdRel,
    cwdAbs,
    assessment,
    executable,
    shell,
    timeoutSeconds,
    fingerprint,
    createdAt: Date.now(),
  };
}
