import type { AdapterDeps, ChatBackend } from "../backend";
import { cancelBody, guardStream } from "../backend";
import { fail, toProviderError } from "../errors";
import { parseJsonSafe, readLimitedText, send, type HttpContext } from "../http";
import type { Secret } from "../secret";
import { parseSse } from "../sse";
import type { ChatMessage, ChatOptions, ConnectionResult, FinishReason, ModelList, StreamEvent, TokenUsage } from "../types";

export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

export interface GeminiOptions extends AdapterDeps {
  model: string;
  secret: Secret | null;
  envVar: string;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function finishFrom(raw: unknown): FinishReason {
  if (raw === "STOP") return "stop";
  if (raw === "MAX_TOKENS") return "length";
  if (raw === "SAFETY" || raw === "RECITATION" || raw === "BLOCKLIST" || raw === "PROHIBITED_CONTENT") return "content-filter";
  return "other";
}

type Candidate = { content?: { parts?: Array<{ text?: unknown; thought?: unknown }> }; finishReason?: unknown };

function textOf(c: Candidate | undefined): string {
  const parts = c?.content?.parts;
  if (!Array.isArray(parts)) return "";
  // Skip parts flagged as thoughts: hidden reasoning is never displayed.
  return parts.filter((p) => p.thought !== true && typeof p.text === "string").map((p) => p.text as string).join("");
}

function usageOf(meta: Record<string, unknown> | undefined): TokenUsage | undefined {
  if (!meta) return undefined;
  const usage: TokenUsage = {};
  const i = num(meta["promptTokenCount"]);
  const o = num(meta["candidatesTokenCount"]);
  const t = num(meta["totalTokenCount"]);
  if (i !== undefined) usage.inputTokens = i;
  if (o !== undefined) usage.outputTokens = o;
  if (t !== undefined) usage.totalTokens = t;
  return Object.keys(usage).length ? usage : undefined;
}

export class GeminiBackend implements ChatBackend {
  readonly id = "gemini";
  readonly displayName = "Google Gemini";
  readonly supportsStreaming = true;
  readonly model: string;
  readonly #o: GeminiOptions;

  constructor(options: GeminiOptions) {
    this.#o = options;
    this.model = options.model;
  }

  #http(extra: Partial<HttpContext> = {}): HttpContext {
    const secrets = this.#o.secret ? [this.#o.secret] : [];
    return { provider: this.id, fetch: this.#o.fetch, secrets, envVar: this.#o.envVar, endpoint: GEMINI_BASE, ...(this.#o.timeoutMs ? { timeoutMs: this.#o.timeoutMs } : {}), ...extra };
  }

  /** The key goes in a header, never in the URL, so it cannot appear in URLs, logs or error text. */
  #headers(): Record<string, string> {
    if (!this.#o.secret) throw fail(this.id, "missing-credentials", { envVar: this.#o.envVar });
    return { "x-goog-api-key": this.#o.secret.reveal() };
  }

  chat(messages: readonly ChatMessage[], options: ChatOptions = {}): AsyncIterable<StreamEvent> {
    return guardStream(this.id, options.signal, this.#http().secrets, this.#stream(messages, options));
  }

  async *#stream(messages: readonly ChatMessage[], options: ChatOptions): AsyncGenerator<StreamEvent> {
    const streaming = options.stream !== false;
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const body: Record<string, unknown> = {
      contents: messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
    };
    if (system) body["systemInstruction"] = { parts: [{ text: system }] };
    if (options.maxTokens !== undefined) body["generationConfig"] = { maxOutputTokens: options.maxTokens };

    const path = streaming ? `models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse` : `models/${encodeURIComponent(this.model)}:generateContent`;
    const res = await send(
      this.#http({ notFoundCode: "invalid-model" }),
      `${GEMINI_BASE}/${path}`,
      { method: "POST", headers: { "content-type": "application/json", ...this.#headers() }, body: JSON.stringify(body) },
      options.signal,
    );

    const secrets = this.#http().secrets;
    if (!streaming) {
      const json = parseJsonSafe(await res.text()) as { candidates?: Candidate[]; usageMetadata?: Record<string, unknown>; promptFeedback?: { blockReason?: unknown } } | undefined;
      if (!json) throw fail(this.id, "malformed-response", { secrets });
      if (json.promptFeedback?.blockReason) throw fail(this.id, "invalid-request", { message: "The prompt was blocked by the provider's safety filters.", secrets });
      const cand = json.candidates?.[0];
      if (!cand) throw fail(this.id, "malformed-response", { secrets });
      yield { type: "text", text: textOf(cand) };
      const u = usageOf(json.usageMetadata);
      if (u) yield { type: "usage", usage: u };
      yield { type: "done", finishReason: finishFrom(cand.finishReason) };
      return;
    }

    if (!res.body) throw fail(this.id, "malformed-response", { secrets });
    let finish: FinishReason | undefined;
    let usage: TokenUsage | undefined;
    try {
      for await (const ev of parseSse(res.body)) {
        const json = parseJsonSafe(ev.data) as { candidates?: Candidate[]; usageMetadata?: Record<string, unknown>; error?: { message?: unknown }; promptFeedback?: { blockReason?: unknown } } | undefined;
        if (!json || typeof json !== "object") throw fail(this.id, "malformed-response", { secrets });
        if (json.error) throw fail(this.id, "endpoint-error", { detail: typeof json.error.message === "string" ? json.error.message : "stream error", secrets });
        if (json.promptFeedback?.blockReason) throw fail(this.id, "invalid-request", { message: "The prompt was blocked by the provider's safety filters.", secrets });
        const cand = json.candidates?.[0];
        const t = textOf(cand);
        if (t !== "") yield { type: "text", text: t };
        if (cand?.finishReason) finish = finishFrom(cand.finishReason);
        usage = usageOf(json.usageMetadata) ?? usage; // cumulative: keep the latest, emit once
      }
    } finally {
      cancelBody(res);
    }
    // Gemini has no end sentinel: a stream is complete only if a finishReason arrived and the stream closed cleanly.
    if (finish === undefined) return;
    if (usage) yield { type: "usage", usage };
    yield { type: "done", finishReason: finish };
  }

  async #fetchModels(signal?: AbortSignal): Promise<string[]> {
    const res = await send(this.#http(), `${GEMINI_BASE}/models?pageSize=200`, { method: "GET", headers: this.#headers() }, signal);
    const json = parseJsonSafe(await readLimitedText(res, 2_000_000)) as { models?: unknown } | undefined;
    if (!json || !Array.isArray(json.models)) throw fail(this.id, "malformed-response");
    return json.models
      .filter((m) => {
        const methods = (m as { supportedGenerationMethods?: unknown }).supportedGenerationMethods;
        return Array.isArray(methods) && methods.includes("generateContent");
      })
      .map((m) => (m as { name?: unknown }).name)
      .filter((x): x is string => typeof x === "string")
      .map((n) => n.replace(/^models\//, ""));
  }

  async listModels(signal?: AbortSignal): Promise<ModelList> {
    const ids = await this.#fetchModels(signal);
    return { source: "live", models: ids.map((id) => ({ id })), note: "Models that support generateContent for your key." };
  }

  async validateConnection(signal?: AbortSignal): Promise<ConnectionResult> {
    const started = Date.now();
    try {
      const ids = await this.#fetchModels(signal);
      const verified = ids.includes(this.model);
      return {
        state: "connected",
        detail: verified ? `Authenticated; model ${this.model} is available.` : `Authenticated, but ${this.model} was not in the model list.`,
        modelVerified: verified,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const error = toProviderError(this.id, err, this.#http().secrets);
      return { state: "failed", detail: error.message, modelVerified: null, error };
    }
  }
}
