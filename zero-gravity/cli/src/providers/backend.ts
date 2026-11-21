import { fail, ProviderFailure, toProviderError } from "./errors";
import type { Secret } from "./secret";
import type { ChatMessage, ChatOptions, ConnectionResult, FetchLike, ModelList, StreamEvent } from "./types";

/** The single interface the chat engine depends on. */
export interface ChatBackend {
  readonly id: string;
  readonly displayName: string;
  readonly model: string | null;
  /** True if the adapter can stream. Non-streaming is still explicit (see ChatOptions.stream). */
  readonly supportsStreaming: boolean;
  chat(messages: readonly ChatMessage[], options?: ChatOptions): AsyncIterable<StreamEvent>;
  validateConnection(signal?: AbortSignal): Promise<ConnectionResult>;
  listModels(signal?: AbortSignal): Promise<ModelList>;
}

export interface AdapterDeps {
  fetch: FetchLike;
  /** Per-request header timeout in ms. */
  timeoutMs?: number;
}

/**
 * Enforces the completion contract on any inner event source:
 * - exactly one terminal event (`done` or `error`) is ever emitted;
 * - events after a terminal event are discarded;
 * - an inner stream that ends without a terminal event is reported as interrupted;
 * - thrown failures and aborts become normalized `error` events (never raw exceptions).
 */
export async function* guardStream(
  provider: string,
  signal: AbortSignal | undefined,
  secrets: readonly Secret[],
  inner: AsyncIterable<StreamEvent>,
): AsyncGenerator<StreamEvent> {
  let terminal = false;
  try {
    for await (const event of inner) {
      if (terminal) break;
      if (signal?.aborted) {
        terminal = true;
        yield { type: "error", error: toProviderError(provider, fail(provider, "cancelled"), secrets) };
        return;
      }
      if (event.type === "text" && event.text === "") continue;
      yield event;
      if (event.type === "done" || event.type === "error") {
        terminal = true;
        break;
      }
    }
    if (!terminal) {
      const code = signal?.aborted ? "cancelled" : "stream-interrupted";
      yield { type: "error", error: toProviderError(provider, fail(provider, code), secrets) };
    }
  } catch (err) {
    if (terminal) return;
    if (signal?.aborted) {
      yield { type: "error", error: toProviderError(provider, fail(provider, "cancelled"), secrets) };
      return;
    }
    // A raw (non-normalized) error escaping here means the body failed while being read, e.g. the connection dropped.
    const normalized =
      err instanceof ProviderFailure
        ? err
        : fail(provider, "stream-interrupted", { detail: err instanceof Error ? err.message : String(err), secrets });
    yield { type: "error", error: toProviderError(provider, normalized, secrets) };
  }
}

export function cancelBody(res: Response): void {
  try {
    void res.body?.cancel().catch(() => undefined);
  } catch {
    /* already closed */
  }
}
