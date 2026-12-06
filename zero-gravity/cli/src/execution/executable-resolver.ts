import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { isInside } from "../filesystem/path-validator";
import { ExecutionError } from "./errors/execution-errors";

export interface ResolvedExecutable {
  /** Absolute path that will be started (never a bare name, so the system never searches the working folder). */
  file: string;
  /** Windows .cmd/.bat files cannot be started directly and go through cmd.exe with strict argument checks. */
  cmdScript: boolean;
}

export interface ResolveInput {
  program: string;
  cwdAbs: string;
  root: string;
  env: Readonly<Record<string, string | undefined>>;
  windows: boolean;
}

const DEFAULT_PATHEXT = [".COM", ".EXE", ".BAT", ".CMD"];

async function isFile(p: string, windows: boolean): Promise<boolean> {
  try {
    const st = await fsp.stat(p);
    if (!st.isFile()) return false;
    if (!windows) await fsp.access(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function candidates(dir: string, name: string, windows: boolean, pathext: string[]): string[] {
  if (!windows) return [path.join(dir, name)];
  const hasExt = pathext.some((e) => name.toUpperCase().endsWith(e));
  return hasExt ? [path.join(dir, name)] : pathext.map((e) => path.join(dir, name + e.toLowerCase()));
}

/**
 * Finds the program to start. Bare names are searched ONLY in absolute PATH entries that are outside
 * the project (so a planted `git` or `npm` inside the repository can never be picked up). Programs given
 * as a path must be inside the project. Nothing is guessed: a program that is not found is an error.
 */
export async function resolveExecutable(input: ResolveInput): Promise<ResolvedExecutable> {
  const { program, windows } = input;
  const pathext = (input.env["PATHEXT"] ?? input.env["Pathext"] ?? DEFAULT_PATHEXT.join(";")).split(";").filter(Boolean).map((e) => e.toUpperCase());
  const cmdLike = (f: string): boolean => windows && /\.(cmd|bat)$/i.test(f);

  if (/[\\/]/.test(program)) {
    if (path.isAbsolute(program) || /^[A-Za-z]:/.test(program)) throw new ExecutionError("invalid-command", "Programs must be named (for example \"node\") or be inside the project (for example ./script.sh), not given as absolute paths.");
    const abs = path.resolve(input.cwdAbs, program);
    for (const c of candidates(path.dirname(abs), path.basename(abs), windows, pathext)) {
      if (!(await isFile(c, windows))) continue;
      const real = await fsp.realpath(c);
      if (!isInside(input.root, real)) throw new ExecutionError("outside-workspace", `${program} resolves outside the project folder.`);
      return { file: real, cmdScript: cmdLike(real) };
    }
    throw new ExecutionError("not-found", `${program} was not found or is not executable.`, windows ? undefined : "Check the file exists and has execute permission (chmod +x).");
  }

  const entries = (input.env[windows ? "PATH" : "PATH"] ?? input.env["Path"] ?? "").split(path.delimiter).filter((e) => e !== "");
  for (const dir of entries) {
    if (!path.isAbsolute(dir)) continue;
    let realDir: string;
    try {
      realDir = await fsp.realpath(dir);
    } catch {
      continue;
    }
    if (isInside(input.root, realDir)) continue;
    for (const c of candidates(realDir, program, windows, pathext)) {
      if (await isFile(c, windows)) return { file: c, cmdScript: cmdLike(c) };
    }
  }
  const builtin = windows && ["dir", "type", "echo", "copy", "del", "move", "ren", "md", "mkdir", "rd", "cd", "set", "cls", "ver", "vol"].includes(program.toLowerCase());
  throw new ExecutionError("not-found", `"${program}" was not found on PATH.`, builtin ? `${program} is a cmd.exe built-in, not a program. Use a program instead, or enable shell mode (execution.shell).` : "Check that it is installed and that PATH includes it. zg does not install programs.");
}

/** Characters that cmd.exe would interpret even inside quotes in a .cmd/.bat invocation. */
const CMD_UNSAFE = /["%^&|<>!\r\n\0]/;

/** The cmd.exe arguments that start a .cmd/.bat file, or an error if an argument cannot be passed safely. */
export function cmdScriptInvocation(file: string, args: readonly string[]): string[] {
  for (const a of [file, ...args]) {
    if (CMD_UNSAFE.test(a)) throw new ExecutionError("unsafe-argument", "An argument contains characters that cmd.exe would interpret (such as & | < > ^ % ! or a quote), so it cannot be passed to a .cmd or .bat program safely.", "Use a different argument, or run the program as an .exe.");
    if (/\\$/.test(a)) throw new ExecutionError("unsafe-argument", "An argument ends with a backslash, which cannot be quoted safely for cmd.exe.");
  }
  const quote = (s: string): string => (/[\s()]/.test(s) || s === "" ? `"${s}"` : s);
  return ["/d", "/s", "/c", `"${[quote(file), ...args.map(quote)].join(" ")}"`];
}

/** The shell used for shell mode, found without assuming bash exists. */
export async function resolveShell(input: { env: Readonly<Record<string, string | undefined>>; windows: boolean; root: string }): Promise<{ file: string; leading: string[]; verbatim: boolean }> {
  if (input.windows) {
    const sysRoot = input.env["SystemRoot"] ?? input.env["SYSTEMROOT"];
    const comspec = input.env["ComSpec"] ?? input.env["COMSPEC"];
    const cands = [comspec, sysRoot ? path.join(sysRoot, "System32", "cmd.exe") : undefined].filter((x): x is string => typeof x === "string" && path.isAbsolute(x) && /cmd\.exe$/i.test(x));
    for (const c of cands) if (await isFile(c, true)) return { file: c, leading: ["/d", "/s", "/c"], verbatim: true };
    throw new ExecutionError("unsupported-platform", "cmd.exe could not be found, so shell mode is unavailable.");
  }
  const found = await resolveExecutable({ program: "sh", cwdAbs: input.root, root: input.root, env: input.env, windows: false });
  return { file: found.file, leading: ["-c"], verbatim: false };
}
