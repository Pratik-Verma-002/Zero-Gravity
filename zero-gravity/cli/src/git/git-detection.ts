import { GitError } from "./git-errors";
import type { GitRunner } from "./git-runner";
import type { Detection, RepoInfo } from "./git-types";
import { unquoteGitPath } from "./git-text";

export const MIN_GIT: readonly [number, number] = [2, 31];

export function parseGitVersion(text: string): { version: string; major: number; minor: number } | null {
  const m = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  if (!m) return null;
  return { version: `${m[1]}.${m[2]}${m[3] ? `.${m[3]}` : ""}`, major: Number(m[1]), minor: Number(m[2]) };
}

/** Header lines of `git status --porcelain=v2 --branch`. */
export function parseBranchHeader(stdout: string): { branch: string | null; detached: boolean; oid: string | null; unborn: boolean; upstream: string | null; ahead: number | null; behind: number | null } {
  let branch: string | null = null;
  let detached = false;
  let oid: string | null = null;
  let unborn = false;
  let upstream: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("# ")) continue;
    const [key = "", ...rest] = line.slice(2).split(" ");
    const value = rest.join(" ");
    if (key === "branch.oid") {
      unborn = value === "(initial)";
      oid = unborn ? null : value;
    } else if (key === "branch.head") {
      detached = value === "(detached)";
      branch = detached ? null : value;
    } else if (key === "branch.upstream") upstream = value;
    else if (key === "branch.ab") {
      const m = /^\+(\d+) -(\d+)$/.exec(value);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    }
  }
  return { branch, detached, oid, unborn, upstream, ahead, behind };
}

/**
 * Finds out whether the project folder is inside a Git repository and where its root is. It only reads:
 * it never creates, initialises or repairs anything, and it never assumes the project folder is the root.
 */
export async function detectRepository(runner: GitRunner, projectRoot: string): Promise<Detection> {
  let versionText: string;
  try {
    const v = await runner.read(["--version"], { purpose: "Check that Git is installed" });
    versionText = v.stdout;
  } catch (err) {
    if (err instanceof GitError && err.code === "not-installed") return { state: "git-missing", reason: err.message };
    if (err instanceof GitError && (err.code === "denied" || err.code === "blocked" || err.code === "no-workspace")) throw err;
    return { state: "git-missing", reason: err instanceof GitError ? err.message : "Git could not be started." };
  }
  const v = parseGitVersion(versionText);
  if (!v) return { state: "git-missing", reason: "The program called git did not answer like Git." };
  if (v.major < MIN_GIT[0] || (v.major === MIN_GIT[0] && v.minor < MIN_GIT[1])) {
    return { state: "git-too-old", version: v.version, reason: `Git ${v.version} is too old; zg needs Git ${MIN_GIT[0]}.${MIN_GIT[1]} or newer to apply its safety settings.` };
  }

  const probe = await runner.read(["rev-parse", "--is-bare-repository", "--is-inside-work-tree"], { purpose: "Check whether this folder is in a Git repository" });
  if (!probe.ok) {
    if (/not a git repository/i.test(probe.stderr)) return { state: "not-a-repo" };
    if (/dubious ownership|safe\.directory/i.test(probe.stderr)) return { state: "invalid", reason: "Git refuses to use this folder because it is owned by another user (safe.directory)." };
    return { state: "invalid", reason: "Git could not read this repository." };
  }
  const [bare = "", inside = ""] = probe.stdout.split("\n").map((l) => l.trim());
  if (bare === "true") return { state: "bare" };
  if (inside !== "true") return { state: "invalid", reason: "This folder is inside the .git directory, not in a working tree." };

  const where = await runner.read(["rev-parse", "--path-format=absolute", "--show-toplevel", "--show-prefix", "--git-dir", "--git-common-dir"], { purpose: "Find the repository root" });
  const lines = where.stdout.split("\n");
  const root = unquoteGitPath((lines[0] ?? "").trim());
  if (!where.ok || root === "") return { state: "invalid", reason: "Git did not report where the repository root is." };
  const prefix = (lines[1] ?? "").trim();
  const gitDir = (lines[2] ?? "").trim();
  const common = (lines[3] ?? "").trim();

  const head = await runner.read(["status", "--porcelain=v2", "--branch", "--untracked-files=no", "--", "."], { purpose: "Read the current branch", maxBytes: 100_000 });
  if (!head.ok) return { state: "invalid", reason: "Git could not read the repository status." };
  const h = parseBranchHeader(head.stdout);
  const repo: RepoInfo = {
    root,
    prefix,
    branch: h.branch,
    detached: h.detached,
    headOid: h.oid,
    unborn: h.unborn,
    worktree: gitDir !== "" && common !== "" && gitDir !== common,
    gitVersion: v.version,
  };
  void projectRoot;
  return { state: "ok", repo };
}
