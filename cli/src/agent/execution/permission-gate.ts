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
 * Commands ALWAYS need per-step approval, in every mode. Protected or unsafe target paths are always denied.
 */
export class PermissionGate {
  readonly #mode: () => ApprovalMode;
  readonly #reviewed: () => boolean;

  /**
   * `changesAreReviewed`: the tool layer shows the exact diff and asks before applying anything, so a
   * file-modifying step may start (it only PREPARES changes) without a blind pre-approval. Commands
   * are never covered by this and always need their own approval.
   */
  constructor(mode: () => ApprovalMode, changesAreReviewed: () => boolean = () => false) {
    this.#mode = mode;
    this.#reviewed = changesAreReviewed;
  }

  check(step: Pick<PlanStep, "capabilities" | "targets">, approved: boolean): PermissionDecision {
    for (const t of step.targets) {
      const problem = checkTargetPath(t);
      if (problem) return { status: "denied", reason: `a target path is not allowed (${problem})` };
    }
    if (!stepNeedsApproval(step)) return { status: "allowed" };
    const mode = this.#mode();
    if (mode === "read-only") return { status: "denied", reason: "your approval mode is read-only, which does not allow changing files or running commands" };
    const runs = step.capabilities.includes("run-command");
    if (approved) return { status: "allowed" };
    if (!runs && (mode === "auto-edit" || this.#reviewed())) return { status: "allowed" };
    return { status: "needs-approval", why: runs ? "it runs a command" : "it modifies files" };
  }
}
