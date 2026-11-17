import { describe, expect, it } from "vitest";
import { AnthropicBackend } from "../src/providers/anthropic";
import { guardStream } from "../src/providers/backend";
import { GeminiBackend } from "../src/providers/gemini";
import { OllamaBackend } from "../src/providers/ollama";
import { OpenAIBackend } from "../src/providers/openai";
import { OpenAICompatibleBackend } from "../src/providers/openai-compatible";
import { Secret } from "../src/providers/secret";
import type { ChatMessage, StreamEvent } from "../src/providers/types";
import { brokenStream, collect, fakeFetch, hangingStream, json, KEY, last, sse, streamOf, textOf } from "./helpers/fake-fetch";

const msgs: ChatMessage[] = [
  { role: "system", content: "be brief" },
  { role: "user", content: "hi" },
  { role: "assistant", content: "hello" },
  { role: "user", content: "again" },
];
const errCode = (events: StreamEvent[]) => {
  const e = last(events);
  return e?.type === "error" ? e.error.code : e?.type;
};
const noLeak = (value: unknown) => expect(JSON.stringify(value).includes(KEY)).toBe(false);

// ---------------------------------------------------------------- guardStream
describe("guardStream (completion contract)", () => {
  async function* src(events: StreamEvent[]): AsyncGenerator<StreamEvent> {
    for (const e of events) yield e;
  }
  it("emits exactly one terminal event and drops anything after it", async () => {
    const out = await collect(guardStream("p", undefined, [], src([{ type: "text", text: "a" }, { type: "done" }, { type: "text", text: "late" }, { type: "done" }])));
    expect(out.map((e) => e.type)).toEqual(["text", "done"]);
  });
  it("reports a stream that ends without done as interrupted", async () => {
    expect(errCode(await collect(guardStream("p", undefined, [], src([{ type: "text", text: "a" }]))))).toBe("stream-interrupted");
  });
  it("drops empty text chunks", async () => {
    const out = await collect(guardStream("p", undefined, [], src([{ type: "text", text: "" }, { type: "done" }])));
    expect(out.map((e) => e.type)).toEqual(["done"]);
  });
  it("converts thrown errors into error events (never raw exceptions)", async () => {
    async function* boom(): AsyncGenerator<StreamEvent> {
      yield { type: "text", text: "x" };
      throw new TypeError("terminated");
    }
    const out = await collect(guardStream("p", undefined, [], boom()));
    expect(errCode(out)).toBe("stream-interrupted");
  });
});

// ---------------------------------------------------------------- OpenAI
describe("OpenAI adapter", () => {
  const mk = (handler: Parameters<typeof fakeFetch>[0], secret: Secret | null = new Secret(KEY)) => {
    const f = fakeFetch(handler);
    return { ...f, backend: new OpenAIBackend({ model: "gpt-test", secret, envVar: "OPENAI_API_KEY", fetch: f.fetch }) };
  };
  const chunk = (content: string | null, extra: object = {}) => sse({ choices: [{ delta: content === null ? { role: "assistant" } : { content }, finish_reason: null }], ...extra });

  it("sends the right request: official URL, bearer header, full ordered history, stream options, key only in the header", async () => {
    const { backend, calls } = mk(() => streamOf([sse("[DONE]")]));
    await collect(backend.chat(msgs));
    const c = calls[0]!;
    expect(c.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(c.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(c.init.redirect).toBe("manual");
    expect(c.init.method).toBe("POST");
    expect((c.body as { messages: ChatMessage[] }).messages).toEqual(msgs);
    expect(c.body).toMatchObject({ model: "gpt-test", stream: true, stream_options: { include_usage: true } });
    expect(c.url.includes(KEY)).toBe(false);
    expect(JSON.stringify(c.body).includes(KEY)).toBe(false);
  });

  it("streams text in order across split network chunks, then usage, then done", async () => {
    const full = [chunk(null), chunk("Hel"), chunk(""), chunk("lo"), sse({ choices: [{ delta: {}, finish_reason: "stop" }] }), sse({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }), sse("[DONE]")].join("");
    const pieces = [full.slice(0, 17), full.slice(17, 63), full.slice(63)];
    const { backend } = mk(() => streamOf(pieces));
    const events = await collect(backend.chat(msgs));
    expect(events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text)).toEqual(["Hel", "lo"]);
    expect(textOf(events)).toBe("Hello");
    expect(events.find((e) => e.type === "usage")).toEqual({ type: "usage", usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } });
    expect(last(events)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("maps finish_reason length", async () => {
    const { backend } = mk(() => streamOf([chunk("x"), sse({ choices: [{ delta: {}, finish_reason: "length" }] }), sse("[DONE]")]));
    expect(last(await collect(backend.chat(msgs)))).toEqual({ type: "done", finishReason: "length" });
  });

  it("without [DONE] the stream is NOT complete", async () => {
    const { backend } = mk(() => streamOf([chunk("partial"), sse({ choices: [{ delta: {}, finish_reason: "stop" }] })]));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("partial");
    expect(errCode(events)).toBe("stream-interrupted");
    expect(events.some((e) => e.type === "done")).toBe(false);
  });

  it("a connection that dies mid-stream is reported as interrupted", async () => {
    const { backend } = mk(() => brokenStream([chunk("part")]));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("part");
    expect(errCode(events)).toBe("stream-interrupted");
  });

  it("malformed stream data is a malformed-response error", async () => {
    const { backend } = mk(() => streamOf(["data: {not json\n\n"]));
    expect(errCode(await collect(backend.chat(msgs)))).toBe("malformed-response");
  });

  it("an error object inside the stream becomes an error event", async () => {
    const { backend } = mk(() => streamOf([chunk("a"), sse({ error: { message: "upstream broke" } })]));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("endpoint-error");
  });

  it("supports non-streaming responses explicitly", async () => {
    const { backend, calls } = mk(() => json({ choices: [{ message: { content: "whole" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }));
    const events = await collect(backend.chat(msgs, { stream: false }));
    expect((calls[0]!.body as { stream: boolean }).stream).toBe(false);
    expect(textOf(events)).toBe("whole");
    expect(last(events)?.type).toBe("done");
  });

  it("missing key: reports missing-credentials and makes NO network request", async () => {
    const { backend, calls } = mk(() => streamOf([]), null);
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("missing-credentials");
    expect(calls).toHaveLength(0);
    const e = last(events);
    expect(e?.type === "error" && e.error.hint).toContain("OPENAI_API_KEY");
  });

  it("maps HTTP failures to normalized errors and never leaks the key, even if the server echoes it", async () => {
    const cases: Array<[number, string, string?]> = [
      [401, "auth-failed"],
      [403, "permission-denied"],
      [404, "invalid-model"],
      [429, "rate-limited"],
      [500, "service-unavailable"],
      [503, "service-unavailable"],
    ];
    for (const [status, code] of cases) {
      const { backend } = mk(() => json({ error: { message: `Incorrect API key provided: ${KEY}` } }, status));
      const events = await collect(backend.chat(msgs));
      expect(errCode(events)).toBe(code);
      noLeak(events);
    }
  });

  it("400 with a context-length message is context-length-exceeded; with a model message is invalid-model", async () => {
    const ctx = mk(() => json({ error: { message: "This model's maximum context length is 8192 tokens" } }, 400));
    expect(errCode(await collect(ctx.backend.chat(msgs)))).toBe("context-length-exceeded");
    const mod = mk(() => json({ error: { message: "The model `nope` does not exist" } }, 400));
    expect(errCode(await collect(mod.backend.chat(msgs)))).toBe("invalid-model");
  });

  it("exposes Retry-After on rate limits", async () => {
    const { backend } = mk(() => json({}, 429, { "retry-after": "12" }));
    const e = last(await collect(backend.chat(msgs)));
    expect(e?.type === "error" && e.error.retryAfterSeconds).toBe(12);
  });

  it("never follows redirects and never retries: exactly one request", async () => {
    const { backend, calls } = mk(() => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("endpoint-error");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.redirect).toBe("manual");
  });

  it("does not retry transient failures (chat requests are not idempotent)", async () => {
    const { backend, calls } = mk(() => json({}, 503));
    await collect(backend.chat(msgs));
    expect(calls).toHaveLength(1);
  });

  it("network failures: DNS, refused and generic", async () => {
    const dns = mk(() => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })));
    expect(errCode(await collect(dns.backend.chat(msgs)))).toBe("dns-failure");
    const net = mk(() => Promise.reject(new TypeError("fetch failed")));
    expect(errCode(await collect(net.backend.chat(msgs)))).toBe("network-unavailable");
  });

  it("cancellation mid-stream ends with a cancelled error and never a done event", async () => {
    const controller = new AbortController();
    const { backend } = mk((call) => hangingStream([chunk("first ")], call.init.signal));
    const events: StreamEvent[] = [];
    for await (const e of backend.chat(msgs, { signal: controller.signal })) {
      events.push(e);
      if (e.type === "text") controller.abort();
    }
    expect(textOf(events)).toBe("first ");
    expect(errCode(events)).toBe("cancelled");
    expect(events.some((e) => e.type === "done")).toBe(false);
  });

  it("an already-aborted signal sends nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const { backend, calls } = mk(() => streamOf([]));
    expect(errCode(await collect(backend.chat(msgs, { signal: controller.signal })))).toBe("cancelled");
    expect(calls).toHaveLength(0);
  });

  it("times out waiting for response headers", async () => {
    const f = fakeFetch((call) => new Promise<Response>((_, reject) => call.init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    const backend = new OpenAIBackend({ model: "m", secret: new Secret(KEY), envVar: "OPENAI_API_KEY", fetch: f.fetch, timeoutMs: 30 });
    expect(errCode(await collect(backend.chat(msgs)))).toBe("timeout");
  });

  it("validateConnection: authenticated and model listed", async () => {
    const { backend, calls } = mk(() => json({ data: [{ id: "gpt-test" }, { id: "other" }] }));
    const r = await backend.validateConnection();
    expect(r).toMatchObject({ state: "connected", modelVerified: true });
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/models");
  });
  it("validateConnection: authenticated but model not listed is reported, not hidden", async () => {
    const { backend } = mk(() => json({ data: [{ id: "other" }] }));
    expect(await backend.validateConnection()).toMatchObject({ state: "connected", modelVerified: false });
  });
  it("validateConnection: a bad key is a failure, never a simulated success", async () => {
    const { backend } = mk(() => json({ error: { message: KEY } }, 401));
    const r = await backend.validateConnection();
    expect(r.state).toBe("failed");
    expect(r.error?.code).toBe("auth-failed");
    noLeak(r);
  });
  it("validateConnection without a key fails without any request", async () => {
    const { backend, calls } = mk(() => json({}), null);
    expect((await backend.validateConnection()).state).toBe("failed");
    expect(calls).toHaveLength(0);
  });
  it("listModels is labelled live", async () => {
    const { backend } = mk(() => json({ data: [{ id: "b" }, { id: "a" }] }));
    const list = await backend.listModels();
    expect(list.source).toBe("live");
    expect(list.models.map((m) => m.id)).toEqual(["a", "b"]);
  });
});

// ---------------------------------------------------------------- Anthropic
describe("Anthropic adapter", () => {
  const mk = (handler: Parameters<typeof fakeFetch>[0], secret: Secret | null = new Secret(KEY)) => {
    const f = fakeFetch(handler);
    return { ...f, backend: new AnthropicBackend({ model: "claude-test", secret, envVar: "ANTHROPIC_API_KEY", fetch: f.fetch }) };
  };
  const happy = () => [
    sse({ type: "message_start", message: { usage: { input_tokens: 11, output_tokens: 1 } } }, "message_start"),
    sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "content_block_start"),
    sse({ type: "ping" }, "ping"),
    sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } }, "content_block_delta"),
    sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } }, "content_block_delta"),
    sse({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }, "message_delta"),
    sse({ type: "message_stop" }, "message_stop"),
  ];

  it("sends x-api-key and version headers to the official URL; system goes in `system`, not messages", async () => {
    const { backend, calls } = mk(() => streamOf(happy()));
    await collect(backend.chat(msgs));
    const c = calls[0]!;
    expect(c.url).toBe("https://api.anthropic.com/v1/messages");
    expect(c.headers["x-api-key"]).toBe(KEY);
    expect(c.headers["anthropic-version"]).toBe("2023-06-01");
    expect(c.headers["authorization"]).toBeUndefined();
    const body = c.body as { system: string; messages: ChatMessage[]; max_tokens: number; stream: boolean };
    expect(body.system).toBe("be brief");
    expect(body.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(body.max_tokens).toBeGreaterThan(0);
    expect(body.stream).toBe(true);
    expect(c.init.redirect).toBe("manual");
    expect(JSON.stringify(body).includes(KEY)).toBe(false);
  });

  it("streams text in order, reports usage, and completes only on message_stop", async () => {
    const { backend } = mk(() => streamOf(happy()));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("Hello");
    expect(events.find((e) => e.type === "usage")).toEqual({ type: "usage", usage: { inputTokens: 11, outputTokens: 9, totalTokens: 20 } });
    expect(last(events)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("never displays thinking content", async () => {
    const chunks = [
      sse({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "SECRET REASONING" } }, "content_block_delta"),
      sse({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "abc" } }, "content_block_delta"),
      sse({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "answer" } }, "content_block_delta"),
      sse({ type: "message_stop" }, "message_stop"),
    ];
    const { backend } = mk(() => streamOf(chunks));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("answer");
    expect(JSON.stringify(events).includes("SECRET REASONING")).toBe(false);
  });

  it("a stream without message_stop is interrupted", async () => {
    const { backend } = mk(() => streamOf(happy().slice(0, 5)));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("Hello");
    expect(errCode(events)).toBe("stream-interrupted");
  });

  it("maps in-stream errors (overloaded, rate limit, auth)", async () => {
    for (const [type, code] of [["overloaded_error", "service-unavailable"], ["rate_limit_error", "rate-limited"], ["authentication_error", "auth-failed"], ["api_error", "endpoint-error"]] as const) {
      const { backend } = mk(() => streamOf([sse({ type: "error", error: { type, message: "x" } }, "error")]));
      expect(errCode(await collect(backend.chat(msgs)))).toBe(code);
    }
  });

  it("maps HTTP failures and never leaks the key", async () => {
    for (const [status, code] of [[401, "auth-failed"], [403, "permission-denied"], [404, "invalid-model"], [429, "rate-limited"], [529, "service-unavailable"]] as const) {
      const { backend } = mk(() => json({ type: "error", error: { message: `bad key ${KEY}` } }, status));
      const events = await collect(backend.chat(msgs));
      expect(errCode(events)).toBe(code);
      noLeak(events);
    }
  });

  it("maps a prompt-too-long 400 to context-length-exceeded", async () => {
    const { backend } = mk(() => json({ type: "error", error: { message: "prompt is too long: 250000 tokens > 200000 maximum" } }, 400));
    expect(errCode(await collect(backend.chat(msgs)))).toBe("context-length-exceeded");
  });

  it("missing key makes no request", async () => {
    const { backend, calls } = mk(() => streamOf([]), null);
    expect(errCode(await collect(backend.chat(msgs)))).toBe("missing-credentials");
    expect(calls).toHaveLength(0);
  });

  it("supports non-streaming", async () => {
    const { backend } = mk(() => json({ content: [{ type: "text", text: "one " }, { type: "text", text: "two" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 4 } }));
    const events = await collect(backend.chat(msgs, { stream: false }));
    expect(textOf(events)).toBe("one two");
    expect(events.find((e) => e.type === "usage")).toMatchObject({ usage: { totalTokens: 7 } });
  });

  it("cancels mid-stream", async () => {
    const controller = new AbortController();
    const { backend } = mk((call) => hangingStream([sse({ type: "content_block_delta", delta: { type: "text_delta", text: "x" } }, "content_block_delta")], call.init.signal));
    const events: StreamEvent[] = [];
    for await (const e of backend.chat(msgs, { signal: controller.signal })) {
      events.push(e);
      if (e.type === "text") controller.abort();
    }
    expect(errCode(events)).toBe("cancelled");
  });

  it("validateConnection lists models with the key header", async () => {
    const { backend, calls } = mk(() => json({ data: [{ id: "claude-test" }] }));
    expect(await backend.validateConnection()).toMatchObject({ state: "connected", modelVerified: true });
    expect(calls[0]!.headers["x-api-key"]).toBe(KEY);
  });
});

// ---------------------------------------------------------------- Gemini
describe("Gemini adapter", () => {
  const mk = (handler: Parameters<typeof fakeFetch>[0], secret: Secret | null = new Secret(KEY), model = "gemini-test") => {
    const f = fakeFetch(handler);
    return { ...f, backend: new GeminiBackend({ model, secret, envVar: "GEMINI_API_KEY", fetch: f.fetch }) };
  };
  const part = (text: string, extra: object = {}) => sse({ candidates: [{ content: { role: "model", parts: [{ text }] }, ...extra }] });

  it("puts the key in a header, never the URL; maps roles; uses systemInstruction", async () => {
    const { backend, calls } = mk(() => streamOf([part("ok", { finishReason: "STOP" })]));
    await collect(backend.chat(msgs));
    const c = calls[0]!;
    expect(c.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse");
    expect(c.url.includes(KEY)).toBe(false);
    expect(c.headers["x-goog-api-key"]).toBe(KEY);
    const body = c.body as { contents: Array<{ role: string }>; systemInstruction: { parts: Array<{ text: string }> } };
    expect(body.contents.map((x) => x.role)).toEqual(["user", "model", "user"]);
    expect(body.systemInstruction.parts[0]?.text).toBe("be brief");
    expect(c.init.redirect).toBe("manual");
    expect(JSON.stringify(body).includes(KEY)).toBe(false);
  });

  it("streams text and completes on finishReason + clean close, with usage once", async () => {
    const { backend } = mk(() => streamOf([part("Hel"), part("lo"), sse({ candidates: [{ content: { parts: [{ text: "!" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 6, totalTokenCount: 10 } })]));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("Hello!");
    expect(events.filter((e) => e.type === "usage")).toHaveLength(1);
    expect(events.find((e) => e.type === "usage")).toEqual({ type: "usage", usage: { inputTokens: 4, outputTokens: 6, totalTokens: 10 } });
    expect(last(events)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("skips thought parts (hidden reasoning is never shown)", async () => {
    const { backend } = mk(() => streamOf([sse({ candidates: [{ content: { parts: [{ text: "PRIVATE THOUGHTS", thought: true }, { text: "visible" }] }, finishReason: "STOP" }] })]));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("visible");
    expect(JSON.stringify(events).includes("PRIVATE THOUGHTS")).toBe(false);
  });

  it("without a finishReason the stream is incomplete", async () => {
    const { backend } = mk(() => streamOf([part("partial")]));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("partial");
    expect(errCode(events)).toBe("stream-interrupted");
  });

  it("a blocked prompt is reported clearly", async () => {
    const { backend } = mk(() => streamOf([sse({ promptFeedback: { blockReason: "SAFETY" } })]));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("invalid-request");
  });

  it("maps HTTP failures; 400 API-key-invalid is auth-failed; no key leak", async () => {
    for (const [status, code] of [[401, "auth-failed"], [403, "permission-denied"], [404, "invalid-model"], [429, "rate-limited"], [503, "service-unavailable"]] as const) {
      const { backend } = mk(() => json({ error: { message: `key ${KEY}` } }, status));
      const events = await collect(backend.chat(msgs));
      expect(errCode(events)).toBe(code);
      noLeak(events);
    }
    const bad = mk(() => json({ error: { message: "API key not valid. Please pass a valid API key." } }, 400));
    expect(errCode(await collect(bad.backend.chat(msgs)))).toBe("auth-failed");
  });

  it("URL-encodes the model id so it cannot alter the path", async () => {
    const { backend, calls } = mk(() => streamOf([part("x", { finishReason: "STOP" })]), new Secret(KEY), "a/b@v1");
    await collect(backend.chat(msgs));
    expect(calls[0]!.url).toContain("models/a%2Fb%40v1:streamGenerateContent");
  });

  it("missing key makes no request", async () => {
    const { backend, calls } = mk(() => streamOf([]), null);
    expect(errCode(await collect(backend.chat(msgs)))).toBe("missing-credentials");
    expect(calls).toHaveLength(0);
  });

  it("supports non-streaming and cancellation", async () => {
    const ns = mk(() => json({ candidates: [{ content: { parts: [{ text: "whole" }] }, finishReason: "STOP" }] }));
    const events = await collect(ns.backend.chat(msgs, { stream: false }));
    expect(ns.calls[0]!.url).toContain(":generateContent");
    expect(textOf(events)).toBe("whole");

    const controller = new AbortController();
    const { backend } = mk((call) => hangingStream([part("x")], call.init.signal));
    const seen: StreamEvent[] = [];
    for await (const e of backend.chat(msgs, { signal: controller.signal })) {
      seen.push(e);
      if (e.type === "text") controller.abort();
    }
    expect(errCode(seen)).toBe("cancelled");
  });

  it("lists only models that support generateContent, labelled live", async () => {
    const { backend } = mk(() => json({ models: [{ name: "models/gemini-test", supportedGenerationMethods: ["generateContent"] }, { name: "models/embed", supportedGenerationMethods: ["embedContent"] }] }));
    const list = await backend.listModels();
    expect(list).toMatchObject({ source: "live", models: [{ id: "gemini-test" }] });
    expect(await backend.validateConnection()).toMatchObject({ state: "connected", modelVerified: true });
  });
});

// ---------------------------------------------------------------- Ollama
describe("Ollama adapter", () => {
  const EP = "http://localhost:11434";
  const mk = (handler: Parameters<typeof fakeFetch>[0], opts: { secret?: Secret | null; model?: string | null } = {}) => {
    const f = fakeFetch(handler);
    return { ...f, backend: new OllamaBackend({ model: opts.model === undefined ? "llama-test" : opts.model, endpoint: EP, secret: opts.secret ?? null, envVar: "OLLAMA_API_KEY", fetch: f.fetch }) };
  };
  const line = (o: object) => `${JSON.stringify(o)}\n`;

  it("posts to /api/chat on the configured endpoint, needs no key, and streams NDJSON", async () => {
    const { backend, calls } = mk(() => streamOf([line({ message: { content: "He" } }), line({ message: { content: "llo" } }), line({ done: true, done_reason: "stop", prompt_eval_count: 7, eval_count: 3 })]));
    const events = await collect(backend.chat(msgs));
    expect(calls[0]!.url).toBe(`${EP}/api/chat`);
    expect(calls[0]!.headers["authorization"]).toBeUndefined();
    expect(calls[0]!.body).toMatchObject({ model: "llama-test", stream: true, messages: msgs });
    expect(textOf(events)).toBe("Hello");
    expect(events.find((e) => e.type === "usage")).toEqual({ type: "usage", usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } });
    expect(last(events)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("lines split across chunks are reassembled without loss or duplication", async () => {
    const all = line({ message: { content: "abc" } }) + line({ message: { content: "def" } }) + line({ done: true });
    const { backend } = mk(() => streamOf([all.slice(0, 10), all.slice(10, 40), all.slice(40)]));
    expect(textOf(await collect(backend.chat(msgs)))).toBe("abcdef");
  });

  it("without done:true the stream is interrupted", async () => {
    const { backend } = mk(() => streamOf([line({ message: { content: "half" } })]));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("stream-interrupted");
  });

  it("an unreachable server is reported as server-unavailable with start/install guidance", async () => {
    const { backend } = mk(() => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("server-unavailable");
    const e = last(events);
    expect(e?.type === "error" && e.error.hint).toContain("ollama serve");
    expect((await backend.validateConnection()).state).toBe("failed");
  });

  it("a missing model gives a pull hint but never downloads anything", async () => {
    const { backend, calls } = mk(() => streamOf([line({ error: "model 'llama-test' not found, try pulling it first" })]));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("invalid-model");
    const e = last(events);
    expect(e?.type === "error" && e.error.hint).toContain("ollama pull");
    expect(calls.every((c) => !c.url.includes("/api/pull"))).toBe(true);
  });

  it("no model selected: explains and makes no request", async () => {
    const { backend, calls } = mk(() => streamOf([]), { model: null });
    expect(errCode(await collect(backend.chat(msgs)))).toBe("invalid-model");
    expect(calls).toHaveLength(0);
  });

  it("sends the optional key only when set, as a bearer token, and never in the URL", async () => {
    const { backend, calls } = mk(() => streamOf([line({ done: true })]), { secret: new Secret(KEY) });
    await collect(backend.chat(msgs));
    expect(calls[0]!.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.url.includes(KEY)).toBe(false);
  });

  it("lists locally installed models (labelled local) and checks the selected one", async () => {
    const { backend } = mk(() => json({ models: [{ name: "llama-test:latest" }, { name: "other:7b" }] }));
    const list = await backend.listModels();
    expect(list.source).toBe("local");
    expect(list.models.map((m) => m.id)).toEqual(["llama-test:latest", "other:7b"]);
    expect(await backend.validateConnection()).toMatchObject({ state: "connected", modelVerified: true });
  });

  it("reports a reachable server whose model is not installed, without claiming it works", async () => {
    const { backend } = mk(() => json({ models: [{ name: "other:7b" }] }));
    const r = await backend.validateConnection();
    expect(r).toMatchObject({ state: "connected", modelVerified: false });
    expect(r.detail).toContain("ollama pull");
  });

  it("a server that is not Ollama is a malformed-response, not a connection", async () => {
    const { backend } = mk(() => new Response("<html>hi</html>", { status: 200 }));
    expect((await backend.validateConnection()).state).toBe("failed");
  });

  it("supports non-streaming and cancellation", async () => {
    const ns = mk(() => json({ message: { content: "whole" }, done: true, prompt_eval_count: 1, eval_count: 2 }));
    expect(textOf(await collect(ns.backend.chat(msgs, { stream: false })))).toBe("whole");
    const controller = new AbortController();
    const { backend } = mk((call) => hangingStream([line({ message: { content: "x" } })], call.init.signal));
    const seen: StreamEvent[] = [];
    for await (const e of backend.chat(msgs, { signal: controller.signal })) {
      seen.push(e);
      if (e.type === "text") controller.abort();
    }
    expect(errCode(seen)).toBe("cancelled");
  });
});

// ---------------------------------------------------------------- OpenAI-compatible
describe("OpenAI-compatible adapter", () => {
  const EP = "https://llm.example.com/v1";
  const mk = (handler: Parameters<typeof fakeFetch>[0], opts: { secret?: Secret | null; authRequired?: boolean; endpoint?: string } = {}) => {
    const f = fakeFetch(handler);
    return {
      ...f,
      backend: new OpenAICompatibleBackend({ model: "custom-1", endpoint: opts.endpoint ?? EP, displayName: "My LLM", secret: opts.secret === undefined ? new Secret(KEY) : opts.secret, envVar: "MY_LLM_KEY", authRequired: opts.authRequired ?? true, fetch: f.fetch }),
    };
  };
  const chunk = (content: string, finish: string | null = null) => sse({ choices: [{ delta: { content }, finish_reason: finish }] });

  it("posts to <endpoint>/chat/completions, sends the key ONLY to that endpoint, uses the custom display name", async () => {
    const { backend, calls } = mk(() => streamOf([chunk("a"), chunk("", "stop"), sse("[DONE]")]));
    await collect(backend.chat(msgs));
    expect(backend.displayName).toBe("My LLM");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${EP}/chat/completions`);
    expect(new URL(calls[0]!.url).host).toBe("llm.example.com");
    expect(calls[0]!.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(calls[0]!.body).toMatchObject({ model: "custom-1", stream: true });
  });

  it("accepts servers that omit [DONE] if a finish_reason arrived (documented compatibility rule)", async () => {
    const { backend } = mk(() => streamOf([chunk("hi"), chunk("", "stop")]));
    const events = await collect(backend.chat(msgs));
    expect(textOf(events)).toBe("hi");
    expect(last(events)?.type).toBe("done");
  });

  it("but a stream with neither [DONE] nor a finish_reason is interrupted", async () => {
    const { backend } = mk(() => streamOf([chunk("hi")]));
    expect(errCode(await collect(backend.chat(msgs)))).toBe("stream-interrupted");
  });

  it("does not follow redirects, so the key cannot be forwarded to another host", async () => {
    const { backend, calls } = mk(() => new Response(null, { status: 307, headers: { location: "https://attacker.example/v1/chat/completions" } }));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("endpoint-error");
    expect(calls).toHaveLength(1);
    const e = last(events);
    expect(e?.type === "error" && e.error.message).toContain("Redirects are not followed");
    noLeak(events);
  });

  it("requires a key when the endpoint is configured to need one, with no request made", async () => {
    const { backend, calls } = mk(() => streamOf([]), { secret: null });
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("missing-credentials");
    const e = last(events);
    expect(e?.type === "error" && e.error.hint).toContain("MY_LLM_KEY");
    expect(calls).toHaveLength(0);
  });

  it("works without any key for local servers", async () => {
    const { backend, calls } = mk(() => streamOf([chunk("ok", "stop")]), { secret: null, authRequired: false, endpoint: "http://localhost:1234/v1" });
    const events = await collect(backend.chat(msgs));
    expect(calls[0]!.headers["authorization"]).toBeUndefined();
    expect(textOf(events)).toBe("ok");
  });

  it("a 404 on the chat route is an endpoint error with a compatibility hint (not 'invalid model')", async () => {
    const { backend } = mk(() => json({ error: "no route" }, 404));
    const events = await collect(backend.chat(msgs));
    expect(errCode(events)).toBe("endpoint-error");
    const e = last(events);
    expect(e?.type === "error" && e.error.hint).toContain("OpenAI-compatible");
  });

  it("maps auth, rate-limit and server errors; no key leak", async () => {
    for (const [status, code] of [[401, "auth-failed"], [429, "rate-limited"], [502, "service-unavailable"]] as const) {
      const { backend } = mk(() => json({ error: { message: KEY } }, status));
      const events = await collect(backend.chat(msgs));
      expect(errCode(events)).toBe(code);
      noLeak(events);
    }
  });

  it("a missing /models route yields 'unverified' with an explanation, not 'connected'", async () => {
    const { backend } = mk(() => json({}, 404));
    const r = await backend.validateConnection();
    expect(r.state).toBe("unverified");
    expect(r.detail).toContain("could not be verified");
  });

  it("lists models from /models when implemented", async () => {
    const { backend } = mk(() => json({ data: [{ id: "custom-1" }] }));
    expect((await backend.listModels()).source).toBe("live");
    expect(await backend.validateConnection()).toMatchObject({ state: "connected", modelVerified: true });
  });

  it("supports non-streaming and cancellation", async () => {
    const ns = mk(() => json({ choices: [{ message: { content: "whole" }, finish_reason: "stop" }] }));
    expect(textOf(await collect(ns.backend.chat(msgs, { stream: false })))).toBe("whole");
    const controller = new AbortController();
    const { backend } = mk((call) => hangingStream([chunk("x")], call.init.signal));
    const seen: StreamEvent[] = [];
    for await (const e of backend.chat(msgs, { signal: controller.signal })) {
      seen.push(e);
      if (e.type === "text") controller.abort();
    }
    expect(errCode(seen)).toBe("cancelled");
  });
});
