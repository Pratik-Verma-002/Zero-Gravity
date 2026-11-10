import {
  ChatAbortError,
  type BackendStatus,
  type ChatBackend,
  type ChatChunk,
  type ChatRequest,
} from "../chat-backend";

export interface MockBackendOptions {
  /** Fixed replies used in order (the last one repeats), or a function of the request. */
  replies?: readonly string[] | ((request: ChatRequest, callNumber: number) => string);
  /** Split replies into chunks of this many characters (default: whole reply as one chunk). */
  chunkSize?: number;
  /** Throw this error instead of replying. */
  failWith?: Error;
  /** When set, the request waits for this promise (or an abort) before replying. */
  gate?: Promise<void>;
}

/**
 * Deterministic backend for automated tests. It is NOT an AI: replies are
 * scripted by the test. It is never wired into the shipped CLI.
 */
export class MockBackend implements ChatBackend {
  readonly id = "mock";
  /** Every request received, in order. */
  readonly requests: ChatRequest[] = [];
  readonly #options: MockBackendOptions;

  constructor(options: MockBackendOptions = {}) {
    this.#options = options;
  }

  status(): BackendStatus {
    return {
      id: this.id,
      label: "Mock backend (tests only)",
      ready: true,
      provider: "mock",
      model: "mock-model",
      detail: "Scripted replies for automated tests.",
    };
  }

  async *send(request: ChatRequest): AsyncGenerator<ChatChunk, void, undefined> {
    this.requests.push(request);
    const callNumber = this.requests.length;

    if (this.#options.gate) await waitOrAbort(this.#options.gate, request.signal);
    if (request.signal.aborted) throw new ChatAbortError();
    if (this.#options.failWith) throw this.#options.failWith;

    const text = this.#replyFor(request, callNumber);
    const size = this.#options.chunkSize;
    const chunks = size && size > 0 ? splitEvery(text, size) : [text];
    for (const chunk of chunks) {
      if (request.signal.aborted) throw new ChatAbortError();
      yield { text: chunk };
    }
  }

  #replyFor(request: ChatRequest, callNumber: number): string {
    const { replies } = this.#options;
    if (typeof replies === "function") return replies(request, callNumber);
    if (replies && replies.length > 0) return replies[Math.min(callNumber, replies.length) - 1] ?? "";
    const last = request.messages[request.messages.length - 1];
    return `Mock reply ${callNumber} to: ${last?.content ?? ""}`;
  }
}

function splitEvery(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

function waitOrAbort(gate: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new ChatAbortError());
      return;
    }
    signal.addEventListener("abort", () => reject(new ChatAbortError()), { once: true });
    gate.then(resolve, reject);
  });
}
