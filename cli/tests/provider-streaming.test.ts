import { describe, expect, it } from "vitest";
import { AnthropicBackend } from "../src/providers/anthropic";
import type { ChatBackend } from "../src/providers/backend";
import { GeminiBackend } from "../src/providers/gemini";
import { OllamaBackend } from "../src/providers/ollama";
import { OpenAIBackend } from "../src/providers/openai";
import { OpenAICompatibleBackend } from "../src/providers/openai-compatible";
import { Secret } from "../src/providers/secret";
import type { ChatMessage } from "../src/providers/types";
import { streamResponse } from "../src/streaming/stream-engine";
import type { UnifiedStreamEvent } from "../src/streaming/stream-event";
import { brokenStream, fakeFetch, hangingStream, json, KEY, sse, streamOf, type Handler } from "./helpers/fake-fetch";

/**
 * Every provider, driven through its real adapter and the unified stream engine, against a fake
 * transport that speaks that provider's documented wire format. No network, no keys.
 */
interface Case {
  name: string;
  make: (handler: Handler) => ChatBackend;
  /** Wire bytes for a complete reply "Hello world" with usage 7 in / 3 out, split into network chunks. */
  ok: () => string[];
  /** Wire bytes for a reply that starts and then loses the connection (no terminal marker). */
  partial: () => string[];
}

const line = (o: object): string => `${JSON.stringify(o)}\n`;
const oa = (content: string, finish: string | null = null): string => sse({ choices: [{ delta: { content }, finish_reason: finish }] });
const openaiOk = (): string[] => [oa("Hello"), oa(" world"), oa("", "stop"), sse({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }), sse("[DONE]")];

const cases: Case[] = [
  {
    name: "OpenAI",
    make: (h) => new OpenAIBackend({ model: "m", secret: new Secret(KEY), envVar: "OPENAI_API_KEY", fetch: fakeFetch(h).fetch }),
    ok: openaiOk,
    partial: () => [oa("Hello")],
  },
  {
    name: "OpenAI-compatible",
    make: (h) => new OpenAICompatibleBackend({ model: "m", endpoint: "https://llm.example.com/v1", displayName: "X", secret: new Secret(KEY), envVar: "K", authRequired: true, fetch: fakeFetch(h).fetch }),
    ok: openaiOk,
    partial: () => [oa("Hello")],
  },
  {
    name: "Anthropic",
    make: (h) => new AnthropicBackend({ model: "m", secret: new Secret(KEY), envVar: "ANTHROPIC_API_KEY", fetch: fakeFetch(h).fetch }),
    ok: () => [
      sse({ type: "message_start", message: { usage: { input_tokens: 7, output_tokens: 1 } } }, "message_start"),
      sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "content_block_start"),
      sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } }, "content_block_delta"),
      sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " world" } }, "content_block_delta"),
      sse({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, "message_delta"),
      sse({ type: "message_stop" }, "message_stop"),
    ],
    partial: () => [sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } }, "content_block_delta")],
  },
  {
    name: "Gemini",
    make: (h) => new GeminiBackend({ model: "m", secret: new Secret(KEY), envVar: "GEMINI_API_KEY", fetch: fakeFetch(h).fetch }),
    ok: () => [
      sse({ candidates: [{ content: { role: "model", parts: [{ text: "Hello" }] } }] }),
      sse({ candidates: [{ content: { role: "model", parts: [{ text: " world" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 } }),
    ],
    partial: () => [sse({ candidates: [{ content: { role: "model", parts: [{ text: "Hello" }] } }] })],
  },
  {
    name: "Ollama",
    make: (h) => new OllamaBackend({ model: "m", endpoint: "http://localhost:11434", secret: new Secret(KEY), envVar: "OLLAMA_API_KEY", fetch: fakeFetch(h).fetch }),
    ok: () => [line({ message: { content: "Hello" } }), line({ message: { content: " world" } }), line({ done: true, done_reason: "stop", prompt_eval_count: 7, eval_count: 3 })],
    partial: () => [line({ message: { content: "Hello" } })],
  },
];

const MSGS: ChatMessage[] = [{ role: "user", content: "hi" }];
const run = async (b: ChatBackend, extra: Partial<Parameters<typeof streamResponse>[2]> = {}): Promise<UnifiedStreamEvent[]> => {
  const out: UnifiedStreamEvent[] = [];
  for await (const e of streamResponse(b, MSGS, { stream: true, sleep: async () => undefined, ...extra })) out.push(e);
  return out;
};
const lastOf = (e: UnifiedStreamEvent[]): UnifiedStreamEvent => e[e.length - 1] as UnifiedStreamEvent;

for (const c of cases) {
  describe(`${c.name} through the unified stream engine`, () => {
    it("streams ordered deltas incrementally and completes with provider-reported usage", async () => {
      // One network chunk per wire event, so text must reach the consumer before the body is finished.
      const ev = await run(c.make(() => streamOf(c.ok())));
      expect(ev[0]?.type).toBe("stream_start");
      const deltas = ev.filter((e) => e.type === "text_delta");
      expect(deltas.length).toBeGreaterThanOrEqual(2);
      const end = lastOf(ev);
      expect(end.type).toBe("stream_complete");
      if (end.type === "stream_complete") {
        expect(end.text).toBe("Hello world");
        expect(end.usage?.inputTokens).toBe(7);
        expect(end.usage?.outputTokens).toBe(3);
      }
    });
    it("does not duplicate text when the wire is split at arbitrary byte positions", async () => {
      const all = c.ok().join("");
      const pieces: string[] = [];
      for (let i = 0; i < all.length; i += 5) pieces.push(all.slice(i, i + 5));
      const end = lastOf(await run(c.make(() => streamOf(pieces))));
      expect(end.type === "stream_complete" && end.text === "Hello world").toBe(true);
    });
    it("reports an interrupted connection and keeps partial text out of the completed result", async () => {
      const end = lastOf(await run(c.make(() => brokenStream(c.partial())), { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } }));
      expect(end.type).toBe("stream_error");
      if (end.type === "stream_error") {
        expect(end.error.code).toBe("stream-interrupted");
        expect(end.partialText).toBe("Hello");
      }
    });
    it("treats a stream that ends without the provider's completion marker as interrupted", async () => {
      const end = lastOf(await run(c.make(() => streamOf(c.partial())), { retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } }));
      expect(end.type === "stream_error" && end.error.code === "stream-interrupted").toBe(true);
    });
    it("cancels a live stream promptly and releases the connection", async () => {
      const ac = new AbortController();
      let bodyAborted = false;
      const b = c.make((call) => {
        call.init.signal?.addEventListener("abort", () => (bodyAborted = true));
        return hangingStream(c.partial(), call.init.signal);
      });
      const out: UnifiedStreamEvent[] = [];
      for await (const e of streamResponse(b, MSGS, { stream: true, signal: ac.signal })) {
        out.push(e);
        if (e.type === "text_delta") ac.abort();
      }
      expect(lastOf(out).type).toBe("stream_cancelled");
      expect(bodyAborted).toBe(true);
    });
    it("retries a 429 with Retry-After once, then streams the answer exactly once", async () => {
      let n = 0;
      const delays: number[] = [];
      const b = c.make(() => (++n === 1 ? json({ error: { message: "slow down" } }, 429, { "retry-after": "2" }) : streamOf(c.ok())));
      const ev = await run(b, { sleep: async (ms) => void delays.push(ms) });
      expect(n).toBe(2);
      expect(delays).toEqual([2000]);
      expect(ev.some((e) => e.type === "stream_retry")).toBe(true);
      const end = lastOf(ev);
      expect(end.type === "stream_complete" && end.text === "Hello world" && end.attempts === 2).toBe(true);
    });
    it("does not retry an authentication failure", async () => {
      let n = 0;
      const end = lastOf(await run(c.make(() => (n++, json({ error: { message: "bad key" } }, 401)))));
      expect(n).toBe(1);
      expect(end.type === "stream_error" && end.error.code === "auth-failed").toBe(true);
    });
    it("times out when the provider goes silent mid-stream", async () => {
      const b = c.make((call) => hangingStream(c.partial(), call.init.signal));
      const end = lastOf(await run(b, { idleTimeoutMs: 40, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } }));
      expect(end.type === "stream_error" && end.error.code === "timeout").toBe(true);
    });
    it("never puts the API key into any emitted event or error", async () => {
      const ev = await run(c.make(() => json({ error: { message: `bad key ${KEY}` } }, 401)));
      expect(JSON.stringify(ev)).not.toContain(KEY);
    });
  });
}

describe("non-streaming mode", () => {
  it("is requested explicitly and still produces the unified events", async () => {
    let body: unknown;
    const f = fakeFetch((call) => {
      body = call.body;
      return json({ choices: [{ message: { content: "whole answer" }, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } });
    });
    const b = new OpenAIBackend({ model: "m", secret: new Secret(KEY), envVar: "OPENAI_API_KEY", fetch: f.fetch });
    const ev = await run(b, { stream: false });
    expect((body as { stream?: boolean }).stream).toBe(false);
    const end = lastOf(ev);
    expect(end.type === "stream_complete" && end.text === "whole answer").toBe(true);
    expect(ev[0]).toMatchObject({ type: "stream_start", streaming: false });
  });
});
