import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import type { ChatBackend } from "../src/providers/backend";
import { providerError } from "../src/providers/errors";
import type { ChatMessage, StreamEvent } from "../src/providers/types";
import { startChat } from "./helpers/harness";

const FAST = { network: { requestTimeoutSeconds: 120, retry: { maxAttempts: 3, baseDelayMs: 100 } } } as const;

function flaky(failures: number, code: "rate-limited" | "auth-failed" = "rate-limited"): ChatBackend & { calls: number } {
  const base = new MockBackend();
  const b = Object.assign(Object.create(base) as ChatBackend, {
    calls: 0,
    chat: async function* (_m: readonly ChatMessage[]): AsyncGenerator<StreamEvent> {
      b.calls += 1;
      if (b.calls <= failures) {
        yield { type: "error", error: { ...providerError("mock", code), retryAfterSeconds: 0.01 } };
        return;
      }
      yield { type: "text", text: "recovered " };
      yield { type: "text", text: "fine" };
      yield { type: "usage", usage: { inputTokens: 7, outputTokens: 2 } };
      yield { type: "done" };
    },
  });
  return b;
}

async function chat(lines: string[], opts: Parameters<typeof startChat>[0] = {}): Promise<ReturnType<typeof startChat>> {
  const h = startChat(opts);
  h.input.write(`${lines.join("\n")}\n`);
  h.input.end();
  await h.done;
  return h;
}

describe("retry in the chat loop", () => {
  it("retries a transient failure, tells the user, and records the turn exactly once", async () => {
    const b = flaky(2);
    const h = await chat(["hello"], { backend: b, config: FAST });
    expect(b.calls).toBe(3);
    expect(h.text()).toContain("Retrying in");
    expect(h.text()).toContain("attempt 2 of 3");
    expect(h.text()).toContain("recovered fine");
    expect(h.session.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(h.session.messages[0]?.content).toBe("hello");
    expect(h.session.usageSummary().requests).toBe(1);
  });
  it("gives up after the configured attempts and keeps the user's message out of history with a resend hint", async () => {
    const b = flaky(99);
    const h = await chat(["hello"], { backend: b, config: { network: { requestTimeoutSeconds: 120, retry: { maxAttempts: 2, baseDelayMs: 100 } } } });
    expect(b.calls).toBe(2);
    expect(h.text()).toContain("Rate limit");
    expect(h.text()).toContain("not added to the conversation");
    expect(h.session.messages).toHaveLength(0);
  });
  it("retry can be switched off", async () => {
    const b = flaky(1);
    const h = await chat(["hello"], { backend: b, config: { network: { requestTimeoutSeconds: 120, retry: { maxAttempts: 1, baseDelayMs: 100 } } } });
    expect(b.calls).toBe(1);
    expect(h.text()).not.toContain("Retrying");
  });
  it("does not retry non-transient errors", async () => {
    const b = flaky(5, "auth-failed");
    await chat(["hello"], { backend: b, config: FAST });
    expect(b.calls).toBe(1);
  });
});

describe("context budget in the chat loop", () => {
  const tiny = { context: { windowSize: 1_000, warnAtPercent: 30, replyReserve: 100, compaction: { enabled: true, thresholdPercent: 60, keepRecentMessages: 2 } } } as const;

  it("refuses an oversized request, sends nothing, and says how to recover", async () => {
    const b = new MockBackend();
    const h = await chat(["word ".repeat(1_000)], { backend: b, config: tiny });
    expect(b.requests).toHaveLength(0);
    expect(h.text().replace(/\s+/g, " ")).toContain("It was not sent");
    expect(h.text()).toContain("/compact");
    expect(h.text()).toContain("not added to the conversation");
    expect(h.session.messages).toHaveLength(0);
  });
  it("warns before the window fills, once per level, and still sends", async () => {
    const b = new MockBackend({ replies: ["ok"] });
    const h = await chat(["a ".repeat(500), "b ".repeat(5), "c ".repeat(5)], { backend: b, config: tiny });
    expect(b.requests.length).toBeGreaterThanOrEqual(2);
    const warnings = h.text().match(/of the usable context window \(estimated\)/g) ?? [];
    expect(warnings).toHaveLength(1);
  });
  it("sends the system prompt and compaction note as one leading system message", async () => {
    const b = new MockBackend({ replies: ["ok"] });
    await chat(["hi"], { backend: b, config: { systemPrompt: "Be terse." } });
    expect(b.requests[0]?.messages[0]).toEqual({ role: "system", content: "Be terse." });
    expect(b.requests[0]?.messages[1]).toEqual({ role: "user", content: "hi" });
  });
  it("explains a provider context-length error with the next steps", async () => {
    const b = new MockBackend({ failWith: providerError("mock", "context-length-exceeded") });
    const h = await chat(["hi"], { backend: b });
    expect(h.text()).toContain("/compact");
  });
  it("records zg's estimate separately from provider-reported usage", async () => {
    const b = new MockBackend({ replies: ["ok"], usage: { inputTokens: 11, outputTokens: 3 } });
    const h = await chat(["hi", "/usage"], { backend: b });
    const u = h.session.usageSummary();
    expect(u.estimatedInput.requests).toBe(1);
    expect(u.totals.inputTokens).toBe(11);
    expect(h.text()).toContain("not provider-reported");
  });
});

describe("/context and /compact", () => {
  const turns = (n: number): string[] => Array.from({ length: n }, (_, i) => `message number ${i + 1}`);
  const cfg = { context: { windowSize: 100_000, warnAtPercent: 75, replyReserve: 1_000, compaction: { enabled: true, thresholdPercent: 85, keepRecentMessages: 4 } } } as const;

  it("/context shows window, basis, messages and compaction status", async () => {
    const h = await chat(["hi", "/context"], { backend: new MockBackend({ replies: ["ok"] }), config: cfg });
    const t = h.text();
    expect(t).toContain("Context");
    expect(t).toContain("100,000 tokens");
    expect(t).toContain("estimated");
    expect(t).toContain("2 active");
    expect(t).toContain("not used in this session");
  });
  it("/compact previews without changing anything", async () => {
    const h = await chat([...turns(5), "/compact"], { backend: new MockBackend({ replies: ["ok"] }), config: cfg });
    expect(h.text()).toContain("Compaction preview");
    expect(h.text()).toContain("nothing has been changed");
    expect(h.session.messages).toHaveLength(10);
    expect(h.session.archive).toHaveLength(0);
  });
  it("/compact with too little history says so", async () => {
    const h = await chat(["hi", "/compact"], { backend: new MockBackend(), config: cfg });
    expect(h.text()).toContain("Nothing to compact");
  });
  it("/compact excerpt works with no provider connected and needs no network", async () => {
    // Build history with a backend, then drop the provider.
    const b = new MockBackend({ replies: ["ok"] });
    const h = startChat({ backend: b, config: cfg });
    h.input.write(`${turns(5).join("\n")}\n/disconnect\n/compact excerpt\n/context\n/history archive\n`);
    h.input.end();
    await h.done;
    expect(h.session.messages).toHaveLength(4);
    expect(h.session.archive).toHaveLength(6);
    expect(h.text()).toContain("not a summary");
    expect(h.text()).toContain("excerpts only");
    expect(h.text()).toContain("6 archived");
    expect(h.text()).toContain("message number 1");
  });
  it("/compact ai asks the provider to summarise and labels the result", async () => {
    const b = new MockBackend({ replies: (_r, call) => (call <= 5 ? "ok" : "- decision: use sqlite") });
    const h = startChat({ backend: b, config: cfg });
    h.input.write(`${turns(5).join("\n")}\n/compact ai\n`);
    h.input.end();
    await h.done;
    expect(h.text()).toContain("Summarised by the AI model");
    expect(h.session.compaction?.note).toContain("decision: use sqlite");
    expect(h.session.messages).toHaveLength(4);
  });
  it("/compact ai without a provider refuses and fabricates nothing", async () => {
    const h = await chat(["/compact ai"], { unconfigured: true, config: cfg });
    expect(h.text()).toContain("No provider is connected");
    expect(h.session.compaction).toBeNull();
  });
  it("/compact ai failing leaves history untouched", async () => {
    const b = new MockBackend({ replies: (_r, call) => (call <= 5 ? "ok" : ""), failWith: undefined });
    const h = startChat({ backend: b, config: cfg });
    h.input.write(`${turns(5).join("\n")}\n/compact ai\n`);
    h.input.end();
    await h.done;
    expect(h.session.messages).toHaveLength(10);
    expect(h.session.compaction).toBeNull();
    expect(h.text()).toContain("Nothing was changed");
  });
  it("/compact is refused when disabled in config", async () => {
    const h = await chat(["/compact"], { backend: new MockBackend(), config: { context: { ...cfg.context, compaction: { enabled: false, thresholdPercent: 85, keepRecentMessages: 4 } } } });
    expect(h.text()).toContain("turned off");
  });
  it("after compaction the next request carries the labelled note and the latest messages", async () => {
    const b = new MockBackend({ replies: ["ok"] });
    const h = startChat({ backend: b, config: cfg });
    h.input.write(`${turns(5).join("\n")}\n/compact excerpt\nfollow up\n`);
    h.input.end();
    await h.done;
    const last = b.requests.at(-1)!;
    expect(last.messages[0]?.role).toBe("system");
    expect(last.messages[0]?.content).toContain("message number 1");
    expect(last.messages.at(-1)?.content).toBe("follow up");
    expect(last.messages.map((m) => m.role).slice(1)).toEqual(["user", "assistant", "user", "assistant", "user"]);
  });
  it("/clear also clears compaction state", async () => {
    const h = startChat({ backend: new MockBackend({ replies: ["ok"] }), config: cfg });
    h.input.write(`${turns(5).join("\n")}\n/compact excerpt\n/clear\n`);
    h.input.end();
    await h.done;
    expect(h.session.compaction).toBeNull();
    expect(h.session.archive).toHaveLength(0);
  });
});

describe("streamed output in the chat loop", () => {
  it("wraps long streamed replies and never duplicates text", async () => {
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const b = new MockBackend({ replies: [words], chunkSize: 7 });
    const h = await chat(["go"], { backend: b });
    const body = h.text().split("\n").filter((l) => l.startsWith("    word"));
    expect(body.length).toBeGreaterThan(2);
    for (const l of body) expect(l.length).toBeLessThan(80);
    expect(body.join(" ").replace(/\s+/g, " ").trim()).toBe(words);
    expect(h.session.messages[1]?.content).toBe(words);
  });
  it("shows an explicit notice for an empty reply and stores nothing", async () => {
    const b = new MockBackend({ replies: [""] });
    const h = await chat(["go"], { backend: b });
    expect(h.text()).toContain("empty reply");
    expect(h.session.messages).toHaveLength(0);
  });
});
