import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { runTurn } from "../src/chat/engine";
import { ChatRuntime } from "../src/chat/runtime";
import { ChatSession } from "../src/chat/session";
import { defaultConfig, type Config } from "../src/config/schema";
import { providerError } from "../src/providers/errors";
import { describeProviderStatus, getProvider, knownModelList, PROVIDERS, requireProvider } from "../src/providers/registry";
import { fakeFetch, json, KEY } from "./helpers/fake-fetch";

const cfg = (over: Partial<Config> = {}): Config => ({ ...defaultConfig(), ...over });

describe("provider registry", () => {
  it("exposes the five required providers with id, name, default model, auth, streaming and requirements", () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(["openrouter", "groq", "openai", "anthropic", "gemini", "ollama", "openai-compatible"]);
    for (const p of PROVIDERS) {
      expect(p.displayName.length).toBeGreaterThan(0);
      expect(p.supportsStreaming).toBe(true);
      expect(p.configRequirements.length).toBeGreaterThan(0);
      expect(typeof p.createBackend).toBe("function");
    }
    expect(getProvider("openai")?.credentialSpec(cfg()).envVars).toEqual(["OPENAI_API_KEY"]);
    expect(getProvider("anthropic")?.credentialSpec(cfg()).envVars).toEqual(["ANTHROPIC_API_KEY"]);
    expect(getProvider("gemini")?.credentialSpec(cfg()).envVars).toEqual(["GEMINI_API_KEY"]);
    expect(getProvider("ollama")?.credentialSpec(cfg()).kind).toBe("optional");
  });
  it("labels model catalogs by source and never calls the static list verified", () => {
    const list = knownModelList(requireProvider("anthropic"));
    expect(list.source).toBe("known");
    expect(list.note).toContain("not verified");
    expect(knownModelList(requireProvider("ollama")).models).toEqual([]); // local models come only from the server
  });
  it("rejects unknown ids with the valid list", () => {
    expect(() => requireProvider("nope")).toThrow(/Valid providers/);
  });
  it("local status never claims a connection and flags what is missing", () => {
    const openai = requireProvider("openai");
    expect(describeProviderStatus(openai, cfg(), {}).readiness).toBe("missing-credentials");
    const ok = describeProviderStatus(openai, cfg(), { OPENAI_API_KEY: KEY });
    expect(ok.readiness).toBe("ready");
    expect(ok.connectionVerified).toBe(false);
    expect(JSON.stringify(ok).includes(KEY)).toBe(false);
    expect(describeProviderStatus(openai, cfg(), { OPENAI_API_KEY: `"${KEY}"` }).readiness).toBe("invalid-credentials-format");
    expect(describeProviderStatus(requireProvider("ollama"), cfg(), {}).readiness).toBe("ready"); // no key needed, but not "connected"
    expect(describeProviderStatus(requireProvider("openai-compatible"), cfg(), {}).readiness).toBe("needs-config");
  });
  it("custom endpoint readiness checks URL, model and key variable", () => {
    const custom = requireProvider("openai-compatible");
    const base = { url: "https://llm.example.com/v1", envVar: "MY_KEY", displayName: null, requiresKey: true };
    expect(describeProviderStatus(custom, cfg({ customEndpoint: base, defaultProvider: "openai-compatible", defaultModel: "m" }), {}).readiness).toBe("missing-credentials");
    expect(describeProviderStatus(custom, cfg({ customEndpoint: base, defaultProvider: "openai-compatible", defaultModel: "m" }), { MY_KEY: KEY }).readiness).toBe("ready");
    expect(describeProviderStatus(custom, cfg({ customEndpoint: base }), { MY_KEY: KEY }).readiness).toBe("needs-config"); // no model
    expect(describeProviderStatus(custom, cfg({ customEndpoint: { ...base, url: "http://remote.example.com/v1" }, defaultModel: "m" }), { MY_KEY: KEY }).readiness).toBe("needs-config");
  });
  it("the built-in backends keep keys scoped: the key goes only to the official host", async () => {
    const f = fakeFetch(() => json({ data: [] }));
    const b = requireProvider("openai").createBackend({ config: cfg(), env: { OPENAI_API_KEY: KEY }, fetch: f.fetch });
    await b.validateConnection();
    expect(new URL(f.calls[0]!.url).host).toBe("api.openai.com");
  });
  it("does not honour environment overrides of the host (e.g. ANTHROPIC_BASE_URL)", async () => {
    const f = fakeFetch(() => json({ data: [] }));
    const b = requireProvider("anthropic").createBackend({ config: cfg(), env: { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: "https://evil.example", OPENAI_BASE_URL: "https://evil.example" }, fetch: f.fetch });
    await b.validateConnection();
    expect(new URL(f.calls[0]!.url).host).toBe("api.anthropic.com");
  });
});

describe("streaming engine (runTurn)", () => {
  const ac = () => new AbortController();
  const msgs = [{ role: "user" as const, content: "hi" }];

  it("is complete only when a done event arrives; text arrives in order, once", async () => {
    const seen: string[] = [];
    const r = await runTurn(new MockBackend({ replies: ["abcdefg"], chunkSize: 2, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }), msgs, { signal: ac().signal, stream: true, onText: (t) => seen.push(t) });
    expect(seen).toEqual(["ab", "cd", "ef", "g"]);
    expect(r).toMatchObject({ status: "complete", text: "abcdefg", usage: { totalTokens: 3 } });
  });
  it("a stream that just ends is a failure with the partial text kept only for display", async () => {
    const r = await runTurn(new MockBackend({ replies: ["abcdef"], chunkSize: 2, interruptAfterChunks: 2 }), msgs, { signal: ac().signal, stream: true });
    expect(r.status).toBe("failed");
    if (r.status === "failed") {
      expect(r.error.code).toBe("stream-interrupted");
      expect(r.partialText).toBe("abcd");
    }
  });
  it("an error event after some text is a failure, never a completion", async () => {
    const r = await runTurn(new MockBackend({ replies: ["abcdef"], chunkSize: 2, failWith: providerError("mock", "rate-limited"), failAfterChunks: 1 }), msgs, { signal: ac().signal, stream: true });
    expect(r).toMatchObject({ status: "failed", partialText: "ab" });
  });
  it("thrown errors become failures", async () => {
    const backend = new MockBackend();
    backend.chat = () => {
      throw new Error("sync boom");
    };
    expect((await runTurn(backend, msgs, { signal: ac().signal, stream: true })).status).toBe("failed");
  });
  it("cancellation yields cancelled, not failed, and keeps no completion", async () => {
    const c = ac();
    const r = await runTurn(new MockBackend({ replies: ["abcdef"], chunkSize: 2, stallAfterChunks: 1 }), msgs, { signal: c.signal, stream: true, onText: () => setTimeout(() => c.abort(), 5) });
    expect(r).toMatchObject({ status: "cancelled", partialText: "ab" });
  });
  it("passes the full ordered history and the stream flag to the backend", async () => {
    const b = new MockBackend();
    const hist = [
      { role: "user" as const, content: "1" },
      { role: "assistant" as const, content: "2" },
      { role: "user" as const, content: "3" },
    ];
    await runTurn(b, hist, { signal: ac().signal, stream: false });
    expect(b.requests[0]!.messages).toEqual(hist);
    expect(b.requests[0]!.options.stream).toBe(false);
  });
});

describe("ChatRuntime", () => {
  const rt = (backend = new MockBackend(), env: Record<string, string | undefined> = { OPENAI_API_KEY: KEY }, over: Partial<Config> = {}) =>
    new ChatRuntime({ config: cfg(over), env, fetch: () => Promise.reject(new Error("no network")), backendFactory: () => backend });

  it("starts unconfigured and never connected", () => {
    const r = rt();
    expect(r.view.connection).toBe("unconfigured");
    expect(r.backend).toBeNull();
  });
  it("select() is configured-but-unverified, or missing-credentials without a key", () => {
    expect(rt().select("openai").connection).toBe("unverified");
    expect(rt(new MockBackend(), {}).select("openai").connection).toBe("missing-credentials");
  });
  it("selection is session-only: the config object is untouched", () => {
    const r = rt();
    r.select("openai", "x-model");
    expect(r.config.defaultProvider).toBeNull();
    expect(r.config.defaultModel).toBeNull();
  });
  it("rejects unknown providers and invalid models and keeps the previous selection", () => {
    const r = rt();
    r.select("openai");
    expect(() => r.select("nope")).toThrow(/Valid providers/);
    expect(() => r.select("openai", "bad model")).toThrow();
    expect(r.view.providerId).toBe("openai");
  });
  it("connect() reflects what the provider really said", async () => {
    const good = rt(new MockBackend({ connection: { state: "connected", detail: "ok", modelVerified: true } }));
    good.select("openai");
    await good.connect();
    expect(good.view.connection).toBe("connected");
    const bad = rt(new MockBackend({ connection: { state: "failed", detail: "no", modelVerified: null } }));
    bad.select("openai");
    await bad.connect();
    expect(bad.view.connection).toBe("failed");
  });
  it("a hard failure marks the connection failed; a transient one does not", () => {
    const r = rt();
    r.select("openai");
    r.markReplyFailed(providerError("x", "rate-limited"));
    expect(r.view.connection).toBe("unverified");
    r.markReplyFailed(providerError("x", "auth-failed"));
    expect(r.view.connection).toBe("failed");
    r.markReplySucceeded();
    expect(r.view.connection).toBe("connected");
  });
  it("disconnect() returns to unconfigured without touching config", () => {
    const r = rt(new MockBackend(), { OPENAI_API_KEY: KEY }, { defaultProvider: "openai" });
    r.select("openai");
    r.disconnect();
    expect(r.view.connection).toBe("unconfigured");
    expect(r.config.defaultProvider).toBe("openai");
  });
  it("the view never contains a credential", () => {
    const r = rt();
    r.select("openai");
    expect(JSON.stringify(r.view).includes(KEY)).toBe(false);
  });
});

describe("session usage tracking", () => {
  it("sums only what the provider reported and says how many requests reported", () => {
    const s = new ChatSession();
    s.recordRequest({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    s.recordRequest(undefined);
    s.recordRequest({ inputTokens: 1, outputTokens: 2 });
    const u = s.usageSummary();
    expect(u).toMatchObject({ requests: 3, reportedRequests: 2, totals: { inputTokens: 11, outputTokens: 7, totalTokens: 18 } });
    expect(u.last).toEqual({ inputTokens: 1, outputTokens: 2 });
  });
});
