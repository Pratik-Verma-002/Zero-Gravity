import { AgentController } from "../src/agent/agent-controller";
import { ContextManager } from "../src/context/context-manager";
import { policyFromSettings } from "../src/context/context-policy";
import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { ChatRuntime } from "../src/chat/runtime";
import { ChatSession } from "../src/chat/session";
import { defaultCommands, executeSlashCommand, parseSlashInput, type SlashContext } from "../src/chat/slash-commands";
import { defaultConfig } from "../src/config/schema";

function runtimeWith(backend: MockBackend | null = new MockBackend(), env: Record<string, string | undefined> = { OPENAI_API_KEY: "test-key-not-real" }): ChatRuntime {
  const rt = new ChatRuntime({
    config: defaultConfig(),
    env,
    fetch: () => {
      throw new Error("unit tests must not use the network");
    },
    backendFactory: () => {
      if (!backend) throw new Error("none");
      return backend;
    },
  });
  if (backend) rt.select("openai");
  return rt;
}

function ctx(over: Partial<SlashContext> = {}): SlashContext {
  return {
    chat: runtimeWith(null),
    signal: new AbortController().signal,
    streaming: true,
    ...(() => {
      const session = new ChatSession({ id: "abcdef12-0000", now: () => new Date(2026, 10, 9, 13, 0, 0) });
      return { session, context: new ContextManager(session, () => policyFromSettings(defaultConfig().context)), agent: new AgentController({ backend: () => null, config: () => defaultConfig() }), settings: { context: defaultConfig().context, network: defaultConfig().network, approvalMode: defaultConfig().approvalMode, agent: defaultConfig().agent, filesystem: defaultConfig().filesystem, execution: defaultConfig().execution, git: defaultConfig().git }, workspace: null, exec: null, git: null, memory: null, systemPrompt: null };
    })(),
    version: "1.2.3",
    terminal: { interactive: false, colorLevel: 0, unicode: true, columns: 80 },
    runtime: { node: "v22.0.0", platform: "TestOS" },
    now: () => new Date(2026, 10, 9, 13, 1, 0),
    ...over,
  };
}
const run = async (line: string, c = ctx()) => {
  const parsed = parseSlashInput(line);
  if (!parsed) throw new Error("not a command");
  return executeSlashCommand(parsed, c);
};
const text = (b: { kind: string } | undefined): string => (b && b.kind === "notice" ? (b as unknown as { text: string }).text : "");

describe("parseSlashInput", () => {
  it("returns null for ordinary messages", () => {
    expect(parseSlashInput("hello")).toBeNull();
    expect(parseSlashInput("  hello /help")).toBeNull();
  });
  it("lower-cases the name and keeps the arguments", () => {
    expect(parseSlashInput("/HeLp")).toEqual({ name: "help", args: "" });
    expect(parseSlashInput("  /Model  gpt something ")).toEqual({ name: "model", args: "gpt something" });
  });
  it("treats a bare slash as an empty command name", () => {
    expect(parseSlashInput("/")).toEqual({ name: "", args: "" });
  });
});

describe("slash commands (Phase 2 set preserved)", () => {
  it("/help lists every command including the Phase 3 ones", async () => {
    const out = await run("/help");
    const block = out.blocks[0];
    expect(block?.kind).toBe("help");
    if (block?.kind === "help") expect(block.commands.map((c) => c.name)).toEqual(defaultCommands.map((c) => c.name));
    for (const name of ["help", "exit", "quit", "clear", "history", "status", "model", "version", "provider", "models", "connect", "disconnect", "usage"]) {
      expect(defaultCommands.some((c) => c.name === name)).toBe(true);
    }
  });

  it("/exit and /quit both request exit, case-insensitively", async () => {
    expect((await run("/exit")).effect).toBe("exit");
    expect((await run("/QUIT")).effect).toBe("exit");
  });

  it("/clear empties the conversation and asks for a screen clear", async () => {
    const c = ctx();
    c.session.add("user", "a");
    c.session.add("assistant", "b");
    const out = await run("/clear", c);
    expect(out.effect).toBe("clear-screen");
    expect(c.session.messages).toHaveLength(0);
    expect(text(out.blocks[0])).toContain("2 messages");
  });

  it("/history returns the session messages in order", async () => {
    const c = ctx();
    c.session.add("user", "one");
    c.session.add("assistant", "two");
    const block = (await run("/history", c)).blocks[0];
    expect(block?.kind).toBe("history");
    if (block?.kind === "history") expect(block.messages.map((m) => m.content)).toEqual(["one", "two"]);
  });

  it("/status reports session id, counts and provider state", async () => {
    const c = ctx({ chat: runtimeWith() });
    c.session.add("user", "x");
    const block = (await run("/status", c)).blocks[0];
    expect(block?.kind).toBe("status");
    if (block?.kind === "status") {
      expect(block.status.sessionId).toBe("abcdef12-0000");
      expect(block.status.counts).toEqual({ user: 1, assistant: 0, total: 1 });
      expect(block.status.provider.connection).toBe("unverified");
    }
  });

  it("/version reports the version passed in", async () => {
    const block = (await run("/version")).blocks[0];
    expect(block?.kind === "version" && block.version === "1.2.3").toBe(true);
  });

  it("unknown commands give a helpful message and no effect", async () => {
    const out = await run("/nonsense");
    expect(out.effect).toBeUndefined();
    expect(text(out.blocks[0])).toContain("/help");
  });

  it("suggests the closest command for typos and prefixes", async () => {
    expect(text((await run("/histroy")).blocks[0])).toContain("Did you mean /history?");
    expect(text((await run("/sta")).blocks[0])).toContain("Did you mean /status?");
    expect(text((await run("/zzzzzzzz")).blocks[0])).not.toContain("Did you mean");
  });

  it("supports custom command registries (extension point), sync or async", async () => {
    const custom = [{ name: "ping", summary: "pong", run: () => ({ blocks: [{ kind: "notice" as const, level: "info" as const, text: "pong" }] }) }];
    const parsed = parseSlashInput("/ping");
    if (!parsed) throw new Error("parse failed");
    expect((await executeSlashCommand(parsed, ctx(), custom)).blocks[0]).toEqual({ kind: "notice", level: "info", text: "pong" });
  });
});

describe("Phase 3 slash commands", () => {
  it("/model shows the current model and never claims it is verified", async () => {
    const c = ctx({ chat: runtimeWith() });
    const out = await run("/model", c);
    expect(out.blocks[0]?.kind).toBe("model");
    const changed = await run("/model some-other-model", c);
    expect(text(changed.blocks[0])).toContain("not been verified");
  });

  it("/model validates the identifier", async () => {
    const out = await run("/model bad model!", ctx({ chat: runtimeWith() }));
    expect(out.blocks[0]).toMatchObject({ kind: "notice", level: "error" });
  });

  it("/model with no provider selected explains what to do", async () => {
    const out = await run("/model x", ctx());
    expect(text(out.blocks[0])).toContain("/provider");
  });

  it("/provider with no argument lists providers using local status only", async () => {
    const out = await run("/provider", ctx({ chat: runtimeWith(null, {}) }));
    const block = out.blocks[0];
    expect(block?.kind).toBe("provider");
    if (block?.kind === "provider") {
      expect(block.providers.map((p) => p.id)).toEqual(["openrouter", "groq", "openai", "anthropic", "gemini", "ollama", "openai-compatible"]);
      expect(block.providers.every((p) => p.connectionVerified === false)).toBe(true);
    }
  });

  it("/provider <unknown> lists valid providers", async () => {
    const out = await run("/provider nope", ctx());
    expect(text(out.blocks[0])).toContain("Valid providers");
  });

  it("/provider <id> switches for the session only and warns that history goes to the new provider", async () => {
    const c = ctx({ chat: runtimeWith(new MockBackend({ model: "m" })) });
    c.session.add("user", "earlier");
    c.session.add("assistant", "reply");
    const out = await run("/provider anthropic", c);
    const all = out.blocks.map(text).join(" ");
    expect(all).toContain("Saved settings were not changed");
    expect(all).toContain("will be sent to");
  });

  it("/connect without a provider does not pretend to connect", async () => {
    const out = await run("/connect", ctx());
    expect(text(out.blocks[0])).toContain("No provider is selected");
  });

  it("/connect reports a real result and updates connection state", async () => {
    const c = ctx({ chat: runtimeWith(new MockBackend({ connection: { state: "connected", detail: "ok", modelVerified: true } })) });
    const out = await run("/connect", c);
    expect(text(out.blocks[0])).toContain("Connected");
    expect(c.chat.view.connection).toBe("connected");
  });

  it("/connect failure marks the connection failed and shows the safe message", async () => {
    const error = { code: "auth-failed" as const, provider: "mock", message: "Authentication failed.", retryable: false };
    const c = ctx({ chat: runtimeWith(new MockBackend({ connection: { state: "failed", detail: "x", modelVerified: null, error } })) });
    const out = await run("/connect", c);
    expect(out.blocks[0]).toMatchObject({ kind: "notice", level: "error" });
    expect(c.chat.view.connection).toBe("failed");
  });

  it("/disconnect returns to unconfigured without touching the saved config or history", async () => {
    const c = ctx({ chat: runtimeWith() });
    c.session.add("user", "keep me");
    const out = await run("/disconnect", c);
    expect(out.effect).toBe("disconnect");
    expect(c.chat.view.connection).toBe("unconfigured");
    expect(c.chat.backend).toBeNull();
    expect(c.session.messages).toHaveLength(1);
    expect(c.chat.config.defaultProvider).toBeNull();
  });

  it("/usage reports nothing before any completed request", async () => {
    const block = (await run("/usage")).blocks[0];
    expect(block?.kind).toBe("usage");
    if (block?.kind === "usage") expect(block.usage.requests).toBe(0);
  });

  it("/models labels live results, and falls back to the known list when the live request fails", async () => {
    const failing = new MockBackend();
    failing.listModels = async () => {
      throw new Error("offline");
    };
    const out = await run("/models", ctx({ chat: runtimeWith(failing) }));
    const kinds = out.blocks.map((b) => b.kind);
    expect(kinds).toContain("notice");
    const models = out.blocks.find((b) => b.kind === "models");
    expect(models && models.kind === "models" ? models.list.source : null).toBe("known");
  });
});
