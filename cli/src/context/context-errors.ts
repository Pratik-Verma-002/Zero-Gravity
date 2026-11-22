export type ContextErrorCode =
  | "invalid-sequence"
  | "empty-message"
  | "too-large"
  | "nothing-to-compact"
  | "compaction-disabled"
  | "compaction-failed"
  | "no-provider";

/** A problem with the conversation context. `message` is safe to show: it never contains message text. */
export class ContextError extends Error {
  readonly code: ContextErrorCode;
  readonly hint: string | undefined;

  constructor(code: ContextErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "ContextError";
    this.code = code;
    this.hint = hint;
  }
}
