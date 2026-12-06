export type ExecutionErrorCode =
  | "invalid-command"
  | "blocked"
  | "outside-workspace"
  | "no-workspace"
  | "not-found"
  | "permission"
  | "spawn-failed"
  | "shell-denied"
  | "unsupported-platform"
  | "too-many-processes"
  | "duplicate"
  | "not-approved"
  | "stale"
  | "denied"
  | "cancelled"
  | "unsafe-argument";

/** A user-safe failure. Messages never contain environment values or command output. */
export class ExecutionError extends Error {
  readonly code: ExecutionErrorCode;
  readonly hint: string | undefined;
  constructor(code: ExecutionErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "ExecutionError";
    this.code = code;
    this.hint = hint;
  }
}

export function describeError(err: unknown): string {
  if (err instanceof ExecutionError) return err.hint ? `${err.message} ${err.hint}` : err.message;
  return "The command could not be run.";
}
