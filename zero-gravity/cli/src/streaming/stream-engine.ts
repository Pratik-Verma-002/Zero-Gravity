import type { ChatBackend } from "../providers/backend";
import type { ChatMessage, FinishReason, ProviderError, StreamEvent, TokenUsage } from "../providers/types";
import { canRetry, DEFAULT_RETRY_POLICY, idleTimeoutError, interruptedError, malformedStreamError, retryDelayMs, type RetryPolicy } from "./stream-errors";
import { EventOrder, validateProviderEvent, type UnifiedStreamEvent } from "./stream-event";
import { StreamController } from "./stream-controller";

export interface StreamRequest {
  signal?: AbortSignal;
  /** Ask the provider for an incremental stream. False requests one complete response. */
  stream: boolean;
  maxTokens?: number;
  /** Abort and report a timeout when no event arrives for this long (includes waiting for the first byte). 0 disables. */
  idleTimeoutMs?: number;
  retry?: RetryPolicy;
  /** Test seams. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

/** More than this many malformed events in one attempt means the endpoint is not speaking the protocol. */
export const MAX_IGNORED_EVENTS = 20;

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

type AttemptOutcome =
  | { kind: "complete"; finishReason?: FinishReason }
  | { kind: "error"; error: ProviderError }
  | { kind: "cancelled" };

/**
 * Turn one backend's provider events into the unified stream, with:
 * - strict ordering (stream_start, deltas, exactly one terminal event);
 * - validation of every provider event (malformed ones are dropped and counted);
 * - an idle timeout and cancellation that work even if the backend ignores its AbortSignal;
 * - bounded retry of transient failures, only while no text has been shown.
 *
 * The generator never throws. Abandoning it early (break/return) cancels the request and frees resources.
 */
export async function* streamResponse(backend: ChatBackend, messages: readonly ChatMessage[], request: StreamRequest): AsyncGenerator<UnifiedStreamEvent> {
  const policy = request.retry ?? DEFAULT_RETRY_POLICY;
  const now = request.now ?? Date.now;
  const sleep = request.sleep ?? abortableSleep;
  const idleMs = request.idleTimeoutMs ?? 0;
  const order = new EventOrder();
  const started = now();

  const emit = function* (event: UnifiedStreamEvent): Generator<UnifiedStreamEvent> {
    if (order.accept(event)) yield event;
  };

  yield* emit({ type: "stream_start", provider: backend.id, model: backend.model, streaming: request.stream });

  let text = "";
  let chunks = 0;
  let ignored = 0;
  let usage: TokenUsage | undefined;

  const outer = request.signal;
  for (let attempt = 1; ; attempt += 1) {
    // One controller per attempt: an idle timeout aborts only that attempt, so a retry starts clean.
    const controller = new StreamController(outer);
    try {
      let outcome: AttemptOutcome = { kind: "error", error: interruptedError(backend.id) };
      let iterator: AsyncIterator<StreamEvent> | undefined;
      let ignoredThisAttempt = 0;
      try {
        if (controller.signal.aborted) {
          outcome = { kind: "cancelled" };
        } else {
          iterator = backend
            .chat(messages, {
              signal: controller.signal,
              stream: request.stream,
              ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
            })
            [Symbol.asyncIterator]();
          controller.touch(idleMs);
          read: for (;;) {
            const next = await Promise.race([iterator.next(), controller.aborted]);
            if (typeof next === "string") {
              outcome = next === "timed-out" ? { kind: "error", error: idleTimeoutError(backend.id, Math.round(idleMs / 1000)) } : { kind: "cancelled" };
              break;
            }
            if (next.done) break; // ended without a terminal event: stays "interrupted"
            controller.touch(idleMs);
            const event = validateProviderEvent(next.value);
            if (event === null) {
              ignored += 1;
              ignoredThisAttempt += 1;
              if (ignoredThisAttempt > MAX_IGNORED_EVENTS) {
                outcome = { kind: "error", error: malformedStreamError(backend.id, `more than ${MAX_IGNORED_EVENTS} unrecognised events`) };
                break;
              }
              continue;
            }
            switch (event.type) {
              case "text":
                if (event.text === "") break;
                yield* emit({ type: "text_delta", text: event.text, index: chunks });
                text += event.text;
                chunks += 1;
                break;
              case "usage":
                usage = { ...usage, ...event.usage };
                yield* emit({ type: "usage_update", usage: { ...usage }, estimated: false });
                break;
              case "error":
                outcome = event.error.code === "cancelled" ? { kind: "cancelled" } : { kind: "error", error: event.error };
                break read;
              case "done":
                outcome = { kind: "complete", ...(event.finishReason ? { finishReason: event.finishReason } : {}) };
                break read;
            }
          }
        }
      } catch (err) {
        // The generator contract is "never throws"; anything that escapes a backend is reported, redacted by type.
        outcome = outer?.aborted
          ? { kind: "cancelled" }
          : { kind: "error", error: { ...interruptedError(backend.id), detail: err instanceof Error ? err.name : "error" } };
      } finally {
        // Do not await: a generator suspended on a hung read would never settle.
        void iterator?.return?.().catch(() => undefined);
      }

      if (outcome.kind === "complete") {
        yield* emit({
          type: "stream_complete",
          text,
          ...(usage ? { usage } : {}),
          ...(outcome.finishReason ? { finishReason: outcome.finishReason } : {}),
          durationMs: Math.max(0, now() - started),
          chunks,
          ignoredEvents: ignored,
          attempts: attempt,
        });
        return;
      }
      if (outcome.kind === "cancelled" || outer?.aborted) {
        yield* emit({ type: "stream_cancelled", partialText: text });
        return;
      }
      if (canRetry(outcome.error, chunks > 0, attempt, policy)) {
        const delayMs = retryDelayMs(outcome.error, attempt, policy, request.random);
        yield* emit({ type: "stream_retry", attempt: attempt + 1, maxAttempts: policy.maxAttempts, delayMs, error: outcome.error });
        await sleep(delayMs, outer ?? new AbortController().signal);
        if (outer?.aborted) {
          yield* emit({ type: "stream_cancelled", partialText: text });
          return;
        }
        continue;
      }
      yield* emit({ type: "stream_error", error: outcome.error, partialText: text, attempts: attempt });
      return;
    } finally {
      controller.dispose();
    }
  }
}
