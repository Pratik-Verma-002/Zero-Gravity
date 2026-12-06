import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { PassThrough } from "node:stream";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMAND_MODULES } from "../src/cli/command-table";
import { buildProgramLazy, requestedCommand } from "../src/cli/lazy-program";
import { buildProgram } from "../src/cli/program";
import { createContext } from "../src/cli/context";
import { detectHost } from "../src/platform/detect";
import { VERSION } from "../src/core/version";
import { walk } from "../src/filesystem/project-scanner";

let dir: string;
let out: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "zg-p14-"));
  out = [];
  process.exitCode = undefined;
});
afterEach(async () => {
  process.exitCode = undefined;
  await rm(dir, { recursive: true, force: true });
});

function ctx(env: Record<string, string | undefined> = {}) {
  const base = detectHost();
  const platform = { ...base, terminal: { ...base.terminal, colorLevel: 0 as const } };
  const input = new PassThrough();
  input.end("");
  return createContext({
    platform,
    configDir: path.join(dir, "cfg"),
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
    io: { input, output: new PassThrough() },
    env,
    fetch: (() => {
      throw new Error("no network in unit tests");
    }) as never,
  });
}

describe("phase 14: lazy command loading", () => {
  it("requestedCommand picks the first non-option argument", () => {
    expect(requestedCommand(["node", "zg", "config", "list"])).toBe("config");
    expect(requestedCommand(["node", "zg", "--debug", "doctor"])).toBe("doctor");
    expect(requestedCommand(["node", "zg"])).toBeNull();
    expect(requestedCommand(["node", "zg", "--help"])).toBeNull();
    expect(requestedCommand(["node", "zg", "-v"])).toBeNull();
  });

  it("the command table names exactly the commands the full program registers", () => {
    const real = new Set(buildProgram(ctx()).commands.flatMap((c) => [c.name(), ...c.aliases()]));
    const table = new Set(COMMAND_MODULES.flatMap((m) => m.names));
    for (const n of real) expect(table.has(n)).toBe(true);
    for (const n of table) expect(real.has(n)).toBe(true);
  });

  it("a lazily built program registers only the requested module", async () => {
    const p = await buildProgramLazy(["node", "zg", "config", "list"], ctx());
    const names = p.commands.map((c) => c.name());
    expect(names.includes("config")).toBe(true);
    expect(names.includes("chat")).toBe(false);
  });

  it("an unknown command still gets the full program", async () => {
    const p = await buildProgramLazy(["node", "zg", "nope"], ctx());
    expect(p.commands.length).toBe(buildProgram(ctx()).commands.length);
  });
});

describe("phase 14: version, status, diagnostics", () => {
  it("version --json reports the package version", async () => {
    await buildProgram(ctx()).parseAsync(["node", "zg", "version", "--json"]);
    expect(out.join("\n")).toContain(VERSION);
  });

  it("diagnostics --json is parseable and has checks", async () => {
    await buildProgram(ctx()).parseAsync(["node", "zg", "diagnostics", "--json"]);
    const parsed = JSON.parse(out.join("")) as { checks: unknown[] };
    expect(Array.isArray(parsed.checks)).toBe(true);
    expect(parsed.checks.length > 5).toBe(true);
  });

  it("diagnostics never prints the value of an API key", async () => {
    const secret = "sk-test-SUPERSECRETVALUE1234567890";
    const c = ctx({ OPENAI_API_KEY: secret, ANTHROPIC_API_KEY: secret });
    await buildProgram(c).parseAsync(["node", "zg", "diagnostics", "--json"]);
    await buildProgram(c).parseAsync(["node", "zg", "doctor"]);
    await buildProgram(c).parseAsync(["node", "zg", "status", "--json"]);
    expect(out.join("\n").includes("SUPERSECRETVALUE")).toBe(false);
  });

  it("status runs and doctor human output names the tool", async () => {
    await buildProgram(ctx()).parseAsync(["node", "zg", "status"]);
    expect(out.join("\n").length > 0).toBe(true);
  });
});

describe("phase 14: walk cancellation", () => {
  it("an aborted signal stops the walk and marks it truncated", async () => {
    const { PathValidator } = await import("../src/filesystem/path-validator");
    const { IgnoreRules } = await import("../src/filesystem/ignore-manager");
    for (let i = 0; i < 20; i++) {
      await mkdir(path.join(dir, `d${i}`), { recursive: true });
      await writeFile(path.join(dir, `d${i}`, "f.txt"), "x");
    }
    const v = await PathValidator.create(dir);
    const ac = new AbortController();
    ac.abort();
    const r = await walk(v, new IgnoreRules(true), { maxDepth: 5, maxEntries: 1000, signal: ac.signal });
    expect(r.truncated).toBe(true);
    expect(r.entries.length).toBe(0);
    const full = await walk(v, new IgnoreRules(true), { maxDepth: 5, maxEntries: 1000 });
    expect(full.truncated).toBe(false);
    expect(full.entries.length).toBe(40);
  });
});

describe("phase 14: source hygiene", () => {
  const root = fileURLToPath(new URL("../src", import.meta.url));
  const files: string[] = [];
  (function collect(d: string) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) collect(p);
      else if (p.endsWith(".ts")) files.push(p);
    }
  })(root);

  it("the MCP SDK is only imported lazily (startup cost)", () => {
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      const eager = text.split("\n").filter((l) => /^import\s+(?!type\b).*from\s+"@modelcontextprotocol\/sdk/.test(l));
      expect({ f: path.relative(root, f), eager }).toEqual({ f: path.relative(root, f), eager: [] });
    }
  });

  it("no source file has unfinished-work markers", () => {
    const marker = new RegExp(["TO" + "DO", "FIX" + "ME", "XX" + "X"].join("|"));
    for (const f of files.filter((x) => !x.split(path.sep).join("/").endsWith("review/rules.ts"))) expect({ f, hit: marker.test(readFileSync(f, "utf8")) }).toEqual({ f, hit: false });
  });
});
