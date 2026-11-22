import { fail } from "../providers/errors";
import type { ProviderError } from "../providers/types";
import { providerError } from "../providers/errors";

export interface RetryPolicy {
  /** Total attempts including the first one. 1 disables retries. */
  maxAttempts: number;
  baseDelayMs: number;
  /** Upper bound for one wait. A longer Retry-After is not waited out; the error is shown instead. */
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 30_000 };

/** The model produced nothing for `seconds`. */
export function idleTimeoutError(provider: string, seconds: number): ProviderError {
  return providerError(provider, "timeout", {
    message: `No data was received from the provider for ${seconds}s.`,
    hint: "Check your connection, or raise network.requestTimeoutSeconds for slow or local models.",
  });
}

export function malformedStreamError(provider: string, detail: string): ProviderError {
  return providerError(provider, "malformed-response", { detail });
}

export function interruptedError(provider: string): ProviderError {
  return fail(provider, "stream-interrupted").error;
}

/**
 * Whether a failed attempt may be retried. Only transient failures qualify, and only when no text was
 * shown yet: replaying a partially shown answer could duplicate output. Chat requests have no side
 * effects, so retrying them is idempotent; tool actions are never run by the stream engine.
 */
export function canRetry(error: ProviderError, textEmitted: boolean, attempt: number, policy: RetryPolicy): boolean {
  if (textEmitted || !error.retryable) return false;
  if (attempt >= policy.maxAttempts) return false;
  if (error.retryAfterSeconds !== undefined && error.retryAfterSeconds * 1000 > policy.maxDelayMs) return false;
  return true;
}

/** Exponential backoff, honouring Retry-After, capped. `random` in [0,1) adds up to ±20% jitter. */
export function retryDelayMs(error: ProviderError, attempt: number, policy: RetryPolicy, random: () => number = Math.random): number {
  if (error.retryAfterSeconds !== undefined) return Math.min(policy.maxDelayMs, Math.max(0, Math.round(error.retryAfterSeconds * 1000)));
  const base = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.round(base * (0.8 + 0.4 * random()));
}
