import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { runTurn } from "../src/chat/engine";
import type { ChatBackend } from "../src/providers/backend";
import { providerError } from "../src/providers/errors";
import type { ChatMessage, StreamEvent } from "../src/providers/types";
import { StreamController } from "../src/streaming/stream-controller";
import { canRetry, DEFAULT_RETRY_POLICY, retryDelayMs } from "../src/streaming/stream-errors";
import { streamResponse, type StreamRequest } from "../src/streaming/stream-engine";
import { EventOrder, isTerminalEvent, validateProviderEvent, type UnifiedStreamEvent } from "../src/streaming/stream-event";

const MSGS: ChatMessage[] = [{ role: "user", content: "hi" }];
const noSleep = async (): Promise<void> => undefined;

async function run(backend: ChatBackend, req: Partial<StreamRequest> = {}): Promise<UnifiedStreamEvent[]> {
  const out: UnifiedStreamEvent[] = [];
  for await (const e of streamResponse(backend, MSGS, { stream: true, sleep: noSleep, ...req })) out.push(e);
  return out;
}
const types = (events: UnifiedStreamEvent[]): string[] => events.map((e) => e.type);
const last = (events: UnifiedStreamEvent[]): UnifiedStreamEvent => events[events.length - 1] as UnifiedStreamEvent;

/** A backend that yields exactly the given (possibly malformed) raw events. */
function scripted(events: unknown[], opts: { hang?: boolean; throwAfter?: Error } = {}): ChatBackend {
  const base = new MockBackend();
  return Object.assign(Object.create(base) as ChatBackend, {
    id: "scripted",
    model: "m",
    chat: async function* (_m: readonly ChatMessage[], o?: { signal?: AbortSignal }): AsyncGenerator<StreamEvent> {
      for (const e of events) yield e as StreamEvent;
      if (opts.throwAfter) throw opts.throwAfter;
      if (opts.hang) await new Promise<void>(() => undefined); // ignores the abort signal on purpose
      void o;
    },
  });
}

describe("validateProviderEvent", () => {
  it("accepts well-formed events", () => {
    expect(validateProviderEvent({ type: "text", text: "a" })).toEqual({ type: "text", text: "a" });
    expect(validateProviderEvent({ type: "usage", usage: { inputTokens: 3 } })).toEqual({ type: "usage", usage: { inputTokens: 3 } });
    expect(validateProviderEvent({ type: "done", finishReason: "length" })).toEqual({ type: "done", finishReason: "length" });
    expect(validateProviderEvent({ type: "done", finishReason: "bogus" })).toEqual({ type: "done" });
  });
  it("rejects malformed events", () => {
    for (const bad of [null, 5, "x", {}, { type: "text" }, { type: "text", text: 1 }, { type: "nope" }, { type: "usage", usage: { inputTokens: -1 } }, { type: "usage", usage: { inputTokens: NaN } }, { type: "usage" }, { type: "error", error: { code: "x" } }]) {
      expect(validateProviderEvent(bad)).toBeNull();
    }
  });
});

describe("EventOrder", () => {
  it("requires start first, allows one terminal, drops the rest", () => {
    const o = new EventOrder();
    expect(o.accept({ type: "text_delta", text: "a", index: 0 })).toBe(false);
    expect(o.accept({ type: "stream_start", provider: "p", model: null, streaming: true })).toBe(true);
    expect(o.accept({ type: "stream_start", provider: "p", model: null, streaming: true })).toBe(false);
    expect(o.accept({ type: "text_delta", text: "a", index: 0 })).toBe(true);
    expect(o.accept({ type: "stream_cancelled", partialText: "a" })).toBe(true);
    expect(o.terminated).toBe(true);
    expect(o.accept({ type: "text_delta", text: "b", index: 1 })).toBe(false);
    expect(isTerminalEvent({ type: "stream_cancelled", partialText: "" })).toBe(true);
  });
});

describe("streamResponse", () => {
  it("emits start, ordered deltas, usage and one complete event", async () => {
    const ev = await run(new MockBackend({ replies: ["Hello world"], chunkSize: 4, usage: { inputTokens: 5, outputTokens: 2 } }));
    expect(ev[0]?.type).toBe("stream_start");
    const deltas = ev.filter((e) => e.type === "text_delta");
    expect(deltas.map((d) => (d.type === "text_delta" ? d.index : -1))).toEqual([0, 1, 2]);
    const done = last(ev);
    expect(done.type).toBe("stream_complete");
    if (done.type === "stream_complete") {
      expect(done.text).toBe("Hello world");
      expect(done.chunks).toBe(3);
      expect(done.usage).toEqual({ inputTokens: 5, outputTokens: 2 });
    }
    expect(ev.filter((e) => isTerminalEvent(e))).toHaveLength(1);
  });
  it("never emits the same chunk twice", async () => {
    const ev = await run(new MockBackend({ replies: ["abcdef"], chunkSize: 2 }));
    const text = ev.filter((e) => e.type === "text_delta").map((e) => (e.type === "text_delta" ? e.text : "")).join("");
    expect(text).toBe("abcdef");
  });
  it("completes with empty text for an empty reply (caller decides how to show it)", async () => {
    const ev = await run(scripted([{ type: "done" }]));
    const done = last(ev);
    expect(done.type === "stream_complete" && done.text === "").toBe(true);
  });
  it("reports a provider error with the partial text", async () => {
    const err = providerError("scripted", "auth-failed");
    const ev = await run(scripted([{ type: "text", text: "par" }, { type: "error", error: err }]));
    const end = last(ev);
    expect(end.type).toBe("stream_error");
    if (end.type === "stream_error") {
      expect(end.error.code).toBe("auth-failed");
      expect(end.partialText).toBe("par");
    }
  });
  it("treats a stream that ends without done as interrupted", async () => {
    const end = last(await run(scripted([{ type: "text", text: "x" }])));
    expect(end.type === "stream_error" && end.error.code === "stream-interrupted").toBe(true);
  });
  it("converts a thrown backend failure into an error event without leaking the message", async () => {
    const end = last(await run(scripted([{ type: "text", text: "x" }], { throwAfter: new Error("Bearer sk-SECRET") })));
    expect(end.type).toBe("stream_error");
    expect(JSON.stringify(end)).not.toContain("sk-SECRET");
  });
  it("drops malformed events and still completes", async () => {
    const ev = await run(scripted([{ type: "text", text: 7 }, null, { type: "text", text: "ok" }, { type: "weird" }, { type: "done" }]));
    const end = last(ev);
    expect(end.type === "stream_complete" && end.text === "ok" && end.ignoredEvents === 3).toBe(true);
  });
  it("fails with malformed-response when an endpoint sends only garbage", async () => {
    const end = last(await run(scripted(Array.from({ length: 30 }, () => ({ type: "garbage" })))));
    expect(end.type === "stream_error" && end.error.code === "malformed-response").toBe(true);
  });
  it("ignores events after the terminal event", async () => {
    const ev = await run(scripted([{ type: "text", text: "a" }, { type: "done" }, { type: "text", text: "late" }]));
    expect(ev.filter((e) => e.type === "text_delta")).toHaveLength(1);
  });
  it("cancels mid-stream when the user aborts, keeping partial text for display only", async () => {
    const ac = new AbortController();
    const out: UnifiedStreamEvent[] = [];
    for await (const e of streamResponse(new MockBackend({ replies: ["abcdef"], chunkSize: 2, stallAfterChunks: 1 }), MSGS, { stream: true, signal: ac.signal })) {
      out.push(e);
      if (e.type === "text_delta") ac.abort();
    }
    const end = last(out);
    expect(end.type).toBe("stream_cancelled");
    if (end.type === "stream_cancelled") expect(end.partialText).toBe("ab");
  });
  it("cancels even when the backend ignores its abort signal", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const end = last(await run(scripted([{ type: "text", text: "a" }], { hang: true }), { signal: ac.signal }));
    expect(end.type).toBe("stream_cancelled");
  });
  it("times out an idle stream (even if the backend ignores abort) with a timeout error", async () => {
    const end = last(await run(scripted([{ type: "text", text: "a" }], { hang: true }), { idleTimeoutMs: 30, retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 1 } }));
    expect(end.type === "stream_error" && end.error.code === "timeout").toBe(true);
  });
  it("is already cancelled if the signal was aborted before starting", async () => {
    const ac = new AbortController();
    ac.abort();
    const backend = new MockBackend();
    const ev = await run(backend, { signal: ac.signal });
    expect(last(ev).type).toBe("stream_cancelled");
    expect(backend.requests).toHaveLength(0);
  });
  it("stops the backend when the consumer abandons the generator", async () => {
    let sawAbort = false;
    const backend = scripted([]);
    (backend as { chat: ChatBackend["chat"] }).chat = async function* (_m, o) {
      o?.signal?.addEventListener("abort", () => { sawAbort = true; });
      yield { type: "text", text: "a" };
      await new Promise<void>(() => undefined);
    };
    for await (const e of streamResponse(backend, MSGS, { stream: true })) if (e.type === "text_delta") break;
    await new Promise((r) => setTimeout(r, 10));
    expect(sawAbort).toBe(true);
  });
});

describe("retry", () => {
  const rate = providerError("mock", "rate-limited");
  it("canRetry only for transient errors before any text, within attempts", () => {
    expect(canRetry(rate, false, 1, DEFAULT_RETRY_POLICY)).toBe(true);
    expect(canRetry(rate, true, 1, DEFAULT_RETRY_POLICY)).toBe(false);
    expect(canRetry(rate, false, 3, DEFAULT_RETRY_POLICY)).toBe(false);
    expect(canRetry(providerError("m", "auth-failed"), false, 1, DEFAULT_RETRY_POLICY)).toBe(false);
    expect(canRetry({ ...rate, retryAfterSeconds: 999 }, false, 1, DEFAULT_RETRY_POLICY)).toBe(false);
  });
  it("backs off exponentially, honours Retry-After and caps", () => {
    const p = { maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 1000 };
    expect(retryDelayMs(rate, 1, p, () => 0.5)).toBe(100);
    expect(retryDelayMs(rate, 3, p, () => 0.5)).toBe(400);
    expect(retryDelayMs(rate, 9, p, () => 0.5)).toBe(1000);
    expect(retryDelayMs({ ...rate, retryAfterSeconds: 2 }, 1, p, () => 0.5)).toBe(1000);
    expect(retryDelayMs({ ...rate, retryAfterSeconds: 0.25 }, 1, p, () => 0.5)).toBe(250);
  });
  it("retries a transient failure, notifies, and delivers the text exactly once", async () => {
    let calls = 0;
    const backend = scripted([]);
    (backend as { chat: ChatBackend["chat"] }).chat = async function* () {
      calls += 1;
      if (calls < 3) yield { type: "error", error: rate };
      else yield* [{ type: "text", text: "ok" } as const, { type: "done" } as const];
    };
    const delays: number[] = [];
    const ev = await run(backend, { retry: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 100 }, sleep: async (ms) => void delays.push(ms), random: () => 0.5 });
    expect(types(ev)).toEqual(["stream_start", "stream_retry", "stream_retry", "text_delta", "stream_complete"]);
    expect(delays).toEqual([10, 20]);
    const end = last(ev);
    expect(end.type === "stream_complete" && end.attempts === 3 && end.text === "ok").toBe(true);
  });
  it("gives up after maxAttempts and reports the last error", async () => {
    const backend = scripted([{ type: "error", error: rate }]);
    const end = last(await run(backend, { retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 5 } }));
    expect(end.type === "stream_error" && end.attempts === 2 && end.error.code === "rate-limited").toBe(true);
  });
  it("never retries after text was shown (no duplicated output)", async () => {
    const backend = scripted([{ type: "text", text: "partial" }, { type: "error", error: rate }]);
    const ev = await run(backend, { retry: { maxAttempts: 5, baseDelayMs: 1, maxDelayMs: 5 } });
    expect(types(ev)).toEqual(["stream_start", "text_delta", "stream_error"]);
  });
  it("does not retry auth errors", async () => {
    const ev = await run(scripted([{ type: "error", error: providerError("s", "auth-failed") }]));
    expect(types(ev)).toEqual(["stream_start", "stream_error"]);
  });
  it("retries after an idle timeout with a fresh attempt", async () => {
    let calls = 0;
    const backend = scripted([]);
    (backend as { chat: ChatBackend["chat"] }).chat = async function* () {
      calls += 1;
      if (calls === 1) await new Promise<void>(() => undefined);
      yield { type: "text", text: "ok" };
      yield { type: "done" };
    };
    const end = last(await run(backend, { idleTimeoutMs: 30, retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 5 } }));
    expect(end.type === "stream_complete" && end.text === "ok" && end.attempts === 2).toBe(true);
  });
  it("cancelling during the backoff wait stops without another request", async () => {
    const ac = new AbortController();
    let calls = 0;
    const backend = scripted([]);
    (backend as { chat: ChatBackend["chat"] }).chat = async function* () {
      calls += 1;
      yield { type: "error", error: rate };
    };
    const end = last(await run(backend, { signal: ac.signal, sleep: async () => ac.abort(), retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 } }));
    expect(end.type).toBe("stream_cancelled");
    expect(calls).toBe(1);
  });
});

describe("runTurn compatibility wrapper", () => {
  it("is single-attempt by default and reports attempts", async () => {
    const backend = new MockBackend({ replies: ["hi"] });
    const r = await runTurn(backend, MSGS, { signal: new AbortController().signal, stream: true });
    expect(r.status === "complete" && r.attempts === 1).toBe(true);
  });
  it("does not retry unless a policy is given", async () => {
    let calls = 0;
    const backend = scripted([]);
    (backend as { chat: ChatBackend["chat"] }).chat = async function* () {
      calls += 1;
      yield { type: "error", error: providerError("s", "rate-limited") };
    };
    const r = await runTurn(backend, MSGS, { signal: new AbortController().signal, stream: true });
    expect(r.status).toBe("failed");
    expect(calls).toBe(1);
  });
});

describe("StreamController", () => {
  it("cancels on outer abort and cleans up", async () => {
    const ac = new AbortController();
    const c = new StreamController(ac.signal);
    ac.abort();
    expect(await c.aborted).toBe("cancelled");
    expect(c.signal.aborted).toBe(true);
    c.dispose();
  });
  it("times out when idle and can be reset by activity", async () => {
    const c = new StreamController();
    c.touch(40);
    await new Promise((r) => setTimeout(r, 20));
    c.touch(40);
    await new Promise((r) => setTimeout(r, 25));
    expect(c.state).toBe("active");
    expect(await c.aborted).toBe("timed-out");
    c.dispose();
  });
});
