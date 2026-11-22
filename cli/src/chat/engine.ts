import type { ChatBackend } from "../providers/backend";
import type { ChatMessage, FinishReason, ProviderError, TokenUsage } from "../providers/types";
import { streamResponse, type StreamRequest } from "../streaming/stream-engine";
import type { UnifiedStreamEvent } from "../streaming/stream-event";
import { DEFAULT_RETRY_POLICY } from "../streaming/stream-errors";

export type TurnResult =
  | { status: "complete"; text: string; usage?: TokenUsage; finishReason?: FinishReason; attempts: number }
  | { status: "failed"; error: ProviderError; partialText: string; attempts: number }
  | { status: "cancelled"; partialText: string };

export interface TurnOptions extends Omit<StreamRequest, "signal"> {
  signal: AbortSignal;
  /** Called for each text chunk, in order, exactly once per chunk. */
  onText?: (text: string) => void;
  /** Called for every unified event (start, retry notices, usage, terminal event). */
  onEvent?: (event: UnifiedStreamEvent) => void;
}

/**
 * Run one request/response turn and decide, strictly, whether it completed.
 *
 * A turn is "complete" ONLY if the stream engine reports `stream_complete`. Anything else (an error,
 * an abort, a stream that simply ends) is a failure or cancellation, and the text received so far is
 * returned as `partialText` for display only. Callers must never store it.
 *
 * Retries (transient failures before any text was shown) happen inside the engine and never produce
 * more than one result, so a retried turn cannot be recorded twice.
 */
export async function runTurn(backend: ChatBackend, messages: readonly ChatMessage[], options: TurnOptions): Promise<TurnResult> {
  const { onText, onEvent, ...request } = options;
  // Retry is opt-in at this level so callers that never asked for it keep Phase 3's single attempt.
  const retry = request.retry ?? { ...DEFAULT_RETRY_POLICY, maxAttempts: 1 };
  for await (const event of streamResponse(backend, messages, { ...request, retry })) {
    onEvent?.(event);
    switch (event.type) {
      case "text_delta":
        onText?.(event.text);
        break;
      case "stream_complete":
        return { status: "complete", text: event.text, ...(event.usage ? { usage: event.usage } : {}), ...(event.finishReason ? { finishReason: event.finishReason } : {}), attempts: event.attempts };
      case "stream_error":
        return { status: "failed", error: event.error, partialText: event.partialText, attempts: event.attempts };
      case "stream_cancelled":
        return { status: "cancelled", partialText: event.partialText };
      default:
        break;
    }
  }
  // Unreachable: the engine always ends with a terminal event.
  return { status: "cancelled", partialText: "" };
}
