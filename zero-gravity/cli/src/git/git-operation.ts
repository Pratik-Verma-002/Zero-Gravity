import type { GitSettings } from "../config/schema";
import type { PreparedCommand } from "../execution/command-validator";
import type { DiffTarget } from "./git-diff";
import type { GitPermissions } from "./git-permissions";
import type { GitOutput, GitRunner } from "./git-runner";
import type { GitDiff, GitStatus } from "./git-types";

export type GitOperationKind = "stage" | "unstage" | "commit" | "branch-create" | "branch-switch";

/**
 * One prepared change to the repository: what the user is shown, the exact command, and the checks that
 * must still pass at the moment it is approved. It does nothing until GitManager.apply gets a GitApproval.
 */
export interface GitOperation {
  id: string;
  kind: GitOperationKind;
  title: string;
  /** Preview text for the user. */
  lines: string[];
  warnings: string[];
  /** The exact command (always one of the fixed shapes in git-validation). */
  command: string;
  prepared: PreparedCommand;
  /** Throws a GitError("stale") when the repository is no longer as it was at review. */
  guard: () => Promise<void>;
  describeResult: (out: GitOutput) => Promise<string[]>;
  createdAt: number;
}

export interface OpContext {
  runner: GitRunner;
  settings: GitSettings;
  permissions: GitPermissions;
  /** Full status (no display limit). */
  status(): Promise<GitStatus>;
  diff(target: DiffTarget): Promise<GitDiff>;
  /** Content hash of a working-tree file, when it can be read; null otherwise. */
  fileHash?: (path: string) => Promise<string | null>;
  newId(): string;
}
