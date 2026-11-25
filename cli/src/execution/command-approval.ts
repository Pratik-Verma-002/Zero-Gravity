/**
 * Proof that the USER approved one specific prepared command. The constructor is private and `grant` is
 * called only by the code paths that handle the user's own typed approval (/exec approve and
 * /task approve-step). Nothing a model returns can reach it, and the engine refuses to run a command
 * whose proposal id does not match.
 */
export class ApprovedCommand {
  readonly proposalId: string;
  /** The stronger confirmation was given (high risk, shell mode). */
  readonly confirmed: boolean;
  private constructor(proposalId: string, confirmed: boolean) {
    this.proposalId = proposalId;
    this.confirmed = confirmed;
  }
  static grant(proposalId: string, confirmed: boolean): ApprovedCommand {
    return new ApprovedCommand(proposalId, confirmed);
  }
}
