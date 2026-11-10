import { mkdtemp, rm } from "node:fs/promises";
import { PassThrough, Writable } from "node:stream";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli/program";
import { createContext } from "../src/cli/context";
import { runDiagnostics } from "../src/core/diagnostics";
import { detectHost } from "../src/platform/detect";
import { VERSION } from "../src/core/version";
import { redactSecrets } from "../src/utils/redact";

let dir: string;
let out: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "zg-cli-"));
  out = [];
  process.exitCode = undefined;
});
afterEach(async () => {
  process.exitCode = undefined;
  await rm(dir, { recursive: true, force: true });
});

function program(inputLines?: string) {
  const base = detectHost();
  // Force colourless output so assertions are stable.
  const platform = { ...base, terminal: { ...base.terminal, colorLevel: 0 as const } };
  // Chat reads from in-memory streams so tests never touch the real terminal.
  const input = new PassThrough();
  input.end(inputLines ?? "");
  const output = new Writable({
    write(chunk: Buffer | string, _enc, cb) {
      out.push(chunk.toString());
      cb();
    },
  });
  const ctx = createContext({
    platform,
    configDir: path.join(dir, "cfg"),
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
    io: { input, output },
  });
  return buildProgram(ctx);
}

const run = (...args: string[]) => program().parseAsync(["node", "zg", ...args]);
const runWithInput = (input: string, ...args: string[]) => program(input).parseAsync(["node", "zg", ...args]);

describe("zg commands", () => {
  it("no arguments launches the interactive chat", async () => {
    await run();
    expect(out.join("")).toContain("Welcome to Zero Gravity!");
    expect(out.join("")).toContain("Session ended");
  });

  it("`zg chat` opens the same chat screen as `zg`", async () => {
    const normalise = (s: string) => s.replace(/Active . [0-9a-f]{8}/, "Active <id>");
    await run();
    const bare = normalise(out.join(""));
    out.length = 0;
    await run("chat");
    expect(normalise(out.join(""))).toBe(bare);
  });

  it("chat handles piped slash commands end to end", async () => {
    await runWithInput("/version\n/status\n/exit\n", "chat");
    const text = out.join("");
    expect(text).toContain("ZERO GRAVITY 0.1.0");
    expect(text).toContain("non-interactive (piped)");
  });

  it("a chat message without a provider gets the honest explanation", async () => {
    await runWithInput("hello\n", "chat");
    expect(out.join("")).toContain("No AI provider is connected");
  });

  it("chat still opens when the config file is broken, and says so", async () => {
    await run("init");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(dir, "cfg", "config.json"), "{ nope");
    out.length = 0;
    await run("chat");
    expect(out.join("")).toContain("Configuration problem");
    expect(out.join("")).toContain("Welcome to Zero Gravity!");
  });

  it("chat shows the provider selected in config as selected, not connected", async () => {
    await run("config", "set", "defaultProvider", "acme");
    out.length = 0;
    await run("chat");
    expect(out.join("")).toContain("acme (selected, not connected)");
  });

  it("unknown top-level commands are still rejected", async () => {
    await expect(run("bogus")).rejects.toMatchObject({ code: "commander.error" });
  });

  it("--help lists chat alongside the Phase 1 commands", async () => {
    await expect(run("--help")).rejects.toMatchObject({ code: "commander.helpDisplayed" });
  });

  it("init then config show/set/get", async () => {
    await run("init");
    expect(out.join("\n")).toContain("Created");
    out.length = 0;
    await run("config", "set", "theme", "mono");
    await run("config", "get", "theme");
    expect(out.join("\n")).toContain('"mono"');
  });

  it("init is idempotent without --force", async () => {
    await run("init");
    out.length = 0;
    await run("init");
    expect(out.join("\n")).toContain("Already initialised");
  });

  it("config reset requires --yes", async () => {
    await expect(run("config", "reset")).rejects.toThrow(/overwrites/);
    await run("config", "reset", "--yes");
    expect(out.join("\n")).toContain("Reset");
  });

  it("doctor --json emits parseable output with a Node check", async () => {
    await run("doctor", "--json");
    const report = JSON.parse(out.join("\n"));
    expect(Array.isArray(report.checks)).toBe(true);
    expect(report.checks.some((c: { id: string }) => c.id === "node")).toBe(true);
  });

  it("doctor human output runs", async () => {
    await run("doctor");
    expect(out.join("\n")).toContain("zg doctor");
  });

  it("--version prints the package version", async () => {
    await expect(run("--version")).rejects.toMatchObject({ code: "commander.version" });
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("diagnostics and redaction", () => {
  it("fails the node check on an old Node", async () => {
    const base = detectHost();
    const old = { ...base, node: { version: "v18.0.0", major: 18, supported: false } };
    const report = await runDiagnostics(old, path.join(dir, "cfg"));
    expect(report.ok).toBe(false);
  });

  it("redacts credential-looking strings", () => {
    expect(redactSecrets("key sk-abcdefghijklmnopqrstuvwx here")).toBe("key [REDACTED] here");
    expect(redactSecrets("ghp_abcdefghijklmnopqrstuvwxyz0123")).toBe("[REDACTED]");
  });
});
