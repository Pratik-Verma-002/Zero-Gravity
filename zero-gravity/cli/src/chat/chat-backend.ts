import type { Message } from "./message";

/** What the UI needs to know about a backend. Contains no credentials. */
export interface BackendStatus {
  /** Stable machine id, e.g. "unconfigured". */
  id: string;
  /** Human-readable name. */
  label: string;
  /** True only when the backend can actually produce replies. */
  ready: boolean;
  /** Provider the user selected in config, if any. */
  provider: string | null;
  /** Model the user selected in config, if any. */
  model: string | null;
  /** One-line explanation of the current state. */
  detail: string;
}

export interface ChatRequest {
  /** Snapshot of the conversation, ending with the newest user message. */
  messages: readonly Message[];
  /** Aborted when the user cancels (Ctrl+C) or the chat closes. */
  signal: AbortSignal;
}

/**
 * A piece of reply text. Backends yield chunks so Phase 3 can stream real
 * responses without changing this interface; today's loop simply collects them.
 */
export interface ChatChunk {
  text: string;
}

export interface ChatBackend {
  readonly id: string;
  status(): BackendStatus;
  /**
   * Produce a reply as a stream of chunks. Implementations must stop promptly
   * when `request.signal` aborts, and throw `BackendUnavailableError` when
   * they cannot answer because nothing is configured.
   */
  send(request: ChatRequest): AsyncIterable<ChatChunk>;
}

/** The backend cannot answer by design (for example, no provider is connected). Message is user-safe. */
export class BackendUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackendUnavailableError";
  }
}

/** Thrown by backends when a request was cancelled. */
export class ChatAbortError extends Error {
  constructor(message = "request cancelled") {
    super(message);
    this.name = "AbortError";
  }
}

/** True for our own abort error and for platform AbortErrors (fetch, DOMException). */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}
