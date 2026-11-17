import { fail } from "./errors";
import { cancelBody } from "./backend";
import { parseJsonSafe, send, type HttpContext } from "./http";
import { parseSse } from "./sse";
import type { ChatMessage, FinishReason, StreamEvent, TokenUsage } from "./types";

/** Shared by the OpenAI and OpenAI-compatible adapters (the /chat/completions wire format). */

export interface CompletionsRequest {
  http: HttpContext;
  url: string;
  headers: Record<string, string>;
  model: string;
  messages: readonly ChatMessage[];
  stream: boolean;
  maxTokens?: number;
  /** "max_completion_tokens" for OpenAI proper; "max_tokens" for most compatible servers. */
  maxTokensField: "max_completion_tokens" | "max_tokens";
  /** OpenAI always ends with [DONE]; compatible servers sometimes only send finish_reason. */
  requireDoneSentinel: boolean;
  signal?: AbortSignal;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function usageFrom(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const usage: TokenUsage = {};
  const i = num(u["prompt_tokens"]);
  const o = num(u["completion_tokens"]);
  const t = num(u["total_tokens"]);
  if (i !== undefined) usage.inputTokens = i;
  if (o !== undefined) usage.outputTokens = o;
  if (t !== undefined) usage.totalTokens = t;
  return Object.keys(usage).length ? usage : undefined;
}

function finishFrom(reason: unknown): FinishReason {
  if (reason === "stop") return "stop";
  if (reason === "length") return "length";
  if (reason === "content_filter") return "content-filter";
  return "other";
}

function firstChoice(json: unknown): Record<string, unknown> | undefined {
  const choices = (json as { choices?: unknown } | null)?.choices;
  if (!Array.isArray(choices)) return undefined;
  const c = choices[0];
  return c && typeof c === "object" ? (c as Record<string, unknown>) : undefined;
}

export async function* completions(req: CompletionsRequest): AsyncGenerator<StreamEvent> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
    stream: req.stream,
  };
  if (req.stream) body["stream_options"] = { include_usage: true };
  if (req.maxTokens !== undefined) body[req.maxTokensField] = req.maxTokens;

  const res = await send(
    req.http,
    req.url,
    { method: "POST", headers: { "content-type": "application/json", ...req.headers }, body: JSON.stringify(body) },
    req.signal,
  );

  if (!req.stream) {
    const json = parseJsonSafe(await res.text());
    const choice = firstChoice(json);
    const message = choice?.["message"] as { content?: unknown } | undefined;
    if (!choice || typeof message?.content !== "string") throw fail(req.http.provider, "malformed-response", { secrets: req.http.secrets });
    yield { type: "text", text: message.content };
    const usage = usageFrom((json as { usage?: unknown }).usage);
    if (usage) yield { type: "usage", usage };
    yield { type: "done", finishReason: finishFrom(choice["finish_reason"]) };
    return;
  }

  if (!res.body) throw fail(req.http.provider, "malformed-response", { secrets: req.http.secrets });
  let finish: FinishReason | undefined;
  let sawDone = false;
  try {
    for await (const ev of parseSse(res.body)) {
      if (ev.data === "[DONE]") {
        sawDone = true;
        break;
      }
      const json = parseJsonSafe(ev.data);
      if (json === undefined || typeof json !== "object" || json === null) {
        throw fail(req.http.provider, "malformed-response", { secrets: req.http.secrets });
      }
      const errObj = (json as { error?: { message?: unknown } }).error;
      if (errObj) {
        throw fail(req.http.provider, "endpoint-error", {
          detail: typeof errObj.message === "string" ? errObj.message : "stream error",
          secrets: req.http.secrets,
        });
      }
      const choice = firstChoice(json);
      const delta = choice?.["delta"] as { content?: unknown } | undefined;
      if (typeof delta?.content === "string" && delta.content !== "") yield { type: "text", text: delta.content };
      if (choice && choice["finish_reason"] != null) finish = finishFrom(choice["finish_reason"]);
      const usage = usageFrom((json as { usage?: unknown }).usage);
      if (usage) yield { type: "usage", usage };
    }
  } finally {
    cancelBody(res);
  }
  if (sawDone || (!req.requireDoneSentinel && finish !== undefined)) {
    yield { type: "done", finishReason: finish ?? "stop" };
  }
  // Otherwise: no terminal event; guardStream reports an interrupted stream.
}
