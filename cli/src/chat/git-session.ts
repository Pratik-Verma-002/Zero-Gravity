import type { ConflictExplainer } from "../agent/execution/git-proposer";
import type { GitManager } from "../git/git-manager";
import type { GitOperation } from "../git/git-operation";

/**
 * The state behind /git: the Git manager plus at most ONE change waiting for the user's decision.
 * Reading commands use the manager directly; changes are prepared here and applied only by /git approve.
 */
export class GitController {
  readonly manager: GitManager;
  readonly explainer: ConflictExplainer | null;
  pending: GitOperation | null = null;

  constructor(manager: GitManager, explainer: ConflictExplainer | null) {
    this.manager = manager;
    this.explainer = explainer;
  }

  /** Remember a prepared change; any change that was waiting before is dropped. */
  hold(op: GitOperation): GitOperation {
    if (this.pending) this.manager.discard(this.pending.id);
    this.pending = op;
    return op;
  }

  discard(): boolean {
    const had = this.pending;
    if (had) this.manager.discard(had.id);
    this.pending = null;
    return had !== null;
  }
}
