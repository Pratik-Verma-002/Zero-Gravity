/** An expected extension failure. `message` and `hint` are written for the user and never contain secrets. */
export type ExtensionErrorCode =
  | "invalid-manifest"
  | "invalid-yaml"
  | "not-found"
  | "duplicate"
  | "incompatible"
  | "missing-dependency"
  | "dependency-cycle"
  | "disabled"
  | "not-approved"
  | "unsafe-path"
  | "too-large"
  | "unsupported-source"
  | "install-failed"
  | "plugin-failed"
  | "permission-denied"
  | "limit-reached"
  | "invalid-state"
  | "storage";

export class ExtensionError extends Error {
  readonly code: ExtensionErrorCode;
  readonly hint: string | undefined;
  constructor(code: ExtensionErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "ExtensionError";
    this.code = code;
    this.hint = hint;
  }
}

export function describeExtensionError(e: unknown): string {
  if (e instanceof ExtensionError) return e.hint ? `${e.message} ${e.hint}` : e.message;
  return e instanceof Error ? e.message : "Unexpected extension error.";
}
