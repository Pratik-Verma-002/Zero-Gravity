import { randomBytes } from "node:crypto";
import type { ApprovalMode, GitSettings } from "../config/schema";
import { planBranchCreate, planSwitch, readBranches } from "./git-branch";
import { planCommit } from "./git-commit";
import { inspectConflicts, type ConflictReport } from "./git-conflicts";
import { detectRepository } from "./git-detection";
import { readDiff, type DiffTarget } from "./git-diff";
import { GitError } from "./git-errors";
import { GitApproval } from "./git-approval";
import { ChangeLedger } from "./git-ledger";
import { readCommit, readLog } from "./git-log";
import type { GitOperation, OpContext } from "./git-operation";
import { GitPermissions } from "./git-permissions";
import { diffToText } from "./git-preview";
import { readRemotes } from "./git-remote";
import { previewRestore, type RestorePreview } from "./git-restore";
import { buildReview, type GitReview } from "./git-review";
import type { GitRunner } from "./git-runner";
import { planStage, planUnstage } from "./git-staging";
import { readStatus } from "./git-status";
import { safeText } from "./git-text";
import type { BranchInfo, CommitInfo, Detection, GitDiff, GitStatus, RemoteInfo, RepoInfo } from "./git-types";
import { validateCommitMessage, type ValidMessage } from "./git-validation";

export type SuggestInput = { files: string[]; diffText: string; recentSubjects: string[] };
export type CommitSuggester = (input: SuggestInput, signal: AbortSignal) => Promise<{ status: "ok"; message: string } | { status: "failed"; message: string } | { status: "cancelled" }>;

import type { SecurityGuard } from "../security/types";

export interface GitManagerDeps {
  runner: GitRunner;
  settings: () => GitSettings;
  approvalMode: () => ApprovalMode;
  projectRoot: string;
  /** Reads a project file's text through the Phase 6 reader (secrets and size limits apply). */
  readFile?: (path: string) => Promise<string>;
  /** Content hash of a project file through Phase 6, or null. */
  fileHash?: (path: string) => Promise<string | null>;
  suggester?: CommitSuggester | null;
}

export interface ApplyResult {
  op: GitOperation;
  lines: string[];
}

/**
 * The Git facade used by the chat commands and the agent. Reads are free; every change is prepared into a
 * GitOperation that the user must approve (GitApproval) before apply() will run it, and apply() re-checks
 * that the repository is exactly as it was when the user reviewed it.
 */
export class GitManager {
  readonly ledger = new ChangeLedger();
  readonly permissions: GitPermissions;
  readonly #d: GitManagerDeps;
  readonly #pending = new Map<string, GitOperation>();
  #busy = false;
  #security: SecurityGuard | null = null;
  #repo: RepoInfo | null = null;

  constructor(deps: GitManagerDeps) {
    this.#d = deps;
    this.permissions = new GitPermissions(deps.settings, deps.approvalMode);
  }

  setSecurity(guard: SecurityGuard | null): void {
    this.#security = guard;
  }

  get settings(): GitSettings {
    return this.#d.settings();
  }

  // ---- detection ----

  async detect(): Promise<Detection> {
    this.permissions.require("read");
    const d = await detectRepository(this.#d.runner, this.#d.projectRoot);
    this.#repo = d.state === "ok" ? d.repo : null;
    return d;
  }

  /** The repository, or a GitError that explains why there is none. */
  async requireRepo(): Promise<RepoInfo> {
    const d = await this.detect();
    switch (d.state) {
      case "ok":
        return d.repo;
      case "git-missing":
        throw new GitError("not-installed", d.reason, "Install Git (Termux: pkg install git). zg does not install programs.");
      case "git-too-old":
        throw new GitError("unsupported-git", d.reason);
      case "not-a-repo":
        throw new GitError("not-a-repo", "This project folder is not inside a Git repository.", "Run `git init` yourself if you want one; zg never creates repositories.");
      case "bare":
        throw new GitError("bare-repo", "This is a bare repository (it has no working tree), so there are no files to inspect.");
      case "invalid":
        throw new GitError("invalid-repo", d.reason);
    }
  }

  // ---- reads ----

  async status(opts: { all?: boolean } = {}): Promise<GitStatus> {
    const repo = await this.requireRepo();
    return readStatus(this.#d.runner, repo, this.#d.settings(), opts);
  }

  async diff(target: DiffTarget): Promise<GitDiff> {
    await this.requireRepo();
    return readDiff(this.#d.runner, this.#d.settings(), target);
  }

  async log(opts: { limit?: number; path?: string; rev?: string } = {}): Promise<{ commits: CommitInfo[]; limit: number }> {
    await this.requireRepo();
    return readLog(this.#d.runner, this.#d.settings(), opts);
  }

  async commit(rev: string): Promise<CommitInfo> {
    await this.requireRepo();
    return readCommit(this.#d.runner, rev);
  }

  async branches(includeRemote = true): Promise<BranchInfo[]> {
    await this.requireRepo();
    return readBranches(this.#d.runner, includeRemote);
  }

  async remotes(): Promise<RemoteInfo[]> {
    await this.requireRepo();
    return readRemotes(this.#d.runner);
  }

  async conflicts(): Promise<{ status: GitStatus; report: ConflictReport }> {
    const status = await this.status({ all: true });
    const readFile = this.#d.readFile ?? (() => Promise.reject(new Error("no reader")));
    return { status, report: await inspectConflicts(status.conflicted, this.#d.settings(), readFile) };
  }

  async review(): Promise<GitReview> {
    const status = await this.status({ all: true });
    const working = await readDiff(this.#d.runner, this.#d.settings(), { kind: "working" });
    const staged = await readDiff(this.#d.runner, this.#d.settings(), { kind: "staged" });
    return buildReview(status, working, staged, this.ledger);
  }

  async restorePreview(paths: readonly string[]): Promise<RestorePreview> {
    await this.requireRepo();
    return previewRestore(this.#ctx(), paths);
  }

  // ---- changes: prepare (nothing happens), then apply with a GitApproval ----

  #ctx(): OpContext {
    return {
      runner: this.#d.runner,
      settings: this.#d.settings(),
      permissions: this.permissions,
      status: () => this.status({ all: true }),
      diff: (t) => readDiff(this.#d.runner, this.#d.settings(), t),
      ...(this.#d.fileHash ? { fileHash: this.#d.fileHash } : {}),
      newId: () => `git-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
    };
  }

  async #keep(make: () => Promise<GitOperation>): Promise<GitOperation> {
    await this.requireRepo();
    const op = await make();
    this.#pending.set(op.id, op);
    return op;
  }

  prepareStage(paths: readonly string[]): Promise<GitOperation> {
    return this.#keep(() => planStage(this.#ctx(), paths));
  }
  prepareUnstage(paths: readonly string[]): Promise<GitOperation> {
    return this.#keep(() => planUnstage(this.#ctx(), paths));
  }
  prepareCommit(message: string): Promise<GitOperation> {
    return this.#keep(() => planCommit(this.#ctx(), message));
  }
  prepareBranchCreate(name: string): Promise<GitOperation> {
    return this.#keep(() => planBranchCreate(this.#ctx(), name));
  }
  prepareSwitch(name: string): Promise<GitOperation> {
    return this.#keep(() => planSwitch(this.#ctx(), name));
  }

  pending(id: string): GitOperation | undefined {
    return this.#pending.get(id);
  }

  discard(id: string): void {
    this.#pending.delete(id);
  }

  /**
   * Runs a prepared operation. It needs the user's GitApproval for exactly this operation, re-checks the
   * permissions, then re-checks that the repository is unchanged since the review, then runs the one
   * approved command. An operation runs at most once.
   */
  async apply(op: GitOperation, approval: GitApproval, signal?: AbortSignal): Promise<ApplyResult> {
    if (!(approval instanceof GitApproval) || approval.operationId !== op.id) throw new GitError("not-approved", "That approval does not belong to this operation, so nothing was changed.");
    if (this.#pending.get(op.id) !== op) throw new GitError("stale", "This operation was already used or was discarded, so it will not run again.", "Prepare it again to review it afresh.");
    this.permissions.require(op.kind === "stage" || op.kind === "unstage" ? "stage" : op.kind === "commit" ? "commit" : "branch");
    if (this.#busy) throw new GitError("busy", "Another Git change is running.");
    this.#busy = true;
    this.#pending.delete(op.id);
    let decision: Awaited<ReturnType<SecurityGuard["authorize"]>> | null = null;
    try {
      if (this.#security) decision = await this.#security.authorize({ level: "git", operation: `git ${op.kind}`, resource: "git", target: op.title, detail: op.command, component: "git", actor: "user", risk: op.kind === "commit" || op.kind === "stage" || op.kind === "unstage" ? "low" : "medium", reason: op.title }, { approved: true });
      await this.requireRepo();
      await op.guard();
      const out = await this.#d.runner.runWrite(op.prepared, signal);
      const res = { op, lines: await op.describeResult(out) };
      if (decision) await this.#security?.complete(decision, "completed");
      return res;
    } catch (err) {
      if (decision) await this.#security?.complete(decision, "failed", err instanceof Error ? err.message.slice(0, 120) : "failed");
      throw err;
    } finally {
      this.#busy = false;
    }
  }

  // ---- commit message suggestion (the AI proposes text only; it never runs anything) ----

  async suggestMessage(signal: AbortSignal): Promise<{ message: ValidMessage }> {
    this.permissions.require("read");
    if (!this.#d.settings().suggestCommitMessage) throw new GitError("denied", "Commit message suggestions are turned off (git.suggestCommitMessage is false).", "Write the message yourself: /git commit <message>");
    if (!this.#d.suggester) throw new GitError("failed", "No AI provider is connected, so a message cannot be suggested.", "Write the message yourself: /git commit <message>");
    const status = await this.status({ all: true });
    const staged = status.entries.filter((e) => e.staged);
    if (staged.length === 0) throw new GitError("nothing-to-do", "Nothing is staged, so there is nothing to describe.", "Stage files first with /git stage <file>.");
    const diff = await readDiff(this.#d.runner, this.#d.settings(), { kind: "staged" });
    const recent = await readLog(this.#d.runner, this.#d.settings(), { limit: 5 }).catch(() => ({ commits: [] as CommitInfo[] }));
    const res = await this.#d.suggester({ files: staged.map((e) => safeText(e.path)), diffText: diffToText(diff, 12_000), recentSubjects: recent.commits.map((c) => c.subject) }, signal);
    if (res.status === "cancelled") throw new GitError("failed", "Cancelled.");
    if (res.status === "failed") throw new GitError("failed", res.message);
    return { message: validateCommitMessage(res.message) };
  }

  // ---- hooks for the Phase 6 editing engine (label which changes are zg's) ----

  hooks(): { before: (paths: string[]) => Promise<void>; after: (paths: string[]) => void } {
    return {
      before: async () => {
        try {
          if (this.#d.settings().permission === "deny") return;
          const s = await this.status({ all: true });
          this.ledger.noteBefore(s.entries.map((e) => e.path));
        } catch {
          this.ledger.noteBefore([]);
        }
      },
      after: (paths) => this.ledger.noteApplied(paths),
    };
  }
}
