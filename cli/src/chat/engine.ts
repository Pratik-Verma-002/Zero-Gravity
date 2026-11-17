import { toProviderError, fail } from "../providers/errors";
import type { ChatBackend } from "../providers/backend";
import type { ChatMessage, FinishReason, ProviderError, TokenUsage } from "../providers/types";

export type TurnResult =
  | { status: "complete"; text: string; usage?: TokenUsage; finishReason?: FinishReason }
  | { status: "failed"; error: ProviderError; partialText: string }
  | { status: "cancelled"; partialText: string };

export interface TurnOptions {
  signal: AbortSignal;
  stream: boolean;
  /** Called for each text chunk, in order, exactly once per chunk. */
  onText?: (text: string) => void;
  maxTokens?: number;
}

/**
 * Run one request/response turn and decide, strictly, whether it completed.
 *
 * A turn is "complete" ONLY if the backend emitted a `done` event. Anything
 * else (an error event, a thrown error, an abort, or a stream that simply
 * ends) is a failure or cancellation, and the text received so far is
 * returned as `partialText` for display only. Callers must never store it.
 */
export async function runTurn(backend: ChatBackend, messages: readonly ChatMessage[], options: TurnOptions): Promise<TurnResult> {
  let text = "";
  let usage: TokenUsage | undefined;
  const provider = backend.id;
  try {
    const events = backend.chat(messages, {
      signal: options.signal,
      stream: options.stream,
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    });
    for await (const event of events) {
      if (options.signal.aborted) return { status: "cancelled", partialText: text };
      switch (event.type) {
        case "text":
          if (event.text === "") break;
          text += event.text;
          options.onText?.(event.text);
          break;
        case "usage":
          usage = { ...usage, ...event.usage };
          break;
        case "error":
          if (event.error.code === "cancelled") return { status: "cancelled", partialText: text };
          return { status: "failed", error: event.error, partialText: text };
        case "done":
          return {
            status: "complete",
            text,
            ...(usage ? { usage } : {}),
            ...(event.finishReason ? { finishReason: event.finishReason } : {}),
          };
      }
    }
    if (options.signal.aborted) return { status: "cancelled", partialText: text };
    return { status: "failed", error: toProviderError(provider, fail(provider, "stream-interrupted")), partialText: text };
  } catch (err) {
    if (options.signal.aborted) return { status: "cancelled", partialText: text };
    return { status: "failed", error: toProviderError(provider, err), partialText: text };
  }
}
