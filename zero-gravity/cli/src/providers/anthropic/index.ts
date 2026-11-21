import type { AdapterDeps, ChatBackend } from "../backend";
import { cancelBody, guardStream } from "../backend";
import { fail, toProviderError } from "../errors";
import { parseJsonSafe, readLimitedText, send, type HttpContext } from "../http";
import type { Secret } from "../secret";
import { parseSse } from "../sse";
import type { ChatMessage, ChatOptions, ConnectionResult, FinishReason, ModelList, StreamEvent, TokenUsage } from "../types";

export const ANTHROPIC_BASE = "https://api.anthropic.com/v1";
const API_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 4096;

export interface AnthropicOptions extends AdapterDeps {
  model: string;
  secret: Secret | null;
  envVar: string;
}

/** The subset of Anthropic stream events zg reads. Every field is untrusted until checked. */
type StreamPayload = {
  type?: unknown;
  message?: { usage?: { input_tokens?: unknown; output_tokens?: unknown } };
  delta?: { type?: unknown; text?: unknown; stop_reason?: unknown };
  usage?: { output_tokens?: unknown };
  error?: { type?: unknown; message?: unknown };
};

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function stopReason(raw: unknown): FinishReason {
  if (raw === "end_turn" || raw === "stop_sequence") return "stop";
  if (raw === "max_tokens") return "length";
  if (raw === "refusal") return "content-filter";
  return "other";
}

export class AnthropicBackend implements ChatBackend {
  readonly id = "anthropic";
  readonly displayName = "Anthropic Claude";
  readonly supportsStreaming = true;
  readonly model: string;
  readonly #o: AnthropicOptions;

  constructor(options: AnthropicOptions) {
    this.#o = options;
    this.model = options.model;
  }

  #http(extra: Partial<HttpContext> = {}): HttpContext {
    const secrets = this.#o.secret ? [this.#o.secret] : [];
    return { provider: this.id, fetch: this.#o.fetch, secrets, envVar: this.#o.envVar, endpoint: ANTHROPIC_BASE, ...(this.#o.timeoutMs ? { timeoutMs: this.#o.timeoutMs } : {}), ...extra };
  }

  #headers(): Record<string, string> {
    if (!this.#o.secret) throw fail(this.id, "missing-credentials", { envVar: this.#o.envVar });
    return { "x-api-key": this.#o.secret.reveal(), "anthropic-version": API_VERSION };
  }

  chat(messages: readonly ChatMessage[], options: ChatOptions = {}): AsyncIterable<StreamEvent> {
    return guardStream(this.id, options.signal, this.#http().secrets, this.#stream(messages, options));
  }

  async *#stream(messages: readonly ChatMessage[], options: ChatOptions): AsyncGenerator<StreamEvent> {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream: options.stream !== false,
      messages: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
    };
    if (system) body["system"] = system;

    const res = await send(
      this.#http({ notFoundCode: "invalid-model" }),
      `${ANTHROPIC_BASE}/messages`,
      { method: "POST", headers: { "content-type": "application/json", ...this.#headers() }, body: JSON.stringify(body) },
      options.signal,
    );

    if (body["stream"] === false) {
      const json = parseJsonSafe(await res.text()) as { content?: unknown; stop_reason?: unknown; usage?: Record<string, unknown> } | undefined;
      if (!json || !Array.isArray(json.content)) throw fail(this.id, "malformed-response", { secrets: this.#http().secrets });
      const text = json.content
        .filter((b): b is { type: string; text: string } => (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
        .map((b) => b.text)
        .join("");
      yield { type: "text", text };
      const i = num(json.usage?.["input_tokens"]);
      const o = num(json.usage?.["output_tokens"]);
      const usage: TokenUsage = {};
      if (i !== undefined) usage.inputTokens = i;
      if (o !== undefined) usage.outputTokens = o;
      if (i !== undefined && o !== undefined) usage.totalTokens = i + o;
      if (Object.keys(usage).length) yield { type: "usage", usage };
      yield { type: "done", finishReason: stopReason(json.stop_reason) };
      return;
    }

    if (!res.body) throw fail(this.id, "malformed-response", { secrets: this.#http().secrets });
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let reason: FinishReason = "stop";
    let stopped = false;
    try {
      for await (const ev of parseSse(res.body)) {
        const json = parseJsonSafe(ev.data) as StreamPayload | undefined;
        if (!json || typeof json !== "object") throw fail(this.id, "malformed-response", { secrets: this.#http().secrets });
        const type = ev.event ?? json.type;
        if (type === "message_start") {
          inputTokens = num(json.message?.usage?.input_tokens) ?? inputTokens;
          outputTokens = num(json.message?.usage?.output_tokens) ?? outputTokens;
        } else if (type === "content_block_delta") {
          const delta = json.delta;
          // Only visible text. thinking_delta / signature_delta are intentionally ignored.
          if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text !== "") yield { type: "text", text: delta.text };
        } else if (type === "message_delta") {
          if (json.delta?.stop_reason) reason = stopReason(json.delta.stop_reason);
          outputTokens = num(json.usage?.output_tokens) ?? outputTokens;
        } else if (type === "message_stop") {
          stopped = true;
          break;
        } else if (type === "error") {
          const kind = json.error?.type;
          const detail = typeof json.error?.message === "string" ? json.error.message : "stream error";
          if (kind === "overloaded_error") throw fail(this.id, "service-unavailable", { detail, secrets: this.#http().secrets });
          if (kind === "rate_limit_error") throw fail(this.id, "rate-limited", { detail, secrets: this.#http().secrets });
          if (kind === "authentication_error") throw fail(this.id, "auth-failed", { envVar: this.#o.envVar, secrets: this.#http().secrets });
          throw fail(this.id, "endpoint-error", { detail, secrets: this.#http().secrets });
        }
      }
    } finally {
      cancelBody(res);
    }
    if (!stopped) return; // guardStream reports an interrupted stream
    const usage: TokenUsage = {};
    if (inputTokens !== undefined) usage.inputTokens = inputTokens;
    if (outputTokens !== undefined) usage.outputTokens = outputTokens;
    if (inputTokens !== undefined && outputTokens !== undefined) usage.totalTokens = inputTokens + outputTokens;
    if (Object.keys(usage).length) yield { type: "usage", usage };
    yield { type: "done", finishReason: reason };
  }

  async #fetchModels(signal?: AbortSignal): Promise<string[]> {
    const res = await send(this.#http(), `${ANTHROPIC_BASE}/models?limit=100`, { method: "GET", headers: this.#headers() }, signal);
    const json = parseJsonSafe(await readLimitedText(res, 2_000_000)) as { data?: unknown } | undefined;
    if (!json || !Array.isArray(json.data)) throw fail(this.id, "malformed-response");
    return json.data.map((m) => (m as { id?: unknown }).id).filter((x): x is string => typeof x === "string");
  }

  async listModels(signal?: AbortSignal): Promise<ModelList> {
    const ids = await this.#fetchModels(signal);
    return { source: "live", models: ids.map((id) => ({ id })), note: "Models your key can list (first 100)." };
  }

  async validateConnection(signal?: AbortSignal): Promise<ConnectionResult> {
    const started = Date.now();
    try {
      const ids = await this.#fetchModels(signal);
      const verified = ids.includes(this.model);
      return {
        state: "connected",
        detail: verified ? `Authenticated; model ${this.model} is listed.` : `Authenticated, but ${this.model} was not in the first 100 listed models.`,
        modelVerified: verified ? true : ids.length >= 100 ? null : false,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const error = toProviderError(this.id, err, this.#http().secrets);
      return { state: "failed", detail: error.message, modelVerified: null, error };
    }
  }
}
