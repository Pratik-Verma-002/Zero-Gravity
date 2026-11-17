import { redactKnown, type Secret } from "./secret";
import type { ProviderError, ProviderErrorCode } from "./types";

/** Thrown inside providers; always carries a normalized, safe error. */
export class ProviderFailure extends Error {
  readonly error: ProviderError;

  constructor(error: ProviderError) {
    super(error.message);
    this.name = "ProviderFailure";
    this.error = error;
  }
}

export interface ErrorContext {
  /** Name of the environment variable that supplies the key (never its value). */
  envVar?: string;
  endpoint?: string;
  status?: number;
  retryAfterSeconds?: number;
  /** Text the provider returned. Redacted and truncated before use. */
  detail?: string;
  secrets?: readonly Secret[];
  /** Override the default message. */
  message?: string;
  /** Override the default hint. */
  hint?: string;
}

const MAX_DETAIL = 300;

const RETRYABLE: ReadonlySet<ProviderErrorCode> = new Set([
  "rate-limited",
  "service-unavailable",
  "network-unavailable",
  "timeout",
  "server-unavailable",
]);

function defaults(code: ProviderErrorCode, ctx: ErrorContext): { message: string; hint?: string } {
  const env = ctx.envVar ?? "the API key environment variable";
  switch (code) {
    case "not-configured":
      return { message: "No AI provider is configured.", hint: "Run `zg provider` (or /provider here) to choose one." };
    case "missing-credentials":
      return { message: "No API key was found.", hint: `Set ${env} in your environment, then restart zg. Run \`zg auth status\` for instructions.` };
    case "invalid-credentials-format":
      return {
        message: `${env} contains characters that are not valid in an API key.`,
        hint: "Remove stray quotes, spaces or line breaks from the value and try again.",
      };
    case "auth-failed":
      return { message: "Authentication failed.", hint: `Check ${env} and try again.` };
    case "permission-denied":
      return { message: "The API key does not have permission for this request.", hint: "Check the key's permissions and that your account can use this model." };
    case "rate-limited":
      return {
        message: "Rate limit or quota reached.",
        hint: ctx.retryAfterSeconds ? `Wait about ${ctx.retryAfterSeconds}s and try again. Also check your plan and billing.` : "Wait a moment and try again. Also check your plan and billing.",
      };
    case "network-unavailable":
      return { message: "Could not reach the provider.", hint: "Check your internet connection (and proxy settings) and try again." };
    case "dns-failure":
      return { message: "The provider's hostname could not be resolved.", hint: "Check your network and DNS settings, and the endpoint URL if you set one." };
    case "timeout":
      return { message: "The request timed out.", hint: "Check your connection and try again." };
    case "service-unavailable":
      return { message: "The provider reported a temporary service problem.", hint: "Try again shortly. Check the provider's status page if it persists." };
    case "server-unavailable":
      return {
        message: "Could not connect to the local server.",
        hint: `Start it (for Ollama: run \`ollama serve\` or open the Ollama app; install it from ollama.com if needed; zg never installs software). Endpoint: ${ctx.endpoint ?? "unknown"}.`,
      };
    case "invalid-model":
      return { message: "The model was not found or is not available to this account.", hint: "Use /models (or `zg models`) to see choices, then /model <id> to change it." };
    case "unsupported":
      return { message: "That is not supported by this provider or endpoint." };
    case "context-length-exceeded":
      return {
        message: "The conversation is too long for this model's context window.",
        hint: "Nothing was removed. Use /clear to start a fresh conversation, or pick a model with a larger context.",
      };
    case "malformed-response":
      return { message: "The provider returned a response zg could not understand.", hint: "The endpoint may not be fully compatible. Try again, or check the endpoint documentation." };
    case "stream-interrupted":
      return { message: "The response stream ended before it was complete.", hint: "The partial text was not saved to history. Try again." };
    case "cancelled":
      return { message: "Request cancelled." };
    case "endpoint-error":
      return { message: "The endpoint returned an error.", hint: "Check the endpoint URL and that it is OpenAI-compatible." };
    case "invalid-request":
      return { message: "The provider rejected the request.", hint: "Run with --debug for more detail, or check the model name." };
    case "unknown":
      return { message: "An unexpected provider error occurred." };
  }
}

/** Build a normalized error. Any text from the provider is redacted and truncated. */
export function providerError(provider: string, code: ProviderErrorCode, ctx: ErrorContext = {}): ProviderError {
  const base = defaults(code, ctx);
  const error: ProviderError = {
    code,
    provider,
    message: ctx.message ?? base.message,
    retryable: RETRYABLE.has(code),
  };
  const hint = ctx.hint ?? base.hint;
  if (hint !== undefined) error.hint = hint;
  if (ctx.status !== undefined) error.status = ctx.status;
  if (ctx.retryAfterSeconds !== undefined) error.retryAfterSeconds = ctx.retryAfterSeconds;
  if (ctx.detail) {
    const cleaned = redactKnown(ctx.detail, ctx.secrets).replace(/\s+/g, " ").trim();
    if (cleaned) error.detail = cleaned.length > MAX_DETAIL ? `${cleaned.slice(0, MAX_DETAIL - 3)}...` : cleaned;
  }
  return error;
}

export function fail(provider: string, code: ProviderErrorCode, ctx: ErrorContext = {}): ProviderFailure {
  return new ProviderFailure(providerError(provider, code, ctx));
}

/** Convert anything thrown into a normalized error without leaking internals. */
export function toProviderError(provider: string, err: unknown, secrets: readonly Secret[] = []): ProviderError {
  if (err instanceof ProviderFailure) return err.error;
  if (err instanceof Error && err.name === "AbortError") return providerError(provider, "cancelled");
  const message = err instanceof Error ? err.message : String(err);
  return providerError(provider, "unknown", { detail: message, secrets });
}
