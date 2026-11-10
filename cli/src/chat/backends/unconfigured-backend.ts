import {
  BackendUnavailableError,
  type BackendStatus,
  type ChatBackend,
  type ChatChunk,
} from "../chat-backend";

export const UNCONFIGURED_MESSAGE =
  "No AI provider is connected, so there is no reply to show. " +
  "AI provider integration will be configured in the next phase of development (Phase 3). " +
  "Your message was kept in this session's history only; nothing was sent anywhere.";

const NO_CHUNKS: readonly ChatChunk[] = [];

export interface UnconfiguredBackendOptions {
  /** Echoed from config so /status and /model can show what was selected. */
  provider?: string | null;
  model?: string | null;
}

/**
 * The only real backend in Phase 2. It never generates a reply and never
 * makes a network call: it always reports that no provider is connected.
 */
export class UnconfiguredBackend implements ChatBackend {
  readonly id = "unconfigured";
  readonly #provider: string | null;
  readonly #model: string | null;

  constructor(options: UnconfiguredBackendOptions = {}) {
    this.#provider = options.provider ?? null;
    this.#model = options.model ?? null;
  }

  status(): BackendStatus {
    return {
      id: this.id,
      label: "Not connected",
      ready: false,
      provider: this.#provider,
      model: this.#model,
      detail: "No AI provider is connected. Provider integration arrives in Phase 3.",
    };
  }

  async *send(): AsyncGenerator<ChatChunk, void, undefined> {
    yield* NO_CHUNKS; // never yields; keeps this a valid async generator
    throw new BackendUnavailableError(UNCONFIGURED_MESSAGE);
  }
}
