import { GitError, explainGitFailure } from "./git-errors";
import type { GitOperation, OpContext } from "./git-operation";
import { readCommit } from "./git-log";
import { displayPath } from "./git-status";
import { safeText } from "./git-text";
import { secretPathReason, validateCommitMessage } from "./git-validation";

/** Everything the preview of a commit needs, taken from the real staged state. */
export async function planCommit(ctx: OpContext, rawMessage: string): Promise<GitOperation> {
  ctx.permissions.require("commit");
  const msg = validateCommitMessage(rawMessage);
  const status = await ctx.status();
  if (status.conflicted.length > 0) throw new GitError("conflicts", `${status.conflicted.length} file(s) have unresolved merge conflicts, so a commit is not possible.`, "Inspect them with /git conflicts.");
  if (status.operation && status.operation !== "merge") throw new GitError("blocked", `A ${status.operation} is in progress. Finish or abort it in your own terminal first.`);
  const staged = status.entries.filter((e) => e.staged);
  if (staged.length === 0) throw new GitError("nothing-to-do", "Nothing is staged, so there is nothing to commit.", "Stage files first with /git stage <file>. zg never stages or commits everything for you.");
  for (const e of staged) {
    const secret = secretPathReason(e.path);
    if (secret) throw new GitError("protected-path", `${safeText(e.path)} is staged but is ${secret}. zg will not commit it.`, "Unstage it with /git unstage, or commit it yourself if you are sure it is not a secret.");
  }
  const diff = await ctx.diff({ kind: "staged" });
  const headBefore = status.repo.headOid;
  const notIncluded = status.entries.filter((e) => e.unstaged);
  const warnings = [...msg.warnings];
  if (status.repo.detached) warnings.push("HEAD is detached: this commit will not belong to any branch.");
  if (status.operation === "merge") warnings.push("A merge is in progress: this commit will complete it.");
  if (status.repo.unborn) warnings.push("This will be the first commit of the repository.");
  if (diff.files.some((f) => f.binary)) warnings.push("The staged files include binary files whose contents are not shown.");
  const lines = [
    "Message:",
    ...msg.full.split("\n").map((l) => `  ${safeText(l)}`),
    "",
    `Files: ${staged.length} changed${diff.filesChanged ? `, ${diff.insertions} insertion(s), ${diff.deletions} deletion(s)` : ""}`,
    ...staged.slice(0, 40).map((e) => `  ${(e.index === "?" ? "A" : e.index).padEnd(2)} ${displayPath(e)}`),
    ...(staged.length > 40 ? [`  ... and ${staged.length - 40} more`] : []),
    ...(notIncluded.length > 0 ? ["", `Not included: ${notIncluded.length} file(s) with unstaged or untracked changes stay as they are.`] : []),
  ];
  const args = ["commit", "-m", msg.subject, ...(msg.body ? ["-m", msg.body] : [])];
  const prepared = await ctx.runner.prepareWrite("commit", args, "Create the commit you approved", "Records exactly the staged changes as one new commit on the current branch; nothing else is included, nothing is amended or pushed");
  return {
    id: ctx.newId(),
    kind: "commit",
    title: "Create commit",
    lines,
    warnings,
    command: prepared.display,
    prepared,
    createdAt: Date.now(),
    guard: async () => {
      const now = await ctx.status();
      const d = await ctx.diff({ kind: "staged" });
      if (now.repo.headOid !== headBefore || d.digest !== diff.digest) throw new GitError("stale", "The staged changes or the branch changed since you reviewed this commit, so nothing was committed.", "Review the commit again.");
    },
    describeResult: async (out) => {
      if (!out.ok) {
        const e = explainGitFailure(out.stderr, "Git could not create the commit.");
        throw new GitError("failed", e.message, e.hint);
      }
      const c = await readCommit(ctx.runner, "HEAD");
      return [`Commit ${c.shortHash} created: ${c.subject}`, `Full hash: ${c.hash}`, `${c.filesChanged ?? 0} file(s) changed, ${c.insertions ?? 0} insertion(s), ${c.deletions ?? 0} deletion(s). Nothing was pushed.`];
    },
  };
}
