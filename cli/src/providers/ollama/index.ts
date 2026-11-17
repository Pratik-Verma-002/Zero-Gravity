import type { AdapterDeps, ChatBackend } from "../backend";
import { cancelBody, guardStream } from "../backend";
import { fail, toProviderError } from "../errors";
import { parseJsonSafe, readLimitedText, send, type HttpContext } from "../http";
import type { Secret } from "../secret";
import { parseNdjson } from "../sse";
import type { ChatMessage, ChatOptions, ConnectionResult, FinishReason, ModelList, StreamEvent, TokenUsage } from "../types";

export const OLLAMA_DEFAULT_ENDPOINT = "http://localhost:11434";

export interface OllamaOptions extends AdapterDeps {
  model: string | null;
  endpoint: string;
  /** Optional bearer token (reverse proxies / hosted Ollama). Sent only to the configured endpoint. */
  secret: Secret | null;
  envVar: string;
}

/** The subset of Ollama response lines zg reads. Every field is untrusted until checked. */
type OllamaLine = {
  message?: { content?: unknown };
  error?: unknown;
  done?: unknown;
  done_reason?: unknown;
  prompt_eval_count?: unknown;
  eval_count?: unknown;
};

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export class OllamaBackend implements ChatBackend {
  readonly id = "ollama";
  readonly displayName = "Ollama (local)";
  readonly supportsStreaming = true;
  readonly model: string | null;
  readonly #o: OllamaOptions;

  constructor(options: OllamaOptions) {
    this.#o = options;
    this.model = options.model;
  }

  #http(extra: Partial<HttpContext> = {}): HttpContext {
    const secrets = this.#o.secret ? [this.#o.secret] : [];
    return { provider: this.id, fetch: this.#o.fetch, secrets, envVar: this.#o.envVar, endpoint: this.#o.endpoint, localServer: true, ...(this.#o.timeoutMs ? { timeoutMs: this.#o.timeoutMs } : {}), ...extra };
  }

  #headers(): Record<string, string> {
    return this.#o.secret ? { authorization: `Bearer ${this.#o.secret.reveal()}` } : {};
  }

  chat(messages: readonly ChatMessage[], options: ChatOptions = {}): AsyncIterable<StreamEvent> {
    return guardStream(this.id, options.signal, this.#http().secrets, this.#stream(messages, options));
  }

  async *#stream(messages: readonly ChatMessage[], options: ChatOptions): AsyncGenerator<StreamEvent> {
    if (!this.model) throw fail(this.id, "invalid-model", { message: "No Ollama model is selected.", hint: "Run `ollama list` to see installed models, then /model <name> (or `zg provider use ollama --model <name>`). zg never downloads models for you." });
    const streaming = options.stream !== false;
    const body: Record<string, unknown> = {
      model: this.model,
      stream: streaming,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    };
    if (options.maxTokens !== undefined) body["options"] = { num_predict: options.maxTokens };

    const res = await send(
      this.#http({ notFoundCode: "invalid-model" }),
      `${this.#o.endpoint}/api/chat`,
      { method: "POST", headers: { "content-type": "application/json", ...this.#headers() }, body: JSON.stringify(body) },
      options.signal,
    );
    const secrets = this.#http().secrets;
    const usageFrom = (j: OllamaLine): TokenUsage | undefined => {
      const i = num(j["prompt_eval_count"]);
      const o = num(j["eval_count"]);
      if (i === undefined && o === undefined) return undefined;
      const u: TokenUsage = {};
      if (i !== undefined) u.inputTokens = i;
      if (o !== undefined) u.outputTokens = o;
      if (i !== undefined && o !== undefined) u.totalTokens = i + o;
      return u;
    };
    const reasonOf = (j: OllamaLine): FinishReason => (j.done_reason === "length" ? "length" : "stop");

    if (!streaming) {
      const json = parseJsonSafe(await res.text()) as OllamaLine | undefined;
      const whole = json?.message?.content;
      if (!json || typeof whole !== "string") throw fail(this.id, "malformed-response", { secrets });
      yield { type: "text", text: whole };
      const u = usageFrom(json);
      if (u) yield { type: "usage", usage: u };
      yield { type: "done", finishReason: reasonOf(json) };
      return;
    }

    if (!res.body) throw fail(this.id, "malformed-response", { secrets });
    let finished = false;
    let usage: TokenUsage | undefined;
    let reason: FinishReason = "stop";
    try {
      for await (const line of parseNdjson(res.body)) {
        const json = parseJsonSafe(line) as OllamaLine | undefined;
        if (!json || typeof json !== "object") throw fail(this.id, "malformed-response", { secrets });
        if (typeof json.error === "string") {
          const lower = json.error.toLowerCase();
          if (lower.includes("not found")) throw fail(this.id, "invalid-model", { detail: json.error, hint: `Install it yourself with \`ollama pull ${this.model}\`, or pick an installed model with /models.`, secrets });
          throw fail(this.id, "endpoint-error", { detail: json.error, secrets });
        }
        const content = json.message?.content;
        if (typeof content === "string" && content !== "") yield { type: "text", text: content };
        if (json.done === true) {
          finished = true;
          usage = usageFrom(json);
          reason = reasonOf(json);
          break;
        }
      }
    } finally {
      cancelBody(res);
    }
    if (!finished) return; // interrupted
    if (usage) yield { type: "usage", usage };
    yield { type: "done", finishReason: reason };
  }

  async #fetchInstalled(signal?: AbortSignal): Promise<string[]> {
    const res = await send(this.#http(), `${this.#o.endpoint}/api/tags`, { method: "GET", headers: this.#headers() }, signal);
    const json = parseJsonSafe(await readLimitedText(res, 2_000_000)) as { models?: unknown } | undefined;
    if (!json || !Array.isArray(json.models)) throw fail(this.id, "malformed-response", { message: "The server answered, but not like an Ollama server (unexpected /api/tags response)." });
    return json.models.map((m) => (m as { name?: unknown }).name).filter((x): x is string => typeof x === "string");
  }

  async listModels(signal?: AbortSignal): Promise<ModelList> {
    const names = await this.#fetchInstalled(signal);
    return { source: "local", models: names.map((id) => ({ id })), note: "Models installed on the Ollama server. zg never downloads models; use `ollama pull <name>` yourself." };
  }

  async validateConnection(signal?: AbortSignal): Promise<ConnectionResult> {
    const started = Date.now();
    try {
      const names = await this.#fetchInstalled(signal);
      if (!this.model) {
        return { state: "connected", detail: `Ollama is reachable with ${names.length} installed model(s). No model is selected yet.`, modelVerified: null, latencyMs: Date.now() - started };
      }
      const wanted = this.model;
      const installed = names.includes(wanted) || (!wanted.includes(":") && names.includes(`${wanted}:latest`));
      return {
        state: "connected",
        detail: installed ? `Ollama is reachable; model ${wanted} is installed.` : `Ollama is reachable, but ${wanted} is not installed (run \`ollama pull ${wanted}\` yourself).`,
        modelVerified: installed,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const error = toProviderError(this.id, err, this.#http().secrets);
      return { state: "failed", detail: error.message, modelVerified: null, error };
    }
  }
}
