import type { GitSettings } from "../../config/schema";
import { GitApproval } from "../../git/git-approval";
import { GitError, describeGitError } from "../../git/git-errors";
import type { GitManager } from "../../git/git-manager";
import type { GitOperation } from "../../git/git-operation";
import { diffToText, operationPreview } from "../../git/git-preview";
import type { GitReview } from "../../git/git-review";
import { safeText } from "../../git/git-text";
import type { Capability, CapabilitySet } from "../agent-types";
import type { GitAction, GitProposer } from "./git-proposer";
import type { ToolGateway, ToolOutcome, ToolRequest } from "./tool-gateway";

export interface GitGatewayDeps {
  git: GitManager;
  proposer: GitProposer;
  settings: () => GitSettings;
  /** How many times an unusable proposal may be sent back to the model with the exact problem. */
  repairs?: number;
}

/** Real repository facts for the model and for the step result: labelled file list plus bounded diffs. */
export function reviewFacts(r: GitReview, opts: { workingDiff: boolean; stagedDiff: boolean; maxDiffChars: number }): string {
  const lines = [...r.summary];
  if (r.items.length > 0) {
    lines.push("", "Changed files (origin / state / size):");
    for (const i of r.items.slice(0, 200)) lines.push(`- ${i.display} [${i.originText}; ${i.kind}${i.staged ? ", staged" : ""}${i.unstaged && i.kind !== "untracked" ? ", unstaged" : ""}; +${i.insertions} -${i.deletions}]${i.flags.length ? ` FLAGS: ${i.flags.join("; ")}` : ""}`);
  }
  if (r.unexpected.length > 0) lines.push("", `Possibly unrelated or risky: ${r.unexpected.map((i) => safeText(i.path)).join(", ")}`);
  if (opts.stagedDiff && r.stagedDiff.filesChanged > 0) lines.push("", "Staged diff (what a commit would contain):", diffToText(r.stagedDiff, opts.maxDiffChars));
  if (opts.workingDiff && r.workingDiff.filesChanged > 0) lines.push("", "Working tree diff (not staged):", diffToText(r.workingDiff, opts.maxDiffChars));
  for (const n of [...r.workingDiff.notices, ...r.stagedDiff.notices]) lines.push(`Note: ${n}`);
  return lines.join("\n");
}

/**
 * Executes Git steps for the agent. git-read steps inspect the repository (read-only) and hand the real
 * data to the model for analysis. git-change steps ask the model to choose ONE change, validate it through
 * the Git manager, show the exact preview, and apply it only after the user approves that step. A Git
 * step can never be combined with file changes or commands, and nothing here pushes, pulls or rewrites.
 */
export class GitToolGateway implements ToolGateway {
  readonly #d: GitGatewayDeps;
  readonly #pending = new Map<string, GitOperation>();

  constructor(deps: GitGatewayDeps) {
    this.#d = deps;
  }

  available(): CapabilitySet {
    const out = new Set<Capability>();
    if (this.#d.git.permissions.why("read") === null) out.add("git-read");
    if (this.#d.git.permissions.why("stage") === null || this.#d.git.permissions.why("commit") === null || this.#d.git.permissions.why("branch") === null) out.add("git-change");
    return out;
  }

  reviewsGit(): boolean {
    return true;
  }

  discard(taskId: string, stepId: string): void {
    const key = `${taskId}:${stepId}`;
    const op = this.#pending.get(key);
    if (op) this.#d.git.discard(op.id);
    this.#pending.delete(key);
  }

  async execute(req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    const caps = new Set(req.capabilities);
    if (caps.has("read-files") || caps.has("modify-files") || caps.has("run-command")) return { ok: false, summary: "", error: "A Git step cannot also read or change files or run commands. Ask for separate steps (/task revise)." };
    if (caps.has("git-change") && caps.has("git-read")) return { ok: false, summary: "", error: "A step is either a Git inspection or a Git change, not both. Ask for separate steps (/task revise)." };
    try {
      return caps.has("git-change") ? await this.#change(req, signal) : await this.#inspect();
    } catch (err) {
      if (err instanceof GitError) return { ok: false, summary: "", error: describeGitError(err) };
      return { ok: false, summary: "", error: "The Git step failed unexpectedly. Nothing was changed." };
    }
  }

  async #inspect(): Promise<ToolOutcome> {
    const g = this.#d.git;
    const review = await g.review();
    const log = await g.log({ limit: 5 }).catch(() => ({ commits: [] }));
    const text = [reviewFacts(review, { workingDiff: true, stagedDiff: true, maxDiffChars: 12_000 }), "", "Recent commits:", ...log.commits.map((c) => `- ${c.shortHash} ${c.subject} (${c.author}, ${c.date})`)].join("\n");
    return { ok: true, summary: text };
  }

  async #change(req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    const key = `${req.taskId}:${req.stepId}`;
    const pending = this.#pending.get(key);
    if (pending) return req.approved ? this.#apply(key, pending, req, signal) : this.#review(pending);
    if (req.approved) return { ok: false, summary: "", error: "The prepared Git change is no longer available, so nothing was changed. Use /task retry confirm to prepare it again." };
    const g = this.#d.git;
    const review = await g.review();
    const facts = reviewFacts(review, { workingDiff: false, stagedDiff: true, maxDiffChars: 12_000 });
    const attempts = 1 + Math.max(0, this.#d.repairs ?? 1);
    let feedback: string | undefined;
    let last = "No Git change could be prepared.";
    for (let i = 0; i < attempts; i++) {
      const res = await this.#d.proposer({ request: req.request, step: { id: req.stepId, title: req.title, description: req.description, targets: req.targets }, priorResults: req.priorResults, repoFacts: facts, ...(feedback ? { feedback } : {}) }, signal);
      if (res.status === "cancelled") return { ok: false, summary: "", error: "Cancelled." };
      if (res.status === "failed") return { ok: false, summary: "", error: res.message };
      if (res.action.clarify) return { ok: false, summary: "", error: `The AI needs more information before it can propose a Git change: ${res.action.clarify.slice(0, 300)}` };
      try {
        const op = await this.#prepare(res.action);
        this.#pending.set(key, op);
        return this.#review(op);
      } catch (err) {
        if (!(err instanceof GitError)) throw err;
        last = describeGitError(err);
        // Only problems the model can fix are sent back; the state of the repository is for the user.
        if (!["invalid-argument", "protected-path", "nothing-to-do", "exists", "not-found"].includes(err.code)) return { ok: false, summary: "", error: last };
        feedback = last;
      }
    }
    return { ok: false, summary: "", error: last };
  }

  #prepare(a: GitAction): Promise<GitOperation> {
    const g = this.#d.git;
    switch (a.action) {
      case "stage":
        return g.prepareStage(a.paths);
      case "unstage":
        return g.prepareUnstage(a.paths);
      case "commit":
        return g.prepareCommit(a.message ?? "");
      case "branch-create":
        return g.prepareBranchCreate(a.branch ?? "");
      case "branch-switch":
        return g.prepareSwitch(a.branch ?? "");
      default:
        return Promise.reject(new GitError("invalid-argument", "The proposal did not name an action."));
    }
  }

  #review(op: GitOperation): ToolOutcome {
    return { ok: true, summary: "", review: { preview: operationPreview(op), needsConfirm: false, kind: "git" } };
  }

  async #apply(key: string, op: GitOperation, req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    this.#pending.delete(key); // one approval, one change
    req.onOutput?.("status", `Running: ${op.command}`);
    const res = await this.#d.git.apply(op, GitApproval.grant(op.id), signal);
    req.onOutput?.("status", res.lines[0] ?? "Done");
    return { ok: true, summary: [`Git change: ${op.title}`, `Command: ${op.command}`, ...res.lines].join("\n") };
  }
}
