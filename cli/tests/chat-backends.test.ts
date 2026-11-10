import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { UNCONFIGURED_MESSAGE, UnconfiguredBackend } from "../src/chat/backends/unconfigured-backend";
import { BackendUnavailableError, isAbortError, type ChatBackend } from "../src/chat/chat-backend";
import { ChatSession } from "../src/chat/session";

async function collect(backend: ChatBackend, session: ChatSession, signal = new AbortController().signal): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of backend.send({ messages: session.messages, signal })) out.push(chunk.text);
  return out;
}
function sessionWith(text: string): ChatSession {
  const s = new ChatSession();
  s.add("user", text);
  return s;
}

describe("UnconfiguredBackend", () => {
  it("is not ready and echoes the configured selection without connecting", () => {
    const b = new UnconfiguredBackend({ provider: "acme", model: "m1" });
    expect(b.status()).toMatchObject({ id: "unconfigured", ready: false, provider: "acme", model: "m1" });
    expect(new UnconfiguredBackend().status().provider).toBeNull();
  });

  it("never produces a reply: it throws BackendUnavailableError with an explanation", async () => {
    await expect(collect(new UnconfiguredBackend(), sessionWith("hi"))).rejects.toThrow(/next phase/);
    let caught: unknown;
    try {
      await collect(new UnconfiguredBackend(), sessionWith("hi"));
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof BackendUnavailableError).toBe(true);
    expect(UNCONFIGURED_MESSAGE).toContain("nothing was sent anywhere");
  });
});

describe("MockBackend", () => {
  it("replies deterministically and records requests", async () => {
    const b = new MockBackend();
    expect(await collect(b, sessionWith("ping"))).toEqual(["Mock reply 1 to: ping"]);
    expect(b.requests).toHaveLength(1);
    expect(b.status().ready).toBe(true);
  });

  it("supports scripted replies, repeating the last one", async () => {
    const b = new MockBackend({ replies: ["a", "b"] });
    const s = sessionWith("x");
    expect(await collect(b, s)).toEqual(["a"]);
    expect(await collect(b, s)).toEqual(["b"]);
    expect(await collect(b, s)).toEqual(["b"]);
  });

  it("streams in chunks", async () => {
    const b = new MockBackend({ replies: ["abcdef"], chunkSize: 4 });
    expect(await collect(b, sessionWith("x"))).toEqual(["abcd", "ef"]);
  });

  it("can fail on demand", async () => {
    const b = new MockBackend({ failWith: new Error("boom") });
    await expect(collect(b, sessionWith("x"))).rejects.toThrow(/boom/);
  });

  it("stops with an abort error when cancelled while waiting", async () => {
    const controller = new AbortController();
    const b = new MockBackend({ gate: new Promise<void>(() => undefined) });
    const pending = collect(b, sessionWith("x"), controller.signal);
    controller.abort();
    let caught: unknown;
    try {
      await pending;
    } catch (err) {
      caught = err;
    }
    expect(isAbortError(caught)).toBe(true);
  });
});
