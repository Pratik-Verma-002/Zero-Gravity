import { GitError, explainGitFailure } from "./git-errors";
import type { GitOperation, OpContext } from "./git-operation";
import { displayPath } from "./git-status";
import { safeText } from "./git-text";
import type { StatusEntry } from "./git-types";
import { MAX_PATHS, secretPathReason, validateRelPath } from "./git-validation";

const WORD: Record<string, string> = { modified: "modified", added: "new file", deleted: "deleted", renamed: "renamed", copied: "copied", typechange: "type changed", untracked: "new file (untracked)", conflicted: "conflicted" };

function uniquePaths(raw: readonly string[]): string[] {
  const paths = [...new Set(raw.map(validateRelPath))];
  if (paths.length === 0) throw new GitError("invalid-argument", "Name the file(s) to use.", "For example: /git stage src/app.ts");
  if (paths.length > MAX_PATHS) throw new GitError("invalid-argument", `At most ${MAX_PATHS} files can be handled at once.`);
  for (const p of paths) {
    if (/[*?]$|^\.$/.test(p) || p.endsWith("/")) throw new GitError("invalid-argument", `"${safeText(p)}" is not a single file. zg never stages whole folders or "everything".`, "Name each file.");
  }
  return paths;
}

function describe(e: StatusEntry, staged: boolean): string {
  const letter = staged ? e.index : e.kind === "untracked" ? "?" : e.worktree;
  return `${letter.padEnd(2)} ${displayPath(e)}  (${WORD[e.kind] ?? e.kind})`;
}

async function digestFor(ctx: OpContext, entries: readonly StatusEntry[]): Promise<string[]> {
  const out: string[] = [];
  for (const e of entries) {
    let h: string | null = null;
    if (e.kind === "untracked" && ctx.fileHash) h = await ctx.fileHash(e.path);
    out.push(`${e.path}|${e.index}${e.worktree}|${h ?? ""}`);
  }
  const tracked = entries.filter((e) => e.kind !== "untracked").map((e) => e.path);
  if (tracked.length > 0) out.push(`diff|${(await ctx.diff({ kind: "working", paths: tracked })).digest}`);
  return out;
}

/** Stage the named files (never a folder, never "everything"). */
export async function planStage(ctx: OpContext, rawPaths: readonly string[]): Promise<GitOperation> {
  ctx.permissions.require("stage");
  const paths = uniquePaths(rawPaths);
  const status = await ctx.status();
  const byPath = new Map(status.entries.map((e) => [e.path, e]));
  const chosen: StatusEntry[] = [];
  for (const p of paths) {
    const secret = secretPathReason(p);
    if (secret) throw new GitError("protected-path", `${safeText(p)} is ${secret}, so zg will not stage it.`, "Stage it yourself if you really mean to (and make sure it is not a secret).");
    const e = byPath.get(p);
    if (!e) {
      const dir = [...byPath.keys()].filter((k) => k.startsWith(`${p}/`)).length;
      throw new GitError("invalid-argument", dir > 0 ? `${safeText(p)} is a folder with ${dir} changed file(s); zg stages named files only.` : `${safeText(p)} has no changes to stage (or it is outside the project folder).`, "Check /git status.");
    }
    if (e.path.endsWith("/")) throw new GitError("invalid-argument", `${safeText(p)} is an untracked folder; name the files inside it.`, "Use /read or your file browser to list them.");
    if (e.kind === "conflicted") throw new GitError("conflicts", `${safeText(p)} has an unresolved merge conflict.`, "Resolve it first (/git conflicts).");
    if (!e.unstaged) throw new GitError("nothing-to-do", `${safeText(p)} is already staged and has no further changes.`);
    chosen.push(e);
  }
  const before = await digestFor(ctx, chosen);
  const command = ["add", "--", ...paths];
  const prepared = await ctx.runner.prepareWrite("add", command, "Stage the files you approved", "Adds exactly these files' current contents to the next commit; the files themselves are not changed");
  const lines = ["Files to stage (exactly these, nothing else):", ...chosen.map((e) => `  ${describe(e, false)}`), "", "Staging does not commit anything and does not change the files; it only selects their current contents for the next commit."];
  const warnings: string[] = [];
  const stagedAlready = status.staged.filter((s) => !paths.includes(s.path));
  if (stagedAlready.length > 0) warnings.push(`${stagedAlready.length} other file(s) are already staged and stay staged.`);
  return {
    id: ctx.newId(),
    kind: "stage",
    title: `Stage ${paths.length} file${paths.length > 1 ? "s" : ""}`,
    lines,
    warnings,
    command: prepared.display,
    prepared,
    createdAt: Date.now(),
    guard: async () => {
      const now = await ctx.status();
      const cur = paths.map((p) => now.entries.find((e) => e.path === p));
      if (cur.some((e) => !e || e.kind === "conflicted" || !e.unstaged)) throw new GitError("stale", "The files changed since you reviewed them, so nothing was staged.", "Run the staging step again.");
      const after = await digestFor(ctx, cur as StatusEntry[]);
      if (JSON.stringify(after) !== JSON.stringify(before)) throw new GitError("stale", "A file changed after you reviewed it, so nothing was staged.", "Review the files again before staging.");
    },
    describeResult: async (out) => {
      if (!out.ok) {
        const e = explainGitFailure(out.stderr, "Git could not stage the files.");
        throw new GitError("failed", e.message, e.hint);
      }
      const now = await ctx.status();
      const stagedNow = paths.filter((p) => now.entries.find((e) => e.path === p)?.staged);
      return [`Staged ${stagedNow.length} of ${paths.length} file(s).`, ...stagedNow.map((p) => `  ${safeText(p)}`), `${now.counts.staged} file(s) are now staged in total. Nothing was committed.`];
    },
  };
}

/** Take the named files out of the next commit (their contents in the working tree are untouched). */
export async function planUnstage(ctx: OpContext, rawPaths: readonly string[]): Promise<GitOperation> {
  ctx.permissions.require("stage");
  const paths = uniquePaths(rawPaths);
  const status = await ctx.status();
  if (status.repo.unborn) throw new GitError("unborn", "This repository has no commits yet, so there is nothing to unstage back to.", "Use `git rm --cached <file>` yourself.");
  const byPath = new Map(status.entries.map((e) => [e.path, e]));
  const chosen: StatusEntry[] = [];
  const all: string[] = [];
  const warnings: string[] = [];
  for (const p of paths) {
    const e = byPath.get(p);
    if (!e || !e.staged || e.kind === "conflicted") throw new GitError("invalid-argument", `${safeText(p)} is not staged.`, "Check /git status.");
    chosen.push(e);
    all.push(p);
    if (e.origPath) {
      if (/^\.\.?\//.test(e.origPath) || e.origPath.startsWith("/")) warnings.push(`${safeText(e.path)} was renamed from a path outside the project folder; only the new name is unstaged.`);
      else all.push(e.origPath);
    }
  }
  const finalPaths = [...new Set(all)];
  const beforeKey = JSON.stringify(chosen.map((e) => `${e.path}|${e.index}${e.worktree}`));
  const prepared = await ctx.runner.prepareWrite("unstage", ["restore", "--staged", "--", ...finalPaths], "Unstage the files you approved", "Removes these files from the next commit; their contents in the working tree are not changed");
  return {
    id: ctx.newId(),
    kind: "unstage",
    title: `Unstage ${finalPaths.length} file${finalPaths.length > 1 ? "s" : ""}`,
    lines: ["Files to unstage:", ...finalPaths.map((p) => `  ${safeText(p)}`), "", "Your edits stay in the files; only the selection for the next commit changes."],
    warnings,
    command: prepared.display,
    prepared,
    createdAt: Date.now(),
    guard: async () => {
      const now = await ctx.status();
      const key = JSON.stringify(paths.map((p) => now.entries.find((e) => e.path === p)).map((e) => (e ? `${e.path}|${e.index}${e.worktree}` : "gone")));
      if (key !== beforeKey) throw new GitError("stale", "The staged files changed since you reviewed them, so nothing was unstaged.");
    },
    describeResult: async (out) => {
      if (!out.ok) {
        const e = explainGitFailure(out.stderr, "Git could not unstage the files.");
        throw new GitError("failed", e.message, e.hint);
      }
      const now = await ctx.status();
      return [`Unstaged ${finalPaths.length} file(s). Your edits are still in the working tree.`, `${now.counts.staged} file(s) remain staged.`];
    },
  };
}
