import { redactSecrets } from "./redact";

/** Expected, user-facing failure. Message must be safe to print. */
export class ZgError extends Error {
  readonly exitCode: number;
  readonly hint?: string;

  constructor(message: string, options: { exitCode?: number; hint?: string } = {}) {
    super(message);
    this.name = "ZgError";
    this.exitCode = options.exitCode ?? 1;
    if (options.hint !== undefined) this.hint = options.hint;
  }
}

export interface FormattedError {
  text: string;
  exitCode: number;
}

/** Turn any thrown value into safe printable text. Secrets are redacted. */
export function formatError(err: unknown, debug = false): FormattedError {
  if (err instanceof ZgError) {
    const hint = err.hint ? `\n  hint: ${err.hint}` : "";
    return { text: redactSecrets(`error: ${err.message}${hint}`), exitCode: err.exitCode };
  }
  const message = err instanceof Error ? err.message : String(err);
  const stack = debug && err instanceof Error && err.stack ? `\n${err.stack}` : "";
  const note = debug ? "" : "\n  hint: re-run with --debug for a stack trace";
  return { text: redactSecrets(`unexpected error: ${message}${stack}${note}`), exitCode: 1 };
}
