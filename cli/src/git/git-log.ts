import type { GitSettings } from "../config/schema";
import { GitError, explainGitFailure } from "./git-errors";
import type { GitRunner } from "./git-runner";
import { clip, safeText } from "./git-text";
import type { CommitInfo } from "./git-types";
import { validateRelPath, validateRevision } from "./git-validation";

const RS = "\u001e";
const US = "\u001f";
const LOG_FORMAT = `--format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s`;

function shortDate(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]}` : safeText(iso).slice(0, 16);
}

/** Commit history. Only the author's NAME is requested from Git (never e-mail addresses). */
export function parseLog(stdout: string): CommitInfo[] {
  const out: CommitInfo[] = [];
  for (const rec of stdout.split(RS)) {
    if (rec.trim() === "") continue;
    const [first = "", ...rest] = rec.split("\n");
    const [hash = "", short = "", author = "", date = "", subject = ""] = first.split(US);
    if (!/^[0-9a-f]{40,64}$/.test(hash)) continue;
    const info: CommitInfo = { hash, shortHash: short, author: clip(safeText(author), 80), date: shortDate(date), subject: clip(safeText(subject), 200) };
    const stat = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(rest.join("\n"));
    if (stat) {
      info.filesChanged = Number(stat[1]);
      info.insertions = Number(stat[2] ?? 0);
      info.deletions = Number(stat[3] ?? 0);
    }
    out.push(info);
  }
  return out;
}

export async function readLog(runner: GitRunner, settings: GitSettings, opts: { limit?: number; path?: string; rev?: string } = {}): Promise<{ commits: CommitInfo[]; limit: number }> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? settings.logLimit)), 200);
  const args = ["log", `--max-count=${limit}`, "--no-color", "--no-ext-diff", "--shortstat", LOG_FORMAT];
  if (opts.rev) args.push(validateRevision(opts.rev));
  args.push("--");
  if (opts.path) args.push(validateRelPath(opts.path));
  const r = await runner.read(args, { purpose: "Read the commit history", maxBytes: 1_000_000 });
  if (!r.ok) {
    if (/does not have any commits yet|unknown revision/i.test(r.stderr)) return { commits: [], limit };
    const e = explainGitFailure(r.stderr, "Git could not read the history.");
    throw new GitError("failed", e.message, e.hint);
  }
  return { commits: parseLog(r.stdout), limit };
}

/** One commit with its message body and changed files. */
export async function readCommit(runner: GitRunner, rev: string): Promise<CommitInfo> {
  const r = await runner.read(["show", "--no-ext-diff", "--no-textconv", "--no-color", "--numstat", "--format=%x1e%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b", validateRevision(rev), "--"], { purpose: "Read one commit", maxBytes: 500_000 });
  if (!r.ok) {
    const e = explainGitFailure(r.stderr, "Git could not read that commit.");
    throw new GitError("failed", e.message, e.hint);
  }
  const rec = r.stdout.split(RS).find((x) => x.trim() !== "") ?? "";
  const lines = rec.split("\n");
  const [hash = "", short = "", author = "", date = "", subject = "", ...bodyFirst] = (lines[0] ?? "").split(US);
  if (!/^[0-9a-f]{40,64}$/.test(hash)) throw new GitError("not-found", "That commit was not found.");
  const bodyLines: string[] = [];
  const files: NonNullable<CommitInfo["files"]> = [];
  for (const l of [bodyFirst.join(US), ...lines.slice(1)]) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l);
    if (m) files.push({ path: safeText(m[3] as string), insertions: m[1] === "-" ? null : Number(m[1]), deletions: m[2] === "-" ? null : Number(m[2]) });
    else bodyLines.push(l);
  }
  const body = bodyLines.map((l) => safeText(l)).join("\n").trim();
  return {
    hash,
    shortHash: short,
    author: clip(safeText(author), 80),
    date: shortDate(date),
    subject: clip(safeText(subject), 200),
    ...(body ? { body: clip(body, 2_000) } : {}),
    filesChanged: files.length,
    insertions: files.reduce((n, f) => n + (f.insertions ?? 0), 0),
    deletions: files.reduce((n, f) => n + (f.deletions ?? 0), 0),
    files: files.slice(0, 200),
  };
}
