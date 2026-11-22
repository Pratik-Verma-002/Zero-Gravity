import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { ChatSession } from "../src/chat/session";
import { ConfigSchema, defaultConfig } from "../src/config/schema";
import { getConfigValue, setConfigValue } from "../src/config/keys";
import { AI_SUMMARY_HEADER, AiSummaryCompactor, EXCERPT_HEADER, EXCERPT_MORE_HEADER, ExcerptCompactor, planCompaction } from "../src/context/compaction";
import { buildContext, validateSequence } from "../src/context/context-builder";
import { ContextError } from "../src/context/context-errors";
import { ContextManager } from "../src/context/context-manager";
import { levelFor, policyFromSettings, usableTokens } from "../src/context/context-policy";
import { computeBudget } from "../src/context/context-window";
import { Calibration, countPrompt, estimateTextTokens, HeuristicTokenCounter } from "../src/context/token-counter";
import { providerError } from "../src/providers/errors";

const settings = (over: Record<string, unknown> = {}) => ConfigSchema.parse({ context: over }).context;
const policy = (over: Record<string, unknown> = {}) => policyFromSettings(settings(over));
const fill = (s: ChatSession, turns: number, size = 10): void => {
  for (let i = 1; i <= turns; i++) {
    s.add("user", `question ${i} ${"q".repeat(size)}`);
    s.add("assistant", `answer ${i} ${"a".repeat(size)}`);
  }
};

describe("token estimation", () => {
  it("is a documented heuristic: ~4 chars/token for ASCII, ~1/char for CJK, ~1/2 for other scripts", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("abcd".repeat(10))).toBe(10);
    expect(estimateTextTokens("你好世界")).toBe(4);
    expect(estimateTextTokens("ééééé")).toBe(3);
  });
  it("adds per-message overhead and is labelled an estimate", () => {
    const c = new HeuristicTokenCounter();
    expect(c.kind).toBe("estimate");
    expect(c.count([])).toBe(0);
    expect(c.count([{ role: "user", content: "abcd" }])).toBe(1 + 4 + 3);
  });
  it("calibrates per provider+model from reported input tokens, clamped, and labels it", () => {
    const cal = new Calibration();
    const c = new HeuristicTokenCounter();
    const msgs = [{ role: "user" as const, content: "abcd".repeat(100) }];
    expect(countPrompt(c, cal, "openai", "m", msgs).kind).toBe("estimate");
    cal.observe("openai", "m", 100, 150);
    const r = countPrompt(c, cal, "openai", "m", msgs);
    expect(r.kind).toBe("calibrated");
    expect(r.tokens).toBe(Math.ceil(c.count(msgs) * 1.5));
    expect(countPrompt(c, cal, "openai", "other", msgs).kind).toBe("estimate");
    cal.observe("x", "m", 10, 1000);
    expect(cal.ratio("x", "m")).toBe(2);
    cal.observe("y", "m", 1000, 1);
    expect(cal.ratio("y", "m")).toBe(0.5);
    cal.observe("z", "m", 0, 5);
    expect(cal.ratio("z", "m")).toBeNull();
  });
});

describe("policy, window and budget", () => {
  it("reserves reply space and classifies levels by configurable thresholds", () => {
    const p = policy({ windowSize: 10_000, replyReserve: 1_000, warnAtPercent: 50, compaction: { thresholdPercent: 80 } });
    expect(usableTokens(p)).toBe(9_000);
    expect(levelFor(4_000, p)).toBe("ok");
    expect(levelFor(4_500, p)).toBe("warn");
    expect(levelFor(7_200, p)).toBe("compact");
    expect(levelFor(9_000, p)).toBe("compact");
    expect(levelFor(9_001, p)).toBe("exceeded");
  });
  it("never reports 'compact' when compaction is off", () => {
    const p = policy({ windowSize: 10_000, replyReserve: 0, warnAtPercent: 50, compaction: { enabled: false, thresholdPercent: 80 } });
    expect(levelFor(9_000, p)).toBe("warn");
  });
  it("computes remaining and percent", () => {
    const b = computeBudget(2_000, "estimate", policy({ windowSize: 10_000, replyReserve: 2_000 }));
    expect(b.usable).toBe(8_000);
    expect(b.remaining).toBe(6_000);
    expect(b.percent).toBe(25);
  });
});

describe("context builder", () => {
  it("orders system, history, then the new user message, merging instructions and compaction note", () => {
    const s = new ChatSession();
    fill(s, 1);
    const out = buildContext({ systemPrompt: "Be brief.", compactionNote: "NOTE", history: s.messages, newUserMessage: "next" });
    expect(out.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(out[0]?.content).toBe("Be brief.\n\nNOTE");
    expect(out[3]?.content).toBe("next");
  });
  it("omits the system message when there is nothing to put in it", () => {
    expect(buildContext({ history: [], newUserMessage: "hi" }).map((m) => m.role)).toEqual(["user"]);
  });
  it("refuses invalid sequences", () => {
    const bad: [string, Parameters<typeof validateSequence>[0]][] = [
      ["assistant first", [{ role: "assistant", content: "x" }, { role: "user", content: "y" }]],
      ["two users", [{ role: "user", content: "x" }, { role: "user", content: "y" }]],
      ["ends with assistant", [{ role: "user", content: "x" }, { role: "assistant", content: "y" }]],
      ["empty", [{ role: "user", content: "  " }]],
      ["late system", [{ role: "user", content: "x" }, { role: "system", content: "y" }, { role: "user", content: "z" }]],
      ["none", []],
    ];
    for (const [, msgs] of bad) expect(() => validateSequence(msgs)).toThrow();
  });
});

describe("ContextManager.prepare", () => {
  it("builds the payload without touching the session", () => {
    const s = new ChatSession();
    fill(s, 2);
    const m = new ContextManager(s, () => policy());
    const r = m.prepare({ text: "hello", provider: "p", model: "m", systemPrompt: null });
    expect(r.messages).toHaveLength(5);
    expect(s.messages).toHaveLength(4);
    expect(r.budget.level).toBe("ok");
    expect(r.warn).toBeNull();
  });
  it("blocks an oversized request with a clear, non-leaking error and keeps the session intact", () => {
    const s = new ChatSession();
    const m = new ContextManager(s, () => policy({ windowSize: 1_000, replyReserve: 100 }));
    const secretText = "TOPSECRETCONTENT ".repeat(400);
    let err: unknown;
    try {
      m.prepare({ text: secretText, provider: "p", model: null, systemPrompt: null });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ContextError);
    expect((err as ContextError).code).toBe("too-large");
    expect((err as ContextError).message).not.toContain("TOPSECRET");
    expect((err as ContextError).hint).toContain("/compact");
    expect(s.messages).toHaveLength(0);
  });
  it("warns once per level change, not on every message", () => {
    const s = new ChatSession();
    fill(s, 3, 200);
    const m = new ContextManager(s, () => policy({ windowSize: 1_000, replyReserve: 0, warnAtPercent: 20, compaction: { thresholdPercent: 90 } }));
    const first = m.prepare({ text: "x", provider: "p", model: null, systemPrompt: null });
    expect(first.warn).toBe("warn");
    m.markWarned(first.warn!);
    expect(m.prepare({ text: "x", provider: "p", model: null, systemPrompt: null }).warn).toBeNull();
    m.resetWarnings();
    expect(m.prepare({ text: "x", provider: "p", model: null, systemPrompt: null }).warn).toBe("warn");
  });
  it("learns from provider-reported usage", () => {
    const s = new ChatSession();
    const m = new ContextManager(s, () => policy());
    const r1 = m.prepare({ text: "abcd".repeat(50), provider: "p", model: "m", systemPrompt: null });
    expect(r1.budget.kind).toBe("estimate");
    expect(m.lastEstimate()).toBe(r1.budget.used);
    m.recordReported({ inputTokens: r1.budget.used * 2 });
    const r2 = m.prepare({ text: "abcd".repeat(50), provider: "p", model: "m", systemPrompt: null });
    expect(r2.budget.kind).toBe("calibrated");
    expect(r2.budget.used).toBeGreaterThan(r1.budget.used);
    m.recordReported(undefined); // missing usage must not break anything
  });
  it("status reports plan, archive and note size", () => {
    const s = new ChatSession();
    fill(s, 6);
    const m = new ContextManager(s, () => policy());
    const st = m.status("p", null, "sys");
    expect(st.messages).toBe(12);
    expect(st.plan?.count).toBe(6);
    expect(st.archived).toBe(0);
  });
});

describe("compaction planning", () => {
  it("selects only whole oldest turns and always keeps the most recent messages", () => {
    const s = new ChatSession();
    fill(s, 7); // 14 messages
    const plan = planCompaction(s.messages, 6)!;
    expect(plan.count).toBe(8);
    expect(plan.keep).toBe(6);
    expect(plan.messages[0]?.role).toBe("user");
    expect(plan.messages.at(-1)?.role).toBe("assistant");
    expect(s.messages.at(-2)?.content).toContain("question 7");
  });
  it("returns null when there is not enough history", () => {
    const s = new ChatSession();
    fill(s, 3);
    expect(planCompaction(s.messages, 6)).toBeNull();
    expect(planCompaction(s.messages, 4)).not.toBeNull();
  });
  it("odd keep values still leave a user-first remainder", () => {
    const s = new ChatSession();
    fill(s, 6);
    const plan = planCompaction(s.messages, 5)!;
    expect(plan.count % 2).toBe(0);
    expect(s.messages[plan.count]?.role).toBe("user");
  });
});

describe("compaction behaviour", () => {
  const mgr = (s: ChatSession, over: Record<string, unknown> = {}) => new ContextManager(s, () => policy({ compaction: { keepRecentMessages: 4 }, ...over }));

  it("AI summary uses a real request, labels the result, archives originals and keeps recent messages", async () => {
    const s = new ChatSession();
    fill(s, 5);
    const backend = new MockBackend({ replies: ["- Requirement: use TypeScript"] });
    const done = await mgr(s).compact(new AiSummaryCompactor(backend), new AbortController().signal);
    expect(done.method).toBe("ai-summary");
    expect(s.messages).toHaveLength(4);
    expect(s.archive).toHaveLength(6);
    expect(s.compaction?.note.startsWith(AI_SUMMARY_HEADER)).toBe(true);
    expect(s.compaction?.note).toContain("use TypeScript");
    const sent = backend.requests[0]!;
    expect(sent.options.stream).toBe(false);
    expect(sent.messages[0]?.content).toContain("Do not invent");
    expect(sent.messages[1]?.content).toContain("question 1");
    expect(sent.messages[1]?.content).not.toContain("question 5"); // recent messages are not sent for summarising
    const next = mgr(s).prepare({ text: "go on", provider: "p", model: null, systemPrompt: null });
    expect(next.messages[0]?.content).toContain(AI_SUMMARY_HEADER);
    expect(next.messages.at(-1)?.content).toBe("go on");
  });
  it("never fabricates a summary: a failed or empty AI result changes nothing", async () => {
    for (const backend of [new MockBackend({ failWith: providerError("mock", "auth-failed") }), new MockBackend({ replies: ["   "] })]) {
      const s = new ChatSession();
      fill(s, 5);
      await expect(mgr(s).compact(new AiSummaryCompactor(backend), new AbortController().signal)).rejects.toMatchObject({ code: "compaction-failed" });
      expect(s.messages).toHaveLength(10);
      expect(s.archive).toHaveLength(0);
      expect(s.compaction).toBeNull();
    }
  });
  it("cancellation leaves the session unchanged", async () => {
    const s = new ChatSession();
    fill(s, 5);
    const ac = new AbortController();
    ac.abort();
    await expect(mgr(s).compact(new AiSummaryCompactor(new MockBackend()), ac.signal)).rejects.toMatchObject({ code: "compaction-failed" });
    expect(s.messages).toHaveLength(10);
  });
  it("excerpt fallback keeps only the user's own words, verbatim, with an honest label and no AI call", async () => {
    const s = new ChatSession();
    s.add("user", "Please always use pnpm and keep the API stable");
    s.add("assistant", "SECRET-ASSISTANT-TEXT");
    fill(s, 4);
    const done = await mgr(s).compact(new ExcerptCompactor(), new AbortController().signal);
    expect(done.method).toBe("excerpt");
    const note = s.compaction!.note;
    expect(note.startsWith(EXCERPT_HEADER)).toBe(true);
    expect(note).toContain("Please always use pnpm and keep the API stable");
    expect(note).not.toContain("SECRET-ASSISTANT-TEXT");
    expect(note).toContain("without summarising");
    expect(s.archive.some((m) => m.content === "SECRET-ASSISTANT-TEXT")).toBe(true);
  });
  it("shortens long user messages visibly", async () => {
    const s = new ChatSession();
    s.add("user", "w ".repeat(500));
    s.add("assistant", "ok");
    fill(s, 4);
    await mgr(s).compact(new ExcerptCompactor(), new AbortController().signal);
    expect(s.compaction?.note).toContain("[shortened]");
  });
  it("compacting twice accumulates; excerpts after an AI summary keep the summary intact", async () => {
    const s = new ChatSession();
    fill(s, 8);
    await mgr(s).compact(new AiSummaryCompactor(new MockBackend({ replies: ["SUMMARY-ONE"] })), new AbortController().signal);
    fill(s, 4);
    await mgr(s).compact(new ExcerptCompactor(), new AbortController().signal);
    const c = s.compaction!;
    expect(c.compactions).toBe(2);
    expect(c.methods).toEqual(["ai-summary", "excerpt"]);
    expect(c.note).toContain("SUMMARY-ONE");
    expect(c.note).toContain(EXCERPT_MORE_HEADER);
    expect(s.archive.length + s.messages.length).toBe(24);
  });
  it("AI re-summarisation receives the previous summary so nothing is lost", async () => {
    const s = new ChatSession();
    fill(s, 8);
    await mgr(s).compact(new AiSummaryCompactor(new MockBackend({ replies: ["SUMMARY-ONE"] })), new AbortController().signal);
    fill(s, 4);
    const b2 = new MockBackend({ replies: ["SUMMARY-TWO"] });
    await mgr(s).compact(new AiSummaryCompactor(b2), new AbortController().signal);
    expect(b2.requests[0]?.messages[1]?.content).toContain("SUMMARY-ONE");
  });
  it("reports nothing-to-compact and disabled states", async () => {
    const s = new ChatSession();
    fill(s, 2);
    await expect(mgr(s).compact(new ExcerptCompactor(), new AbortController().signal)).rejects.toMatchObject({ code: "nothing-to-compact" });
    fill(s, 6);
    await expect(mgr(s, { compaction: { enabled: false } }).compact(new ExcerptCompactor(), new AbortController().signal)).rejects.toMatchObject({ code: "compaction-disabled" });
  });
  it("clear() drops compaction state and the archive", async () => {
    const s = new ChatSession();
    fill(s, 6);
    await mgr(s).compact(new ExcerptCompactor(), new AbortController().signal);
    s.clear();
    expect(s.compaction).toBeNull();
    expect(s.archive).toHaveLength(0);
  });
  it("applyCompaction rejects ranges that would split a turn or take the latest messages", () => {
    const s = new ChatSession();
    fill(s, 3);
    expect(() => s.applyCompaction(3, { method: "excerpt", note: "n" })).toThrow();
    expect(() => s.applyCompaction(6, { method: "excerpt", note: "n" })).toThrow();
    s.applyCompaction(4, { method: "excerpt", note: "n" });
    expect(s.messages).toHaveLength(2);
  });
});

describe("usage tracking", () => {
  it("keeps estimates separate from provider-reported totals", () => {
    const s = new ChatSession();
    s.recordRequest({ inputTokens: 10, outputTokens: 5 }, 12);
    s.recordRequest(undefined, 20);
    const u = s.usageSummary();
    expect(u.totals.inputTokens).toBe(10);
    expect(u.reportedRequests).toBe(1);
    expect(u.estimatedInput).toEqual({ requests: 2, last: 20, total: 32 });
  });
});

describe("Phase 4 configuration", () => {
  it("has sensible defaults and an old config file without the new keys still loads", () => {
    const c = ConfigSchema.parse({ version: 2, streaming: false });
    expect(c.streaming).toBe(false);
    expect(c.context).toEqual({ windowSize: 128_000, warnAtPercent: 75, replyReserve: 4_096, compaction: { enabled: true, thresholdPercent: 85, keepRecentMessages: 6 } });
    expect(c.network).toEqual({ requestTimeoutSeconds: 120, retry: { maxAttempts: 3, baseDelayMs: 1_000 } });
    expect(c.systemPrompt).toBeNull();
  });
  it("sets and reads every new key through the validated setter", () => {
    let c = defaultConfig();
    const cases: [string, string, unknown][] = [
      ["context.windowSize", "32_000", 32_000],
      ["context.warnAtPercent", "60", 60],
      ["context.replyReserve", "2000", 2_000],
      ["context.compaction.enabled", "off", false],
      ["context.compaction.thresholdPercent", "90", 90],
      ["context.compaction.keepRecentMessages", "10", 10],
      ["network.requestTimeoutSeconds", "30", 30],
      ["network.retry.maxAttempts", "1", 1],
      ["network.retry.baseDelayMs", "250", 250],
      ["systemPrompt", "Answer briefly.", "Answer briefly."],
    ];
    for (const [k, v, expected] of cases) {
      c = setConfigValue(c, k, v);
      expect(getConfigValue(c, k)).toBe(expected);
    }
    expect(getConfigValue(setConfigValue(c, "systemPrompt", "none"), "systemPrompt")).toBeNull();
  });
  it("rejects invalid values and inconsistent combinations", () => {
    const c = defaultConfig();
    for (const [k, v] of [["context.windowSize", "10"], ["context.windowSize", "abc"], ["context.warnAtPercent", "95"], ["context.replyReserve", "128000"], ["context.compaction.keepRecentMessages", "1"], ["network.retry.maxAttempts", "0"], ["network.requestTimeoutSeconds", "1"], ["context.compaction.enabled", "maybe"]] as const) {
      expect(() => setConfigValue(c, k, v)).toThrow();
    }
  });
  it("rejects unknown nested fields and credential-looking system prompts", () => {
    expect(ConfigSchema.safeParse({ context: { windowTokens: 5 } }).success).toBe(false);
    expect(() => setConfigValue(defaultConfig(), "systemPrompt", "use sk-abcdefghijklmnopqrstuvwxyz")).toThrow();
  });
  it("does not mutate the input config", () => {
    const c = defaultConfig();
    setConfigValue(c, "context.windowSize", "50000");
    expect(c.context.windowSize).toBe(128_000);
  });
});
