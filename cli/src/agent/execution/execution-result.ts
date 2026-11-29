import type { ProviderError } from "../../providers/types";
import { redactSecrets } from "../../utils/redact";
import { sanitizeForDisplay } from "../../utils/text";
import type { SafeError, StepResult } from "../agent-types";

export const MAX_RESULT_CHARS = 8_000;

export type StepOutcome =
  | { status: "completed"; result: StepResult }
  | { status: "failed"; error: SafeError }
  /** The run was aborted (pause/cancel); the step did not finish and may be run again. */
  | { status: "aborted" }
  /** The step needs something this version cannot do. Not an error in the step itself. */
  | { status: "unavailable"; reason: string }
  /** Changes were prepared and are waiting for the user's approval. Nothing has been applied. */
  | { status: "review"; preview: string; needsConfirm: boolean; kind?: "changes" | "command" | "git" | "mcp" };

/** Make untrusted text safe to store and show: control characters removed, secrets redacted, size bounded. */
export function boundText(raw: string, max = MAX_RESULT_CHARS): { text: string; truncated: boolean } {
  const clean = redactSecrets(sanitizeForDisplay(raw)).trim();
  if (clean.length <= max) return { text: clean, truncated: false };
  return { text: `${clean.slice(0, max)}\n[truncated]`, truncated: true };
}

export function textResult(raw: string, kind: StepResult["kind"] = "text"): StepResult {
  const { text, truncated } = boundText(raw);
  return { kind, summary: text, truncated };
}

/** A short failure description with no provider bodies, keys or message text. */
export function safeError(code: string, message: string): SafeError {
  return { code, message: boundText(message, 400).text.replace(/\s+/g, " ") };
}

export function providerSafeError(error: ProviderError): SafeError {
  const parts = [error.message, error.hint].filter((p): p is string => !!p);
  return safeError(error.code, parts.join(" "));
}
