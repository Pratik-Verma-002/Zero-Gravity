import { GitError } from "./git-errors";
import type { OpContext } from "./git-operation";
import { displayPath } from "./git-status";
import { safeText } from "./git-text";
import type { GitDiff, StatusEntry } from "./git-types";
import { MAX_PATHS, secretPathReason, validateRelPath } from "./git-validation";

export interface RestorePreview {
  files: { path: string; stagedChange: string | null; unstagedChange: string | null; untracked: boolean }[];
  lines: string[];
  diff: GitDiff | null;
}

/**
 * Shows what discarding changes WOULD affect. This is a preview only: zg does not run `git restore`,
 * `git checkout --`, `git reset --hard` or `git clean`, because those destroy work that cannot be brought
 * back. The preview says how to undo zg's own edits (backups) and how to unstage safely.
 */
export async function previewRestore(ctx: OpContext, rawPaths: readonly string[]): Promise<RestorePreview> {
  ctx.permissions.require("read");
  const paths = [...new Set(rawPaths.map(validateRelPath))];
  if (paths.length === 0 || paths.length > MAX_PATHS) throw new GitError("invalid-argument", "Name the file(s) you are thinking of discarding.", "For example: /git restore src/app.ts");
  const status = await ctx.status();
  const byPath = new Map(status.entries.map((e) => [e.path, e]));
  const chosen: StatusEntry[] = [];
  for (const p of paths) {
    const e = byPath.get(p);
    if (!e) throw new GitError("invalid-argument", `${safeText(p)} has no uncommitted changes, so there is nothing to discard.`);
    chosen.push(e);
  }
  const files = chosen.map((e) => ({ path: safeText(e.path), stagedChange: e.staged ? e.kind : null, unstagedChange: e.unstaged && e.kind !== "untracked" ? e.kind : null, untracked: e.kind === "untracked" }));
  const tracked = chosen.filter((e) => e.kind !== "untracked" && e.kind !== "conflicted").map((e) => e.path);
  let diff: GitDiff | null = null;
  const lines: string[] = ["Files that would be affected if their uncommitted changes were discarded:"];
  for (const e of chosen) {
    const where = e.kind === "untracked" ? "untracked file (would be deleted by a clean)" : [e.staged ? "staged change" : "", e.unstaged ? "unstaged change" : ""].filter(Boolean).join(" + ");
    lines.push(`  ${displayPath(e)}  [${where}]`);
  }
  if (tracked.length > 0) diff = await ctx.diff({ kind: "working", paths: tracked });
  lines.push(
    "",
    "Zero Gravity does not discard changes: git restore, checkout --, reset --hard and clean can destroy work for good, so they are blocked.",
    "Your options:",
    "  - Changes zg made itself: /backups then /restore <id> puts the earlier contents back (with a preview).",
    "  - Staged but not wanted in the commit: /git unstage <file> (keeps your edits).",
    "  - Truly discarding: run the Git command yourself after reviewing the diff above.",
  );
  return { files, lines, diff };
}
