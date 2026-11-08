import { mkdtemp, rm } from "node:fs/promises";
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

function program() {
  const base = detectHost();
  // Force colourless output so assertions are stable.
  const platform = { ...base, terminal: { ...base.terminal, colorLevel: 0 as const } };
  const ctx = createContext({
    platform,
    configDir: path.join(dir, "cfg"),
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
  });
  return buildProgram(ctx);
}

const run = (...args: string[]) => program().parseAsync(["node", "zg", ...args]);

describe("zg commands", () => {
  it("no arguments prints the banner", async () => {
    await run();
    expect(out.join("\n")).toContain("ZERO GRAVITY");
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
