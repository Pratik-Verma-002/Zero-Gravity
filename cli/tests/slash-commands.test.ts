import { describe, expect, it } from "vitest";
import { UnconfiguredBackend } from "../src/chat/backends/unconfigured-backend";
import { ChatSession } from "../src/chat/session";
import { defaultCommands, executeSlashCommand, parseSlashInput, type SlashContext } from "../src/chat/slash-commands";

function ctx(over: Partial<SlashContext> = {}): SlashContext {
  return {
    session: new ChatSession({ id: "abcdef12-0000", now: () => new Date(2026, 10, 9, 13, 0, 0) }),
    backend: new UnconfiguredBackend(),
    version: "1.2.3",
    terminal: { interactive: false, colorLevel: 0, unicode: true, columns: 80 },
    runtime: { node: "v22.0.0", platform: "TestOS" },
    now: () => new Date(2026, 10, 9, 13, 1, 0),
    ...over,
  };
}
const run = (line: string, c = ctx()) => {
  const parsed = parseSlashInput(line);
  if (!parsed) throw new Error("not a command");
  return executeSlashCommand(parsed, c);
};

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

describe("slash commands", () => {
  it("/help lists every command", () => {
    const out = run("/help");
    const block = out.blocks[0];
    expect(block?.kind).toBe("help");
    if (block?.kind === "help") {
      expect(block.commands.map((c) => c.name)).toEqual(defaultCommands.map((c) => c.name));
    }
    for (const name of ["help", "exit", "quit", "clear", "history", "status", "model", "version"]) {
      expect(defaultCommands.some((c) => c.name === name)).toBe(true);
    }
  });

  it("/exit and /quit both request exit, case-insensitively", () => {
    expect(run("/exit").effect).toBe("exit");
    expect(run("/QUIT").effect).toBe("exit");
  });

  it("/clear empties the conversation and asks for a screen clear", () => {
    const c = ctx();
    c.session.add("user", "a");
    c.session.add("assistant", "b");
    const out = run("/clear", c);
    expect(out.effect).toBe("clear-screen");
    expect(c.session.messages).toHaveLength(0);
    const block = out.blocks[0];
    expect(block?.kind === "notice" && block.text.includes("2 messages")).toBe(true);
  });

  it("/history returns the session messages in order", () => {
    const c = ctx();
    c.session.add("user", "one");
    c.session.add("assistant", "two");
    const block = run("/history", c).blocks[0];
    expect(block?.kind).toBe("history");
    if (block?.kind === "history") expect(block.messages.map((m) => m.content)).toEqual(["one", "two"]);
  });

  it("/status reports session id, counts and backend state", () => {
    const c = ctx();
    c.session.add("user", "x");
    const block = run("/status", c).blocks[0];
    expect(block?.kind).toBe("status");
    if (block?.kind === "status") {
      expect(block.status.sessionId).toBe("abcdef12-0000");
      expect(block.status.counts).toEqual({ user: 1, assistant: 0, total: 1 });
      expect(block.status.backend.ready).toBe(false);
    }
  });

  it("/model reports status and explains that switching is unavailable", () => {
    expect(run("/model").blocks).toHaveLength(1);
    const withArgs = run("/model something").blocks;
    expect(withArgs).toHaveLength(2);
    expect(withArgs[1]?.kind).toBe("notice");
  });

  it("/version reports the version passed in", () => {
    const block = run("/version").blocks[0];
    expect(block?.kind === "version" && block.version === "1.2.3").toBe(true);
  });

  it("unknown commands give a helpful message and no effect", () => {
    const out = run("/nonsense");
    expect(out.effect).toBeUndefined();
    const block = out.blocks[0];
    expect(block?.kind === "notice" && block.level === "warn" && block.text.includes("/help")).toBe(true);
  });

  it("suggests the closest command for typos and prefixes", () => {
    const text = (line: string) => {
      const b = run(line).blocks[0];
      return b?.kind === "notice" ? b.text : "";
    };
    expect(text("/histroy")).toContain("Did you mean /history?");
    expect(text("/sta")).toContain("Did you mean /status?");
    expect(text("/zzzzzzzz")).not.toContain("Did you mean");
  });

  it("supports custom command registries (extension point)", () => {
    const custom = [{ name: "ping", summary: "pong", run: () => ({ blocks: [{ kind: "notice" as const, level: "info" as const, text: "pong" }] }) }];
    const parsed = parseSlashInput("/ping");
    if (!parsed) throw new Error("parse failed");
    expect(executeSlashCommand(parsed, ctx(), custom).blocks[0]).toEqual({ kind: "notice", level: "info", text: "pong" });
  });
});
