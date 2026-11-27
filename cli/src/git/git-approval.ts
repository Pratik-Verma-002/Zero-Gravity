/**
 * Proof that the USER approved one specific prepared Git operation. The constructor is private and `grant`
 * is called only where the user's own typed approval is handled (/git approve and /task approve-step).
 * Nothing a model returns can reach it.
 */
export class GitApproval {
  readonly operationId: string;
  private constructor(operationId: string) {
    this.operationId = operationId;
  }
  static grant(operationId: string): GitApproval {
    return new GitApproval(operationId);
  }
}
