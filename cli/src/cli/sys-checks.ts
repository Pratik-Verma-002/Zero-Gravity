import { execFile } from "node:child_process";
import os from "node:os";
import type { Check } from "../core/diagnostics";
import { VERSION } from "../core/version";
import type { CliContext } from "./context";

export interface ProbeResult {
  ok: boolean;
  /** First line of stdout when ok; a short reason otherwise. */
  text: string;
}

/**
 * Runs a fixed, argument-only probe (`git --version`, `npm --version`) with a short timeout. Nothing user-controlled is ever
 * placed in the command. On Windows npm is a .cmd file, so it goes through cmd.exe with a constant command line.
 */
export function probe(file: string, args: readonly string[], o: { windows: boolean; env: Readonly<Record<string, string | undefined>>; timeoutMs?: number }): Promise<ProbeResult> {
  const useCmd = o.windows && (file === "npm" || file === "npx");
  const [bin, argv] = useCmd ? ["cmd.exe", ["/d", "/s", "/c", `${file} ${args.join(" ")}`]] : [file, [...args]];
  return new Promise((resolve) => {
    try {
      execFile(bin, argv, { timeout: o.timeoutMs ?? 4000, windowsHide: true, env: { ...o.env } as NodeJS.ProcessEnv, maxBuffer: 64 * 1024 }, (err, stdout) => {
        if (err) resolve({ ok: false, text: (err as NodeJS.ErrnoException).code === "ENOENT" ? "not found" : "did not run" });
        else resolve({ ok: true, text: stdout.toString().split(/\r?\n/)[0]?.trim() ?? "" });
      });
    } catch {
      resolve({ ok: false, text: "did not run" });
    }
  });
}

/** Tool and environment checks that `zg doctor` and `zg diagnostics` share. Local only; nothing here touches the network. */
export async function systemChecks(ctx: CliContext): Promise<Check[]> {
  const win = ctx.platform.os === "windows";
  const [git, npm] = await Promise.all([probe("git", ["--version"], { windows: win, env: ctx.env }), probe("npm", ["--version"], { windows: win, env: ctx.env })]);
  const checks: Check[] = [
    { id: "zg-version", label: "ZERO GRAVITY", status: "info", detail: `version ${VERSION} (pre-release, not published to npm)` },
    git.ok
      ? { id: "git", label: "Git", status: "pass", detail: git.text }
      : { id: "git", label: "Git", status: "warn", detail: `${git.text}; Git features are unavailable`, hint: ctx.platform.isTermux ? "install it with: pkg install git" : "install Git from https://git-scm.com/downloads" },
    npm.ok ? { id: "npm", label: "npm", status: "pass", detail: `${npm.text}` } : { id: "npm", label: "npm", status: "info", detail: `${npm.text} (only needed to install or update zg)` },
  ];
  const problems: string[] = [];
  const home = ctx.env["HOME"] ?? ctx.env["USERPROFILE"];
  if (!home) problems.push("no HOME / USERPROFILE is set (the default config folder cannot be found; set ZG_CONFIG_DIR)");
  const cfg = ctx.env["ZG_CONFIG_DIR"];
  if (cfg && !/^([a-z]:[\\/]|[\\/])/i.test(cfg)) problems.push("ZG_CONFIG_DIR is not an absolute path");
  if (ctx.env["TERM"] === "dumb") problems.push("TERM=dumb: colours and the interactive layout are reduced");
  if (!ctx.platform.terminal.isTTY) problems.push("not an interactive terminal: the chat needs one (piping works for other commands)");
  if (ctx.platform.isTermux && !ctx.env["PREFIX"]) problems.push("Termux detected but PREFIX is not set (unusual environment)");
  if (os.freemem() < 100 * 1024 * 1024) problems.push("less than 100 MB of free memory");
  checks.push(problems.length ? { id: "environment", label: "Environment", status: "warn", detail: problems.join("; "), hint: "fix the items listed, then re-run `zg doctor`" } : { id: "environment", label: "Environment", status: "pass", detail: "no common problems detected" });
  return checks;
}
