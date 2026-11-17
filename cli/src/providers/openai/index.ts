import type { AdapterDeps, ChatBackend } from "../backend";
import { guardStream } from "../backend";
import { fail, toProviderError } from "../errors";
import { parseJsonSafe, readLimitedText, send, type HttpContext } from "../http";
import { completions } from "../openai-protocol";
import type { Secret } from "../secret";
import type { ChatMessage, ChatOptions, ConnectionResult, ModelList, StreamEvent } from "../types";

export const OPENAI_DEFAULT_BASE = "https://api.openai.com/v1";

export interface OpenAIOptions extends AdapterDeps {
  model: string;
  secret: Secret | null;
  envVar: string;
}

export class OpenAIBackend implements ChatBackend {
  readonly id = "openai";
  readonly displayName = "OpenAI";
  readonly supportsStreaming = true;
  readonly model: string;
  readonly #o: OpenAIOptions;

  constructor(options: OpenAIOptions) {
    this.#o = options;
    this.model = options.model;
  }

  #http(extra: Partial<HttpContext> = {}): HttpContext {
    const secrets = this.#o.secret ? [this.#o.secret] : [];
    return { provider: this.id, fetch: this.#o.fetch, secrets, envVar: this.#o.envVar, endpoint: OPENAI_DEFAULT_BASE, ...(this.#o.timeoutMs ? { timeoutMs: this.#o.timeoutMs } : {}), ...extra };
  }

  #headers(): Record<string, string> {
    if (!this.#o.secret) throw fail(this.id, "missing-credentials", { envVar: this.#o.envVar });
    return { authorization: `Bearer ${this.#o.secret.reveal()}` };
  }

  chat(messages: readonly ChatMessage[], options: ChatOptions = {}): AsyncIterable<StreamEvent> {
    return guardStream(this.id, options.signal, this.#http().secrets, this.#stream(messages, options));
  }

  async *#stream(messages: readonly ChatMessage[], options: ChatOptions): AsyncGenerator<StreamEvent> {
    yield* completions({
      http: this.#http({ notFoundCode: "invalid-model" }),
      url: `${OPENAI_DEFAULT_BASE}/chat/completions`,
      headers: this.#headers(),
      model: this.model,
      messages,
      stream: options.stream !== false,
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      maxTokensField: "max_completion_tokens",
      requireDoneSentinel: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  }

  async #fetchModels(signal?: AbortSignal): Promise<string[]> {
    const res = await send(this.#http(), `${OPENAI_DEFAULT_BASE}/models`, { method: "GET", headers: this.#headers() }, signal);
    const json = parseJsonSafe(await readLimitedText(res, 2_000_000)) as { data?: unknown } | undefined;
    if (!json || !Array.isArray(json.data)) throw fail(this.id, "malformed-response");
    return json.data.map((m) => (m as { id?: unknown }).id).filter((x): x is string => typeof x === "string").sort();
  }

  async listModels(signal?: AbortSignal): Promise<ModelList> {
    const ids = await this.#fetchModels(signal);
    return { source: "live", models: ids.map((id) => ({ id })), note: "Models your key can list. Listing does not guarantee every model supports chat." };
  }

  async validateConnection(signal?: AbortSignal): Promise<ConnectionResult> {
    const started = Date.now();
    try {
      const ids = await this.#fetchModels(signal);
      const verified = ids.includes(this.model);
      return {
        state: "connected",
        detail: verified ? `Authenticated; model ${this.model} is listed.` : `Authenticated, but ${this.model} was not in the model list.`,
        modelVerified: verified,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const error = toProviderError(this.id, err, this.#http().secrets);
      return { state: "failed", detail: error.message, modelVerified: null, error };
    }
  }
}
