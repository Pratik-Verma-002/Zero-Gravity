import { describe, expect, it } from "vitest";
import { ChatSession } from "../src/chat/session";

describe("ChatSession", () => {
  it("creates a unique id and records the creation time", () => {
    const fixed = new Date(2026, 0, 2, 3, 4, 5);
    const a = new ChatSession({ now: () => fixed });
    const b = new ChatSession();
    expect(a.id).not.toBe(b.id);
    expect(a.id.length).toBeGreaterThanOrEqual(32);
    expect(a.shortId).toBe(a.id.slice(0, 8));
    expect(a.createdAt).toEqual(fixed);
  });

  it("stores messages in order with roles and sequence numbers", () => {
    const s = new ChatSession();
    s.add("user", "first");
    s.add("assistant", "second");
    s.add("user", "third");
    const msgs = s.messages;
    expect(msgs.map((m) => m.content)).toEqual(["first", "second", "third"]);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it("counts messages by role", () => {
    const s = new ChatSession();
    s.add("user", "a");
    s.add("user", "b");
    s.add("assistant", "c");
    expect(s.counts()).toEqual({ user: 2, assistant: 1, total: 3 });
  });

  it("timestamps each message from the injected clock", () => {
    let tick = 0;
    const s = new ChatSession({ now: () => new Date(2026, 0, 1, 0, 0, tick++) });
    const m = s.add("user", "hi");
    expect(m.timestamp.getSeconds()).toBe(1); // creation consumed tick 0
  });

  it("clear() empties history but keeps id and creation time, and never reuses sequence numbers", () => {
    const s = new ChatSession();
    const { id, createdAt } = s;
    s.add("user", "a");
    s.add("assistant", "b");
    expect(s.clear()).toBe(2);
    expect(s.messages).toHaveLength(0);
    expect(s.id).toBe(id);
    expect(s.createdAt).toEqual(createdAt);
    expect(s.add("user", "c").seq).toBe(3);
    expect(s.clear()).toBe(1);
    expect(s.clear()).toBe(0);
  });

  it("returns a snapshot: mutating it does not change the session", () => {
    const s = new ChatSession();
    s.add("user", "a");
    (s.messages as unknown[]).push("junk");
    expect(s.messages).toHaveLength(1);
  });

  it("rejects empty messages", () => {
    expect(() => new ChatSession().add("user", "   ")).toThrow();
  });
});
