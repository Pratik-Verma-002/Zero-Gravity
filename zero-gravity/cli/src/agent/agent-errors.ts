export type AgentErrorCode =
  | "disabled"
  | "no-provider"
  | "empty-request"
  | "task-active"
  | "no-task"
  | "invalid-state"
  | "unknown-step"
  | "context-too-large"
  | "analysis-failed"
  | "plan-failed"
  | "cancelled";

/** An agent-level problem with a message that is safe to show. It never contains conversation text. */
export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly hint: string | undefined;

  constructor(code: AgentErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "AgentError";
    this.code = code;
    this.hint = hint;
  }
}
