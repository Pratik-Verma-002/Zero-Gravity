import type { AdapterDeps, ChatBackend } from "../backend";
import { guardStream } from "../backend";
import { fail, toProviderError } from "../errors";
import { parseJsonSafe, readLimitedText, send, type HttpContext } from "../http";
import { completions } from "../openai-protocol";
import type { Secret } from "../secret";
import type { ChatMessage, ChatOptions, ConnectionResult, ModelList, StreamEvent } from "../types";

export interface OpenAICompatibleOptions extends AdapterDeps {
  model: string;
  /** Validated base URL, e.g. https://api.example.com/v1 (chat is POSTed to <base>/chat/completions). */
  endpoint: string;
  displayName?: string;
  /** Provider id used in errors and status; presets such as OpenRouter and Groq set their own. */
  id?: string;
  /** Key from the user-named env var. Sent ONLY to `endpoint`. */
  secret: Secret | null;
  envVar: string | null;
  /** Whether the server needs a key at all (local servers often do not). */
  authRequired: boolean;
}

export class OpenAICompatibleBackend implements ChatBackend {
  readonly id: string;
  readonly displayName: string;
  readonly supportsStreaming = true;
  readonly model: string;
  readonly #o: OpenAICompatibleOptions;

  constructor(options: OpenAICompatibleOptions) {
    this.#o = options;
    this.id = options.id ?? "openai-compatible";
    this.model = options.model;
    this.displayName = options.displayName ?? "Custom endpoint";
  }

  #http(extra: Partial<HttpContext> = {}): HttpContext {
    const secrets = this.#o.secret ? [this.#o.secret] : [];
    return { provider: this.id, fetch: this.#o.fetch, secrets, endpoint: this.#o.endpoint, ...(this.#o.envVar ? { envVar: this.#o.envVar } : {}), ...(this.#o.timeoutMs ? { timeoutMs: this.#o.timeoutMs } : {}), ...extra };
  }

  #headers(): Record<string, string> {
    if (this.#o.secret) return { authorization: `Bearer ${this.#o.secret.reveal()}` };
    if (this.#o.authRequired) throw fail(this.id, "missing-credentials", { ...(this.#o.envVar ? { envVar: this.#o.envVar } : {}) });
    return {};
  }

  chat(messages: readonly ChatMessage[], options: ChatOptions = {}): AsyncIterable<StreamEvent> {
    return guardStream(this.id, options.signal, this.#http().secrets, this.#stream(messages, options));
  }

  async *#stream(messages: readonly ChatMessage[], options: ChatOptions): AsyncGenerator<StreamEvent> {
    yield* completions({
      http: this.#http({ notFoundCode: "endpoint-error" }),
      url: `${this.#o.endpoint}/chat/completions`,
      headers: this.#headers(),
      model: this.model,
      messages,
      stream: options.stream !== false,
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      maxTokensField: "max_tokens",
      requireDoneSentinel: false,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  }

  async #fetchModels(signal?: AbortSignal): Promise<string[]> {
    const res = await send(this.#http({ notFoundCode: "unsupported" }), `${this.#o.endpoint}/models`, { method: "GET", headers: this.#headers() }, signal);
    const json = parseJsonSafe(await readLimitedText(res, 2_000_000)) as { data?: unknown } | undefined;
    if (!json || !Array.isArray(json.data)) throw fail(this.id, "malformed-response", { message: "The endpoint's /models response is not OpenAI-compatible." });
    return json.data.map((m) => (m as { id?: unknown }).id).filter((x): x is string => typeof x === "string");
  }

  async listModels(signal?: AbortSignal): Promise<ModelList> {
    const ids = await this.#fetchModels(signal);
    return { source: "live", models: ids.map((id) => ({ id })), note: "Reported by the endpoint's /models route. Not every compatible server implements it." };
  }

  async validateConnection(signal?: AbortSignal): Promise<ConnectionResult> {
    const started = Date.now();
    try {
      const ids = await this.#fetchModels(signal);
      const verified = ids.includes(this.model);
      return {
        state: this.#o.secret || !this.#o.authRequired ? "connected" : "unverified",
        detail: verified ? `Endpoint answered; model ${this.model} is listed.` : `Endpoint answered, but ${this.model} was not in its model list.`,
        modelVerified: verified,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const error = toProviderError(this.id, err, this.#http().secrets);
      if (error.code === "unsupported") {
        return { state: "unverified", detail: "The endpoint has no /models route, so the connection and model could not be verified. Sending a message will show whether it works.", modelVerified: null, error };
      }
      return { state: "failed", detail: error.message, modelVerified: null, error };
    }
  }
}
