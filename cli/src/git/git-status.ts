import type { GitSettings } from "../config/schema";
import { detectRepository, parseBranchHeader } from "./git-detection";
import { GitError, explainGitFailure } from "./git-errors";
import type { GitRunner } from "./git-runner";
import { safeText, unquoteGitPath } from "./git-text";
import type { ChangeKind, GitStatus, RepoInfo, RepoOperation, StatusEntry } from "./git-types";

function stripPrefix(path: string, prefix: string): string {
  return prefix !== "" && path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function kindOf(x: string, y: string): ChangeKind {
  const c = x !== "." ? x : y;
  switch (c) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechange";
    default:
      return "modified";
  }
}

const CONFLICT_TEXT: Record<string, string> = {
  DD: "both deleted",
  AU: "added by us",
  UD: "deleted by them",
  UA: "added by them",
  DU: "deleted by us",
  AA: "both added",
  UU: "both modified",
};
export function describeConflictCode(code: string): string {
  return CONFLICT_TEXT[code] ?? "unmerged";
}

/** Parses `git status --porcelain=v2 --branch` output (not -z). Paths are made relative to the project folder. */
export function parseStatus(stdout: string, prefix: string): { entries: StatusEntry[]; header: ReturnType<typeof parseBranchHeader> } {
  const header = parseBranchHeader(stdout);
  const entries: StatusEntry[] = [];
  for (const line of stdout.split("\n")) {
    if (line === "" || line.startsWith("# ")) continue;
    const tag = line[0];
    if (tag === "?") {
      entries.push({ path: stripPrefix(unquoteGitPath(line.slice(2)), prefix), index: "?", worktree: "?", kind: "untracked", staged: false, unstaged: true });
    } else if (tag === "1") {
      const f = splitFields(line, 8);
      if (!f) continue;
      const xy = f[1] as string;
      const x = xy[0] as string;
      const y = xy[1] as string;
      entries.push({ path: stripPrefix(unquoteGitPath(f[8] as string), prefix), index: x, worktree: y, kind: kindOf(x, y), staged: x !== ".", unstaged: y !== "." });
    } else if (tag === "2") {
      const f = splitFields(line, 9);
      if (!f) continue;
      const xy = f[1] as string;
      const x = xy[0] as string;
      const y = xy[1] as string;
      const [p = "", orig = ""] = (f[9] as string).split("\t");
      entries.push({ path: stripPrefix(unquoteGitPath(p), prefix), origPath: stripPrefix(unquoteGitPath(orig), prefix), index: x, worktree: y, kind: kindOf(x, y), staged: x !== ".", unstaged: y !== "." });
    } else if (tag === "u") {
      const f = splitFields(line, 10);
      if (!f) continue;
      const xy = f[1] as string;
      entries.push({ path: stripPrefix(unquoteGitPath(f[10] as string), prefix), index: xy[0] as string, worktree: xy[1] as string, kind: "conflicted", staged: false, unstaged: true, conflict: xy });
    }
  }
  return { entries, header };
}

/** Split the first `n` space-separated fields; everything after is the last field (it may contain spaces). */
function splitFields(line: string, n: number): string[] | null {
  const out: string[] = [];
  let rest = line;
  for (let i = 0; i < n; i++) {
    const sp = rest.indexOf(" ");
    if (sp < 0) return null;
    out.push(rest.slice(0, sp));
    rest = rest.slice(sp + 1);
  }
  out.push(rest);
  return out;
}

export function summarise(entries: readonly StatusEntry[]): GitStatus["counts"] {
  const c = { modified: 0, added: 0, deleted: 0, renamed: 0, untracked: 0, staged: 0, conflicted: 0 };
  for (const e of entries) {
    if (e.kind === "untracked") c.untracked++;
    else if (e.kind === "conflicted") c.conflicted++;
    else {
      if (e.staged) c.staged++;
      if (e.unstaged) c.modified++;
      if (e.kind === "added" && !e.unstaged) c.added++;
      if (e.kind === "deleted") c.deleted++;
      if (e.kind === "renamed" || e.kind === "copied") c.renamed++;
    }
  }
  return c;
}

async function currentOperation(runner: GitRunner): Promise<RepoOperation> {
  const probes: [string, RepoOperation][] = [
    ["MERGE_HEAD", "merge"],
    ["REBASE_HEAD", "rebase"],
    ["CHERRY_PICK_HEAD", "cherry-pick"],
    ["REVERT_HEAD", "revert"],
  ];
  for (const [ref, op] of probes) {
    const r = await runner.read(["rev-parse", "-q", "--verify", ref], { purpose: `Check whether a ${op} is in progress`, maxBytes: 10_000 });
    if (r.ok) return op;
  }
  return null;
}

/** Real repository status for the project folder (never invented; a failure is reported as an error). */
export async function readStatus(runner: GitRunner, repo: RepoInfo, settings: GitSettings, opts: { all?: boolean } = {}): Promise<GitStatus> {
  const r = await runner.read(["status", "--porcelain=v2", "--branch", "--untracked-files=all", "--", "."], { purpose: "Read the repository status", maxBytes: 2_000_000 });
  if (!r.ok) {
    const e = explainGitFailure(r.stderr, "Git could not read the repository status.");
    throw new GitError("failed", e.message, e.hint);
  }
  const { entries, header } = parseStatus(r.stdout, repo.prefix);
  const current: RepoInfo = { ...repo, branch: header.branch, detached: header.detached, headOid: header.oid, unborn: header.unborn };
  const conflicted = entries.filter((e) => e.kind === "conflicted");
  const operation = await currentOperation(runner);
  const shown = opts.all ? entries : entries.slice(0, settings.statusMaxFiles);
  return {
    repo: current,
    upstream: header.upstream,
    ahead: header.ahead,
    behind: header.behind,
    entries: shown,
    staged: shown.filter((e) => e.staged && e.kind !== "conflicted"),
    unstaged: shown.filter((e) => e.unstaged && e.kind !== "untracked" && e.kind !== "conflicted"),
    untracked: shown.filter((e) => e.kind === "untracked"),
    conflicted: shown.filter((e) => e.kind === "conflicted"),
    operation,
    truncated: entries.length > shown.length || r.truncated,
    totalEntries: entries.length,
    counts: summarise(entries),
  };
}

export async function detectAndReadStatus(runner: GitRunner, projectRoot: string, settings: GitSettings): Promise<GitStatus | { notRepo: Awaited<ReturnType<typeof detectRepository>> }> {
  const d = await detectRepository(runner, projectRoot);
  if (d.state !== "ok") return { notRepo: d };
  return readStatus(runner, d.repo, settings);
}

/** Display text for one entry's path (untrusted, so cleaned). */
export function displayPath(e: StatusEntry): string {
  const p = safeText(e.path);
  return e.origPath ? `${safeText(e.origPath)} -> ${p}` : p;
}
