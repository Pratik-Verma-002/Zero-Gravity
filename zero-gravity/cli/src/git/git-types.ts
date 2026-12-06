export interface RepoInfo {
  /** Absolute path of the repository's working tree root (may be above the project folder). */
  root: string;
  /** Project folder relative to the root, with a trailing "/" ("" when they are the same folder). */
  prefix: string;
  branch: string | null;
  detached: boolean;
  /** Full id of HEAD, or null in a repository with no commits yet. */
  headOid: string | null;
  unborn: boolean;
  /** The project folder belongs to a linked worktree. */
  worktree: boolean;
  gitVersion: string;
}

export type Detection =
  | { state: "ok"; repo: RepoInfo }
  | { state: "git-missing"; reason: string }
  | { state: "git-too-old"; reason: string; version: string }
  | { state: "not-a-repo" }
  | { state: "bare" }
  | { state: "invalid"; reason: string };

export type ChangeKind = "modified" | "added" | "deleted" | "renamed" | "copied" | "typechange" | "untracked" | "conflicted";

export interface StatusEntry {
  /** Relative to the project folder. */
  path: string;
  /** Where a renamed or copied file came from. */
  origPath?: string;
  /** Index (staged) and working-tree letters as Git reports them ("." means unchanged). */
  index: string;
  worktree: string;
  kind: ChangeKind;
  staged: boolean;
  unstaged: boolean;
  /** Two-letter conflict code such as "UU" for conflicted entries. */
  conflict?: string;
}

export type RepoOperation = "merge" | "rebase" | "cherry-pick" | "revert" | null;

export interface GitStatus {
  repo: RepoInfo;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  entries: StatusEntry[];
  staged: StatusEntry[];
  unstaged: StatusEntry[];
  untracked: StatusEntry[];
  conflicted: StatusEntry[];
  operation: RepoOperation;
  /** More entries existed than the display limit; counts below are still complete. */
  truncated: boolean;
  totalEntries: number;
  counts: { modified: number; added: number; deleted: number; renamed: number; untracked: number; staged: number; conflicted: number };
}

export interface DiffHunkLine {
  type: "add" | "del" | "context" | "note";
  text: string;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: "modified" | "added" | "deleted" | "renamed" | "copied" | "typechange";
  binary: boolean;
  /** Contents are not shown (secret-looking file, or the file is a binary). */
  hidden: string | null;
  insertions: number;
  deletions: number;
  lines: DiffHunkLine[];
  /** Lines were left out to respect the display limit. */
  truncated: boolean;
}

export interface GitDiff {
  title: string;
  files: DiffFile[];
  filesChanged: number;
  insertions: number;
  deletions: number;
  /** Notices such as "output cut at ..." to show with the diff. */
  notices: string[];
  /** Fingerprint of the real diff (used to detect changes between review and approval). */
  digest: string;
}

export interface CommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
  body?: string;
  filesChanged?: number;
  insertions?: number;
  deletions?: number;
  files?: { path: string; insertions: number | null; deletions: number | null }[];
}

export interface BranchInfo {
  name: string;
  current: boolean;
  remote: boolean;
  upstream: string | null;
  shortHash: string;
  subject: string;
}

export interface RemoteInfo {
  name: string;
  fetchUrl: string | null;
  pushUrl: string | null;
  /** Credentials were removed from a URL before showing it. */
  sanitized: boolean;
}

export interface ConflictRegion {
  startLine: number;
  endLine: number;
  ours: string[];
  theirs: string[];
  base: string[] | null;
  oursLabel: string;
  theirsLabel: string;
}

export interface ConflictFile {
  path: string;
  code: string;
  description: string;
  regions: ConflictRegion[];
  regionsShown: number;
  hidden: string | null;
}
