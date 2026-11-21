import type { ChatBackend } from "../../providers/backend";
import { providerError } from "../../providers/errors";
import type { ChatMessage, ChatOptions, ConnectionResult, ModelList, ProviderError, StreamEvent, TokenUsage } from "../../providers/types";

export interface MockRequest {
  messages: ChatMessage[];
  options: ChatOptions;
}

export interface MockBackendOptions {
  id?: string;
  displayName?: string;
  model?: string | null;
  /** Fixed replies used in order (the last one repeats), or a function of the request. */
  replies?: readonly string[] | ((request: MockRequest, callNumber: number) => string);
  /** Split replies into chunks of this many characters (default: whole reply as one chunk). */
  chunkSize?: number;
  /** Emit this error event after `failAfterChunks` text chunks (default 0). */
  failWith?: ProviderError;
  failAfterChunks?: number;
  /** End the stream after N chunks WITHOUT a done event (simulates a dropped connection). */
  interruptAfterChunks?: number;
  /** After N chunks, wait forever (until aborted). Lets tests cancel mid-stream. */
  stallAfterChunks?: number;
  usage?: TokenUsage;
  /** When set, the request waits for this promise (or an abort) before replying. */
  gate?: Promise<void>;
  connection?: ConnectionResult;
}

/**
 * Deterministic backend for automated tests. It is NOT an AI: replies are
 * scripted by the test. It is never wired into the shipped CLI.
 */
export class MockBackend implements ChatBackend {
  readonly id: string;
  readonly displayName: string;
  readonly model: string | null;
  readonly supportsStreaming = true;
  /** Every request received, in order. */
  readonly requests: MockRequest[] = [];
  readonly #options: MockBackendOptions;

  constructor(options: MockBackendOptions = {}) {
    this.#options = options;
    this.id = options.id ?? "mock";
    this.displayName = options.displayName ?? "Mock provider";
    this.model = options.model === undefined ? "mock-1" : options.model;
  }

  async *chat(messages: readonly ChatMessage[], options: ChatOptions = {}): AsyncGenerator<StreamEvent> {
    const request: MockRequest = { messages: messages.map((m) => ({ ...m })), options };
    this.requests.push(request);
    const call = this.requests.length;
    const o = this.#options;
    const signal = options.signal;

    if (o.gate) {
      await new Promise<void>((resolve) => {
        void o.gate!.then(resolve);
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    if (signal?.aborted) {
      yield { type: "error", error: providerError(this.id, "cancelled") };
      return;
    }

    let reply: string;
    if (typeof o.replies === "function") reply = o.replies(request, call);
    else {
      const list = o.replies ?? ["mock reply"];
      reply = list[Math.min(call - 1, list.length - 1)] ?? "";
    }
    const size = o.chunkSize && o.chunkSize > 0 ? o.chunkSize : Math.max(1, reply.length);
    const chunks: string[] = [];
    for (let i = 0; i < reply.length; i += size) chunks.push(reply.slice(i, i + size));

    let sent = 0;
    for (const chunk of chunks) {
      if (o.failWith && sent === (o.failAfterChunks ?? 0)) {
        yield { type: "error", error: o.failWith };
        return;
      }
      if (o.interruptAfterChunks !== undefined && sent === o.interruptAfterChunks) return;
      if (o.stallAfterChunks !== undefined && sent === o.stallAfterChunks) {
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      if (signal?.aborted) {
        yield { type: "error", error: providerError(this.id, "cancelled") };
        return;
      }
      yield { type: "text", text: chunk };
      sent += 1;
      await Promise.resolve();
    }
    if (o.failWith && sent <= (o.failAfterChunks ?? 0)) {
      yield { type: "error", error: o.failWith };
      return;
    }
    if (o.interruptAfterChunks !== undefined && sent >= o.interruptAfterChunks) return;
    if (o.usage) yield { type: "usage", usage: o.usage };
    yield { type: "done", finishReason: "stop" };
  }

  async validateConnection(): Promise<ConnectionResult> {
    return this.#options.connection ?? { state: "connected", detail: "mock connection", modelVerified: true };
  }

  async listModels(): Promise<ModelList> {
    return { source: "known", models: [{ id: "mock-1" }], note: "mock" };
  }
}
