import type { ConflictReport } from "../git/git-conflicts";
import type { RestorePreview } from "../git/git-restore";
import type { GitReview } from "../git/git-review";
import type { BranchInfo, CommitInfo, DiffFile, GitDiff, GitStatus, RemoteInfo, StatusEntry } from "../git/git-types";
import { sanitizeForDisplay, truncate } from "../utils/text";
import type { Style } from "./style";

export interface GitRenderEnv {
  style: Style;
  width: number;
}

/** What the Git commands hand to the renderer. Pure data taken from real Git output. */
export type GitView =
  | { type: "status"; status: GitStatus }
  | { type: "diff"; diff: GitDiff }
  | { type: "log"; commits: readonly CommitInfo[]; limit: number }
  | { type: "commit"; commit: CommitInfo }
  | { type: "branches"; branches: readonly BranchInfo[] }
  | { type: "remotes"; remotes: readonly RemoteInfo[] }
  | { type: "conflicts"; status: GitStatus; report: ConflictReport }
  | { type: "review"; review: GitReview }
  | { type: "restore"; preview: RestorePreview }
  | { type: "text"; title: string; lines: readonly string[]; footer?: string };

const INDENT = "  ";
const BODY = "    ";

const cut = (text: string, width: number): string => {
  const clean = sanitizeForDisplay(text).replace(/\n/g, " ");
  return clean.length > width ? truncate(clean, width) : clean;
};

function banner(env: GitRenderEnv, title: string, suffix?: string): string {
  const dash = env.style.unicode ? "—" : "-";
  return `${INDENT}${env.style.brand(`ZERO GRAVITY ${dash} ${title}`)}${suffix ? `  ${env.style.dim(suffix)}` : ""}`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function letter(e: StatusEntry, staged: boolean): string {
  if (e.kind === "untracked") return "?";
  if (e.kind === "conflicted") return "U";
  const l = staged ? e.index : e.worktree;
  return l === "." ? " " : l;
}

function entryLine(env: GitRenderEnv, e: StatusEntry, staged: boolean): string {
  const w = env.width - BODY.length - 6;
  const name = cut(e.origPath ? `${e.origPath} -> ${e.path}` : e.path, w);
  const l = letter(e, staged);
  const paint = e.kind === "conflicted" ? env.style.fail : e.kind === "untracked" ? env.style.cyan : staged ? env.style.ok : env.style.gold;
  return `${BODY}${paint(l)} ${e.kind === "conflicted" ? env.style.fail(name) : name}${e.kind === "conflicted" ? env.style.dim(`  (${e.conflict ?? "UU"})`) : ""}`;
}

function section(env: GitRenderEnv, title: string, entries: readonly StatusEntry[], staged: boolean): string[] {
  if (entries.length === 0) return [];
  return [`${INDENT}${env.style.bold(`${title}:`)}`, ...entries.map((e) => entryLine(env, e, staged)), ""];
}

export function renderStatus(env: GitRenderEnv, s: GitStatus): string {
  const { style } = env;
  const lines = [banner(env, "GIT STATUS"), ""];
  const branch = s.repo.branch ? style.cyan(s.repo.branch) : style.gold("(detached HEAD)");
  const track = s.upstream ? style.dim(`  tracking ${s.upstream}${s.ahead !== null ? `, ahead ${s.ahead}, behind ${s.behind}` : ""}`) : "";
  lines.push(`${INDENT}${style.bold("Branch:")} ${branch}${s.repo.unborn ? style.dim("  (no commits yet)") : ""}${track}`);
  lines.push(`${INDENT}${style.bold("Repository:")} ${cut(s.repo.root, env.width - 18)}${s.repo.prefix ? style.dim(`  (project folder: ${s.repo.prefix})`) : ""}${s.repo.worktree ? style.dim("  [linked worktree]") : ""}`);
  if (s.operation) lines.push(`${INDENT}${style.gold(`A ${s.operation} is in progress.`)}`);
  lines.push("");
  if (s.entries.length === 0) lines.push(`${INDENT}${style.ok("Working tree clean.")} ${style.dim("No changes in the project folder.")}`, "");
  lines.push(...section(env, "Conflicted", s.conflicted, false));
  lines.push(...section(env, "Staged", s.staged, true));
  lines.push(...section(env, "Modified", s.unstaged, false));
  lines.push(...section(env, "Untracked", s.untracked, false));
  const c = s.counts;
  lines.push(`${INDENT}${style.bold("Summary:")}`);
  const parts = [c.conflicted ? `${c.conflicted} conflicted` : "", c.modified ? `${c.modified} modified` : "", c.untracked ? `${c.untracked} untracked` : "", c.staged ? `${c.staged} staged` : "", c.deleted ? `${c.deleted} deleted` : "", c.renamed ? `${c.renamed} renamed` : ""].filter(Boolean);
  lines.push(...(parts.length ? parts : ["nothing to report"]).map((p) => `${BODY}${p}`));
  if (s.truncated) lines.push("", `${INDENT}${style.gold(`Showing the first ${s.entries.length} of ${s.totalEntries} changed files.`)} ${style.dim("The counts above include all of them (git.statusMaxFiles).")}`);
  if (s.repo.prefix) lines.push("", `${INDENT}${style.dim("Only changes inside the project folder are listed.")}`);
  return lines.join("\n");
}

function fileHeader(env: GitRenderEnv, f: DiffFile): string {
  const { style } = env;
  const name = f.oldPath ? `${f.oldPath} -> ${f.path}` : f.path;
  return `${INDENT}${style.gold(`File: ${cut(name, env.width - 20)}`)} ${style.dim(`[${f.status}${f.binary ? ", binary" : ""}] +${f.insertions} -${f.deletions}`)}`;
}

export function renderDiffBody(env: GitRenderEnv, diff: GitDiff): string[] {
  const { style } = env;
  const w = env.width - BODY.length - 3;
  const out: string[] = [];
  if (diff.files.length === 0) out.push(`${INDENT}${style.dim("No differences.")}`, "");
  for (const f of diff.files) {
    out.push(fileHeader(env, f));
    if (f.hidden) out.push(`${BODY}${style.dim(`(${f.hidden})`)}`);
    for (const l of f.lines) {
      const t = cut(l.text, w);
      if (l.type === "add") out.push(`${BODY}${style.ok(`+ ${t}`)}`);
      else if (l.type === "del") out.push(`${BODY}${style.fail(`- ${t}`)}`);
      else if (l.type === "context") out.push(`${BODY}${style.dim(`  ${t}`)}`);
      else out.push(`${BODY}${style.cyan(t)}`);
    }
    if (f.truncated) out.push(`${BODY}${style.gold("... more lines in this file are not shown (git.diffMaxLines)")}`);
    out.push("");
  }
  return out;
}

export function renderDiffSummary(env: GitRenderEnv, d: GitDiff): string[] {
  const { style } = env;
  return [`${INDENT}${style.bold("Summary:")}`, `${BODY}${plural(d.filesChanged, "file")} changed`, `${BODY}${style.ok(plural(d.insertions, "insertion"))}`, `${BODY}${style.fail(plural(d.deletions, "deletion"))}`];
}

export function renderDiff(env: GitRenderEnv, d: GitDiff): string {
  const { style } = env;
  const lines = [banner(env, "GIT DIFF"), "", `${INDENT}${style.bold(d.title)}`, "", ...renderDiffBody(env, d), ...renderDiffSummary(env, d)];
  for (const n of d.notices) lines.push("", `${INDENT}${style.gold(cut(n, env.width - 4))}`);
  return lines.join("\n");
}

export function renderLog(env: GitRenderEnv, commits: readonly CommitInfo[], limit: number): string {
  const { style } = env;
  const lines = [banner(env, "GIT LOG"), ""];
  if (commits.length === 0) lines.push(`${INDENT}${style.dim("No commits yet.")}`);
  for (const c of commits) {
    lines.push(`${INDENT}${style.gold(c.shortHash)}  ${cut(c.subject, env.width - 14)}`);
    lines.push(`${BODY}${style.dim(`${c.author}  ${c.date}${c.filesChanged !== undefined ? `  ${plural(c.filesChanged, "file")}, +${c.insertions ?? 0} -${c.deletions ?? 0}` : ""}`)}`);
  }
  lines.push("", `${INDENT}${style.dim(`Showing up to ${limit} commits. /git log <n> changes the number, /git show <commit> opens one.`)}`);
  return lines.join("\n");
}

export function renderCommit(env: GitRenderEnv, c: CommitInfo): string {
  const { style } = env;
  const lines = [banner(env, "GIT COMMIT"), "", `${INDENT}${style.bold("Commit:")} ${style.gold(c.hash)}`, `${INDENT}${style.bold("Author:")} ${c.author}`, `${INDENT}${style.bold("Date:")}   ${c.date}`, "", `${BODY}${cut(c.subject, env.width - 6)}`];
  if (c.body) for (const l of c.body.split("\n")) lines.push(`${BODY}${style.dim(cut(l, env.width - 6))}`);
  lines.push("", `${INDENT}${style.bold("Files:")} ${c.filesChanged ?? 0} changed, ${c.insertions ?? 0} insertions, ${c.deletions ?? 0} deletions`);
  for (const f of c.files ?? []) lines.push(`${BODY}${style.dim(`+${f.insertions ?? "-"} -${f.deletions ?? "-"}`)}  ${cut(f.path, env.width - 20)}`);
  lines.push("", `${INDENT}${style.dim(`See the changes: /git diff ${c.shortHash}`)}`);
  return lines.join("\n");
}

export function renderBranches(env: GitRenderEnv, branches: readonly BranchInfo[]): string {
  const { style } = env;
  const lines = [banner(env, "GIT BRANCHES"), ""];
  const local = branches.filter((b) => !b.remote);
  const remote = branches.filter((b) => b.remote);
  lines.push(`${INDENT}${style.bold("Local:")}`);
  for (const b of local) lines.push(`${BODY}${b.current ? style.ok("* ") : "  "}${b.current ? style.cyan(b.name) : b.name}  ${style.dim(`${b.shortHash}${b.upstream ? `  -> ${b.upstream}` : ""}  ${cut(b.subject, env.width - 40)}`)}`);
  if (local.length === 0) lines.push(`${BODY}${style.dim("(none)")}`);
  if (remote.length > 0) {
    lines.push("", `${INDENT}${style.bold("Remote-tracking (as last fetched; nothing is contacted):")}`);
    for (const b of remote) lines.push(`${BODY}  ${b.name}  ${style.dim(b.shortHash)}`);
  }
  lines.push("", `${INDENT}${style.dim("/git branch <name> creates a branch and /git switch <name> changes to one; both ask for approval first.")}`);
  return lines.join("\n");
}

export function renderRemotes(env: GitRenderEnv, remotes: readonly RemoteInfo[]): string {
  const { style } = env;
  const lines = [banner(env, "GIT REMOTES"), ""];
  if (remotes.length === 0) lines.push(`${INDENT}${style.dim("No remotes are configured for this repository.")}`);
  for (const r of remotes) {
    lines.push(`${INDENT}${style.cyan(r.name)}`, `${BODY}${style.bold("fetch:")} ${r.fetchUrl ?? style.dim("(none)")}`, `${BODY}${style.bold("push: ")} ${r.pushUrl ?? style.dim("(none)")}`);
    if (r.sanitized) lines.push(`${BODY}${style.gold("Credentials in this URL were hidden.")}`);
  }
  lines.push("", `${INDENT}${style.dim("zg only lists remotes. It never fetches, pulls or pushes, and never changes remote settings.")}`);
  return lines.join("\n");
}

export function renderConflicts(env: GitRenderEnv, status: GitStatus, report: ConflictReport): string {
  const { style } = env;
  const lines = [banner(env, "GIT CONFLICTS"), ""];
  if (status.conflicted.length === 0) {
    lines.push(`${INDENT}${style.ok("No merge conflicts.")}${status.operation ? ` ${style.dim(`A ${status.operation} is in progress.`)}` : ""}`);
    return lines.join("\n");
  }
  lines.push(`${INDENT}${style.fail(plural(status.conflicted.length, "conflicted file"))}${status.operation ? style.dim(`  (${status.operation} in progress)`) : ""}`, "");
  const w = env.width - BODY.length - 4;
  for (const f of report.files) {
    lines.push(`${INDENT}${style.gold(`File: ${f.path}`)} ${style.dim(`[${f.code}: ${f.description}]`)}`);
    if (f.hidden) lines.push(`${BODY}${style.dim(`(${f.hidden})`)}`);
    for (const r of f.regions) {
      lines.push(`${BODY}${style.cyan(`Lines ${r.startLine}-${r.endLine}`)}`);
      lines.push(`${BODY}${style.ok(`ours (${r.oursLabel || "current"}):`)}`, ...r.ours.map((l) => `${BODY}  ${style.ok(`+ ${cut(l, w)}`)}`));
      if (r.base) lines.push(`${BODY}${style.dim("base:")}`, ...r.base.map((l) => `${BODY}  ${style.dim(`  ${cut(l, w)}`)}`));
      lines.push(`${BODY}${style.fail(`theirs (${r.theirsLabel || "incoming"}):`)}`, ...r.theirs.map((l) => `${BODY}  ${style.fail(`- ${cut(l, w)}`)}`));
    }
    lines.push("");
  }
  for (const n of report.notes) lines.push(`${INDENT}${style.gold(cut(n, env.width - 4))}`);
  lines.push("", `${INDENT}${style.bold("Next:")} /git conflicts explain  ${style.dim("(the AI explains the conflict; nothing is changed)")}`, `${INDENT}      /git conflicts resolve <file>  ${style.dim("(prepares a proposed resolution you review as a diff)")}`);
  return lines.join("\n");
}

export function renderReview(env: GitRenderEnv, r: GitReview): string {
  const { style } = env;
  const lines = [banner(env, "GIT REVIEW"), ""];
  for (const s of r.summary) lines.push(`${INDENT}${cut(s, env.width - 4)}`);
  lines.push("");
  if (r.items.length > 0) {
    lines.push(`${INDENT}${style.bold("Changed files:")}`);
    for (const i of r.items) {
      const mark = i.origin === "yours" ? style.cyan("you") : i.origin === "zero-gravity" ? style.ok("zg ") : style.gold("mix");
      lines.push(`${BODY}${mark} ${cut(i.display, env.width - 30)} ${style.dim(`${i.kind}${i.staged ? ", staged" : ""}${i.unstaged && i.kind !== "untracked" ? ", unstaged" : ""}  +${i.insertions} -${i.deletions}`)}`);
    }
    lines.push("", `${INDENT}${style.dim("you = your change, zg = changed by Zero Gravity in this session, mix = zg edited a file that already had your changes.")}`);
  }
  if (r.unexpected.length > 0) {
    lines.push("", `${INDENT}${style.gold("Look twice at:")}`);
    for (const i of r.unexpected) lines.push(`${BODY}${cut(i.display, env.width - 8)}`, ...i.flags.map((f) => `${BODY}  ${style.dim(`- ${cut(f, env.width - 14)}`)}`));
  }
  lines.push("", `${INDENT}${style.bold("Diff of the working tree:")}`, "", ...renderDiffBody(env, r.workingDiff));
  if (r.stagedDiff.filesChanged > 0) lines.push(`${INDENT}${style.bold("Diff of what is already staged:")}`, "", ...renderDiffBody(env, r.stagedDiff));
  for (const n of [...r.workingDiff.notices, ...r.stagedDiff.notices]) lines.push(`${INDENT}${style.gold(cut(n, env.width - 4))}`);
  lines.push("", `${INDENT}${style.bold("Next:")}`, ...r.next.map((n) => `${BODY}${n}`), "", `${INDENT}${style.dim("Nothing was staged or committed. Every staging and commit step asks for your approval.")}`);
  return lines.join("\n");
}

export function renderRestore(env: GitRenderEnv, p: RestorePreview): string {
  const { style } = env;
  const lines = [banner(env, "GIT RESTORE PREVIEW"), "", ...p.lines.map((l) => `${INDENT}${cut(l, env.width - 4)}`)];
  if (p.diff) lines.push("", `${INDENT}${style.bold("What would be lost:")}`, "", ...renderDiffBody(env, p.diff));
  lines.push(`${INDENT}${style.bold("Nothing was changed.")}`);
  return lines.join("\n");
}

export function renderGitText(env: GitRenderEnv, title: string, content: readonly string[], footer?: string): string {
  const lines = [banner(env, title), "", ...content.map((l) => `${INDENT}${cut(l, env.width - 4)}`)];
  if (footer) lines.push("", `${INDENT}${env.style.dim(cut(footer, env.width - 4))}`);
  return lines.join("\n");
}

export function renderGitView(env: GitRenderEnv, v: GitView): string {
  switch (v.type) {
    case "status":
      return renderStatus(env, v.status);
    case "diff":
      return renderDiff(env, v.diff);
    case "log":
      return renderLog(env, v.commits, v.limit);
    case "commit":
      return renderCommit(env, v.commit);
    case "branches":
      return renderBranches(env, v.branches);
    case "remotes":
      return renderRemotes(env, v.remotes);
    case "conflicts":
      return renderConflicts(env, v.status, v.report);
    case "review":
      return renderReview(env, v.review);
    case "restore":
      return renderRestore(env, v.preview);
    case "text":
      return renderGitText(env, v.title, v.lines, v.footer);
  }
}

/**
 * The approval screen for a Git change (stage, unstage, commit, branch). `preview` is the text built by
 * operationPreview(): a title line, the exact command, the details and any warnings.
 */
export function renderGitOperation(env: GitRenderEnv, preview: string, opts: { stepLabel?: string; manual?: boolean } = {}): string {
  const { style } = env;
  const w = env.width - BODY.length - 1;
  const rows = preview.split("\n");
  const title = /^Operation:\s*(.*)$/.exec(rows[0] ?? "")?.[1] ?? "Git change";
  const isCommit = /^Create commit/.test(title);
  const lines = [banner(env, isCommit ? "COMMIT PREVIEW" : "GIT CHANGE PREVIEW", opts.stepLabel), "", `${BODY}${style.bold(cut(title, w))}`, ""];
  for (const raw of rows.slice(1)) {
    const l = cut(raw, w);
    if (l.startsWith("Command:")) lines.push(`${BODY}${style.bold("Command:")} ${style.cyan(l.slice("Command:".length).trim())}`, "");
    else if (l.startsWith("Warning:")) lines.push(`${BODY}${style.gold(l)}`);
    else if (/^(Message|Files|Files to stage|Files to unstage|New branch|Starts from|From|To|Not included)/.test(l)) lines.push(`${BODY}${style.bold(l)}`);
    else lines.push(`${BODY}${l === "" ? "" : style.dim(l) === l ? l : l}`);
  }
  lines.push("");
  const approve = opts.manual ? "/git approve" : "/task approve-step";
  const reject = opts.manual ? "/git reject" : "/task skip-step";
  const cancel = opts.manual ? "/git cancel" : "/task cancel";
  lines.push(`${INDENT}${style.bold(isCommit ? "Nothing has been committed yet." : "Nothing has been changed yet.")}`);
  lines.push(`${INDENT}${style.ok(`[Approve${isCommit ? " Commit" : ""}] ${approve}`)}   ${style.gold(`[Reject] ${reject}`)}   ${style.dim(`[Cancel] ${cancel}`)}`);
  return lines.join("\n");
}

export function renderGitResult(env: GitRenderEnv, title: string, lines: readonly string[]): string {
  const { style } = env;
  return [banner(env, title), "", ...lines.map((l, i) => `${INDENT}${i === 0 ? style.ok(cut(l, env.width - 4)) : cut(l, env.width - 4)}`)].join("\n");
}
