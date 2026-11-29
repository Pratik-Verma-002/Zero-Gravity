import type { ApprovalMode } from "../../config/schema";
import { stepNeedsApproval, type PlanStep } from "../agent-types";
import { checkTargetPath } from "../planner/protected-paths";

export type PermissionDecision = { status: "allowed" } | { status: "needs-approval"; why: string } | { status: "denied"; reason: string };

/**
 * Maps the user's existing `approvalMode` setting onto agent steps. It can only make things MORE
 * restrictive than "the plan was approved": approving a plan never approves a risky step by itself.
 *
 * - read-only: steps that modify files or run commands are denied.
 * - ask (default): every such step needs its own approval.
 * - auto-edit: file-modifying steps run once the plan is approved; commands still need approval.
 * Commands ALWAYS need the user's approval of the exact command, in every mode. When the tool layer shows the exact
 * command first (`commandsAreReviewed`), a command step may START, but it then only PREPARES the command: nothing runs
 * until the user approves the preview. Protected or unsafe target paths are always denied.
 */
export class PermissionGate {
  readonly #mode: () => ApprovalMode;
  readonly #reviewed: () => boolean;
  readonly #commandsReviewed: () => boolean;
  readonly #gitReviewed: () => boolean;
  readonly #mcpReviewed: () => boolean;

  /**
   * `changesAreReviewed`: the tool layer shows the exact diff and asks before applying anything, so a
   * file-modifying step may start (it only PREPARES changes) without a blind pre-approval. Commands
   * are never covered by this and always need their own approval.
   */
  constructor(mode: () => ApprovalMode, changesAreReviewed: () => boolean = () => false, commandsAreReviewed: () => boolean = () => false, gitReviewed: () => boolean = () => false, mcpReviewed: () => boolean = () => false) {
    this.#mode = mode;
    this.#reviewed = changesAreReviewed;
    this.#commandsReviewed = commandsAreReviewed;
    this.#gitReviewed = gitReviewed;
    this.#mcpReviewed = mcpReviewed;
  }

  check(step: Pick<PlanStep, "capabilities" | "targets">, approved: boolean): PermissionDecision {
    for (const t of step.targets) {
      const problem = checkTargetPath(t);
      if (problem) return { status: "denied", reason: `a target path is not allowed (${problem})` };
    }
    if (!stepNeedsApproval(step)) return { status: "allowed" };
    // External tools: the MCP gateway classifies the actual tool, previews it and applies the read-only mode itself.
    if (step.capabilities.includes("mcp-call")) return approved || this.#mcpReviewed() ? { status: "allowed" } : { status: "needs-approval", why: "it calls a tool of an external service" };
    const mode = this.#mode();
    if (mode === "read-only") return { status: "denied", reason: "your approval mode is read-only, which does not allow changing files, running commands or changing the repository" };
    const runs = step.capabilities.includes("run-command");
    const git = step.capabilities.includes("git-change");
    if (approved) return { status: "allowed" };
    // Git changes and commands are never covered by auto-edit: the exact preview is always shown and approved.
    if (git) return this.#gitReviewed() ? { status: "allowed" } : { status: "needs-approval", why: "it changes the Git repository" };
    if (runs ? this.#commandsReviewed() : mode === "auto-edit" || this.#reviewed()) return { status: "allowed" };
    return { status: "needs-approval", why: runs ? "it runs a command" : "it modifies files" };
  }
}
