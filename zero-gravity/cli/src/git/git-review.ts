import type { ChangeLedger } from "./git-ledger";
import { displayPath } from "./git-status";
import { safeText } from "./git-text";
import type { DiffFile, GitDiff, GitStatus, StatusEntry } from "./git-types";
import { secretPathReason } from "./git-validation";

export type Origin = "zero-gravity" | "zero-gravity-on-yours" | "yours";

export interface ReviewItem {
  path: string;
  display: string;
  kind: string;
  staged: boolean;
  unstaged: boolean;
  origin: Origin;
  originText: string;
  /** Reasons this file deserves a second look. */
  flags: string[];
  insertions: number;
  deletions: number;
}

export interface GitReview {
  status: GitStatus;
  workingDiff: GitDiff;
  stagedDiff: GitDiff;
  items: ReviewItem[];
  unexpected: ReviewItem[];
  summary: string[];
  /** Plain suggestion text; never an action. */
  next: string[];
}

const BIG = 400;
const NOISE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum)$|(^|\/)(dist|build|\.next|coverage)\//;

/**
 * Builds the review the user sees before staging or committing: every changed file, whether Zero Gravity
 * or the user changed it, and what looks unexpected. Everything comes from real Git output; labels come from
 * the in-memory ledger and are advice, not authority.
 */
export function buildReview(status: GitStatus, working: GitDiff, staged: GitDiff, ledger: ChangeLedger): GitReview {
  const diffOf = (path: string): DiffFile | undefined => [...staged.files, ...working.files].find((f) => f.path === path);
  const sizeOf = (path: string): { ins: number; del: number } => {
    const a = staged.files.find((f) => f.path === path);
    const b = working.files.find((f) => f.path === path);
    return { ins: (a?.insertions ?? 0) + (b?.insertions ?? 0), del: (a?.deletions ?? 0) + (b?.deletions ?? 0) };
  };
  const zgActive = ledger.size > 0;
  const items: ReviewItem[] = status.entries.map((e: StatusEntry) => {
    const inLedger = ledger.has(e.path) || (e.origPath ? ledger.has(e.origPath) : false);
    const origin: Origin = inLedger ? (ledger.hadOwnChanges(e.path) ? "zero-gravity-on-yours" : "zero-gravity") : "yours";
    const flags: string[] = [];
    const secret = secretPathReason(e.path);
    if (secret) flags.push(`this is ${secret}; do not commit it`);
    const d = diffOf(e.path);
    if (d?.binary) flags.push("binary file");
    if (e.kind === "conflicted") flags.push("unresolved merge conflict");
    if (NOISE.test(e.path)) flags.push("generated or lock file");
    if (e.kind === "deleted") flags.push("file deleted");
    if (e.kind === "typechange") flags.push("file type or mode changed");
    const size = sizeOf(e.path);
    if (size.ins + size.del > BIG) flags.push(`large change (${size.ins + size.del} lines)`);
    if (zgActive && origin === "yours") flags.push("not changed by Zero Gravity in this session");
    if (origin === "zero-gravity-on-yours") flags.push("had your own uncommitted changes before zg edited it; the diff mixes both");
    return {
      path: e.path,
      display: displayPath(e),
      kind: e.kind,
      staged: e.staged,
      unstaged: e.unstaged,
      origin,
      originText: origin === "yours" ? "your change (not made by zg in this session)" : origin === "zero-gravity" ? "changed by Zero Gravity" : "changed by Zero Gravity on top of your own changes",
      flags,
      insertions: size.ins,
      deletions: size.del,
    };
  });
  const unexpected = items.filter((i) => i.flags.some((f) => !f.startsWith("file deleted") || i.origin === "yours"));
  const c = status.counts;
  const summary = [
    `Branch: ${status.repo.branch ? safeText(status.repo.branch) : "(detached HEAD)"}`,
    `${items.length} changed file(s): ${c.staged} staged, ${c.modified} with unstaged changes, ${c.untracked} untracked${c.conflicted ? `, ${c.conflicted} conflicted` : ""}.`,
    `Working tree diff: ${working.filesChanged} file(s), +${working.insertions} -${working.deletions}. Staged diff: ${staged.filesChanged} file(s), +${staged.insertions} -${staged.deletions}.`,
    zgActive ? `Zero Gravity edited ${ledger.size} file(s) in this session: ${ledger.paths().slice(0, 8).map((p) => safeText(p)).join(", ")}${ledger.size > 8 ? ", ..." : ""}.` : "Zero Gravity has not edited files in this session, so every change below is treated as yours.",
  ];
  const next: string[] = [];
  if (status.conflicted.length > 0) next.push("Resolve the merge conflicts first: /git conflicts");
  else if (items.length === 0) next.push("There is nothing to commit.");
  else {
    next.push("Read the diffs: /git diff, /git diff staged");
    next.push("Stage the files you want in the commit, one by one: /git stage <file>");
    next.push("Then prepare the commit: /git commit [message]  (zg can suggest a message)");
  }
  return { status, workingDiff: working, stagedDiff: staged, items, unexpected, summary, next };
}
