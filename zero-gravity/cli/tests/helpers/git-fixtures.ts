import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultConfig, type Config, type GitSettings } from "../../src/config/schema";
import { GitRunner } from "../../src/git/git-runner";
import { GitError } from "../../src/git/git-errors";
import { execRig, HOST_WINDOWS, hostBaseEnv, type EngineOptions, type Rig } from "./exec-fixtures";
import type { Tmp } from "./fs-fixtures";

/** Runs real Git in a throwaway repository (tests never touch the real project's repository). */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", HOME: path.join(cwd, ".no-home"), ...(hostBaseEnv() as Record<string, string>), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  });
}

export function write(t: Tmp | string, rel: string, content: string | Buffer): void {
  const root = typeof t === "string" ? t : t.root;
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

/** Initialise a repository at `dir` with an identity and (optionally) one commit containing `files`. */
export function initRepo(dir: string, files: Record<string, string> = { "README.md": "# demo\n" }, commit = true): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  if (commit) {
    git(dir, "add", "--", ...Object.keys(files));
    git(dir, "commit", "-q", "-m", "initial commit");
  }
}

export interface GitRig {
  rig: Rig;
  runner: GitRunner;
  settings: GitSettings;
  config: Config;
}

export async function gitRig(t: Tmp, o: EngineOptions & { git?: Partial<GitSettings> } = {}): Promise<GitRig> {
  const rig = await execRig(t, o);
  const config = defaultConfig();
  const settings: GitSettings = { ...config.git, ...o.git };
  const runner = new GitRunner({ engine: rig.engine, settings: () => settings, windows: HOST_WINDOWS });
  return { rig, runner, settings, config };
}

export async function gitCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "no-error";
  } catch (e) {
    return e instanceof GitError ? e.code : `other:${(e as Error).message}`;
  }
}

import { GitApproval } from "../../src/git/git-approval";
import { GitManager, type GitManagerDeps } from "../../src/git/git-manager";
import type { GitOperation } from "../../src/git/git-operation";

export interface MgrRig extends GitRig {
  mgr: GitManager;
}

export async function mgrRig(t: Tmp, o: EngineOptions & { git?: Partial<GitSettings>; deps?: Partial<GitManagerDeps> } = {}): Promise<MgrRig> {
  const g = await gitRig(t, o);
  const mgr = new GitManager({ runner: g.runner, settings: () => g.settings, approvalMode: () => g.rig.mode.value, projectRoot: t.root, ...o.deps });
  return { ...g, mgr };
}

export function approveOp(op: GitOperation): GitApproval {
  return GitApproval.grant(op.id);
}
