/**
 * Normalized types shared by every provider. Application code (chat loop,
 * commands, UI) depends only on these, never on a provider's wire format.
 */

export const BUILTIN_PROVIDER_IDS = ["openrouter", "groq", "openai", "anthropic", "gemini", "ollama", "openai-compatible"] as const;
export type BuiltinProviderId = (typeof BUILTIN_PROVIDER_IDS)[number];

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatOptions {
  /** Abort to cancel the request, including a stream in progress. */
  signal?: AbortSignal;
  /** Ask for a streamed response (default true). Backends fall back explicitly if unsupported. */
  stream?: boolean;
  /** Upper bound on generated tokens. Providers apply their own default when omitted. */
  maxTokens?: number;
}

/** Token counts exactly as the provider reported them. Fields are absent when not reported. */
export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export type ProviderErrorCode =
  | "not-configured"
  | "missing-credentials"
  | "invalid-credentials-format"
  | "auth-failed"
  | "permission-denied"
  | "rate-limited"
  | "network-unavailable"
  | "dns-failure"
  | "timeout"
  | "service-unavailable"
  | "server-unavailable"
  | "invalid-model"
  | "unsupported"
  | "context-length-exceeded"
  | "malformed-response"
  | "stream-interrupted"
  | "cancelled"
  | "endpoint-error"
  | "invalid-request"
  | "unknown";

/** A structured, user-safe error. `message`, `detail` and `hint` never contain credentials. */
export interface ProviderError {
  code: ProviderErrorCode;
  /** Provider id, e.g. "openai". */
  provider: string;
  /** What went wrong, in one sentence. */
  message: string;
  /** What the user can do about it. */
  hint?: string;
  /** Redacted, truncated text the provider itself returned. */
  detail?: string;
  status?: number;
  retryable: boolean;
  retryAfterSeconds?: number;
}

export type FinishReason = "stop" | "length" | "content-filter" | "other";

/**
 * The normalized stream. A response is complete ONLY if a `done` event arrives.
 * A stream that ends without `done` or `error` is treated as interrupted.
 * Hidden reasoning from providers is deliberately not represented.
 */
export type StreamEvent =
  | { type: "text"; text: string }
  | { type: "usage"; usage: TokenUsage }
  | { type: "error"; error: ProviderError }
  | { type: "done"; finishReason?: FinishReason };

export type ConnectionState = "unconfigured" | "missing-credentials" | "unverified" | "connected" | "failed";

export interface ConnectionResult {
  /** "connected": the provider answered an authenticated request. "unverified": reachable but not conclusive. */
  state: "connected" | "unverified" | "failed";
  detail: string;
  /** True/false if the provider's model list was checked for the selected model; null if it could not be checked. */
  modelVerified: boolean | null;
  error?: ProviderError;
  latencyMs?: number;
}

/** Where a model list came from. Never mix these up in the UI. */
export type ModelSource = "known" | "live" | "local";

export interface ModelInfo {
  id: string;
}

export interface ModelList {
  source: ModelSource;
  models: ModelInfo[];
  /** Plain-language caveat shown with the list. */
  note: string;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
