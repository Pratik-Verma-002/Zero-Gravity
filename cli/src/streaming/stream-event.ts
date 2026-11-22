import type { FinishReason, ProviderError, StreamEvent, TokenUsage } from "../providers/types";

/**
 * The provider-independent event stream the rest of the app consumes.
 * It carries data only; nothing here knows about terminals or colours.
 *
 * Reserved, never produced in Phase 4: `tool_call_*` (Phase 4 does not execute tools) and
 * `thinking_delta` (no supported provider exposes reasoning intended for the user, and hidden
 * reasoning is never surfaced).
 */
export type UnifiedStreamEvent =
  | { type: "stream_start"; provider: string; model: string | null; streaming: boolean }
  | { type: "text_delta"; text: string; index: number }
  | { type: "usage_update"; usage: TokenUsage; estimated: false }
  | { type: "stream_retry"; attempt: number; maxAttempts: number; delayMs: number; error: ProviderError }
  | { type: "stream_complete"; text: string; usage?: TokenUsage; finishReason?: FinishReason; durationMs: number; chunks: number; ignoredEvents: number; attempts: number }
  | { type: "stream_error"; error: ProviderError; partialText: string; attempts: number }
  | { type: "stream_cancelled"; partialText: string }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call_delta"; id: string; argumentsDelta: string }
  | { type: "tool_call_complete"; id: string };

export type UnifiedEventType = UnifiedStreamEvent["type"];

export const TERMINAL_EVENT_TYPES: readonly UnifiedEventType[] = ["stream_complete", "stream_error", "stream_cancelled"];

export function isTerminalEvent(event: UnifiedStreamEvent): boolean {
  return TERMINAL_EVENT_TYPES.includes(event.type);
}

const MAX_TOKEN_COUNT = 1_000_000_000;

function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_TOKEN_COUNT;
}

/**
 * Runtime validation of one provider-level event. Adapters are typed, but their input is untrusted
 * network data, so the engine re-checks the shape and drops anything malformed instead of trusting it.
 * Returns a cleaned event, or null if the event is invalid.
 */
export function validateProviderEvent(value: unknown): StreamEvent | null {
  if (typeof value !== "object" || value === null) return null;
  const e = value as Record<string, unknown>;
  switch (e["type"]) {
    case "text":
      return typeof e["text"] === "string" ? { type: "text", text: e["text"] } : null;
    case "usage": {
      const u = e["usage"];
      if (typeof u !== "object" || u === null) return null;
      const r = u as Record<string, unknown>;
      const usage: TokenUsage = {};
      for (const key of ["inputTokens", "outputTokens", "totalTokens"] as const) {
        const v = r[key];
        if (v === undefined) continue;
        if (!validCount(v)) return null;
        usage[key] = v;
      }
      return { type: "usage", usage };
    }
    case "error": {
      const err = e["error"];
      if (typeof err !== "object" || err === null) return null;
      const r = err as Record<string, unknown>;
      if (typeof r["code"] !== "string" || typeof r["message"] !== "string" || typeof r["provider"] !== "string" || typeof r["retryable"] !== "boolean") return null;
      return { type: "error", error: err as ProviderError };
    }
    case "done": {
      const fr = e["finishReason"];
      if (fr === undefined) return { type: "done" };
      if (fr === "stop" || fr === "length" || fr === "content-filter" || fr === "other") return { type: "done", finishReason: fr };
      return { type: "done" };
    }
    default:
      return null;
  }
}

/**
 * Enforces a legal event order: stream_start first, any number of text/usage/retry events, then exactly
 * one terminal event, then nothing. `accept` returns false for an event that must be dropped.
 */
export class EventOrder {
  #started = false;
  #terminal = false;

  get terminated(): boolean {
    return this.#terminal;
  }

  accept(event: UnifiedStreamEvent): boolean {
    if (this.#terminal) return false;
    if (event.type === "stream_start") {
      if (this.#started) return false;
      this.#started = true;
      return true;
    }
    if (!this.#started) return false;
    if (isTerminalEvent(event)) this.#terminal = true;
    return true;
  }
}
