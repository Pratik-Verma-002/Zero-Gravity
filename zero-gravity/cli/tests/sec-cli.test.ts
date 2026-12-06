import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli/program";
import { createContext } from "../src/cli/context";
import { detectHost } from "../src/platform/detect";
import { scanProjectSecrets, secretsText } from "../src/security/report";
import { cleanupAll, tmpWorkspace } from "./helpers/fs-fixtures";
import { secRig } from "./helpers/sec-fixtures";

afterAll(cleanupAll);
let dir: string;
let out: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "zg-seccli-"));
  out = [];
  process.exitCode = undefined;
});
afterEach(async () => {
  process.exitCode = undefined;
  await rm(dir, { recursive: true, force: true });
});

function program(env: Record<string, string | undefined> = {}) {
  const base = detectHost();
  const platform = { ...base, terminal: { ...base.terminal, colorLevel: 0 as const } };
  const input = new PassThrough();
  input.end("");
  const output = new Writable({ write: (_c, _e, cb) => cb() });
  const ctx = createContext({ platform, configDir: path.join(dir, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input, output }, env, fetch: (() => { throw new Error("no network"); }) as never });
  return buildProgram(ctx);
}
const run = (...args: string[]) => program().parseAsync(["node", "zg", ...args]);
const text = () => out.join("\n");

describe("zg security", () => {
  it("bare `zg security` and `status` show the balanced default with all eight levels", async () => {
    await run("security");
    for (const s of ["Security mode: balanced", "1. read-only", "2. analyze", "3. modify", "4. command", "5. dependency", "6. git", "7. external", "8. admin", "Audit log: on", "never skips the normal approval"]) expect(text()).toContain(s);
    out.length = 0;
    await run("security", "status");
    expect(text()).toContain("Security mode: balanced");
  });
  it("config changes the mode and status shows it (strict turns dependency off)", async () => {
    await run("config", "set", "security.mode", "strict");
    out.length = 0;
    await run("security", "status");
    expect(text()).toContain("Security mode: strict");
    expect(text()).toMatch(/5\. dependency\s+deny/);
  });
  it("custom mode: a level set to allow is raised to the floor and the status says so", async () => {
    await run("config", "set", "security.mode", "custom");
    await run("config", "set", "security.levels.command", "allow");
    out.length = 0;
    await run("security", "status");
    expect(text()).toMatch(/4\. command\s+ask/);
    expect(text()).toContain("raised");
  });
  it("rejects unknown modes, unknown levels and bad effects", async () => {
    for (const args of [["security.mode", "off"], ["security.levels.root", "allow"], ["security.levels.modify", "yes"], ["security.audit.retentionDays", "0"]]) {
      let failed = false;
      try {
        await run("config", "set", ...args);
      } catch {
        failed = true;
      }
      expect(`${args.join(" ")}: ${failed}`).toBe(`${args.join(" ")}: true`);
    }
  });
  it("permissions, policies and protected-paths describe what is enforced", async () => {
    await run("security", "permissions");
    expect(text()).toContain("What it covers");
    expect(text()).toContain("Always on, in every mode");
    out.length = 0;
    await run("security", "protected-paths");
    for (const s of [".git/**", ".zg/**", "node_modules/**", ".env", "never read or written"]) expect(text()).toContain(s);
    out.length = 0;
    await run("security", "policies");
    expect(text()).toContain("project can only tighten");
  });
  it("secrets explains credential handling, shows names only and says there is no keychain", async () => {
    const p = program({ OPENAI_API_KEY: "sk-abcdefghijklmnopqrstuvwxyz123456" });
    await p.parseAsync(["node", "zg", "security", "secrets"]);
    expect(text()).toContain("OPENAI_API_KEY");
    expect(text()).toContain("set");
    expect(text()).not.toContain("sk-abcdefghijklmnop");
    expect(text()).toContain("does NOT use the operating system's keychain");
  });
  it("grants lists none; revoke of an unknown id fails; audit works and verifies", async () => {
    await run("security", "grants");
    expect(text()).toContain("No remembered approvals");
    let failed = false;
    try {
      await run("security", "revoke", "g404");
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    out.length = 0;
    await run("security", "audit");
    expect(text()).toContain("Log integrity: chain intact");
  });
  it("audit --export gives csv or json and rejects other formats", async () => {
    await run("security", "audit", "--export", "csv");
    expect(text()).toContain("seq,ts,id,status,operation");
    out.length = 0;
    await run("security", "audit", "--export", "json");
    expect(text().trim().startsWith("[")).toBe(true);
    let failed = false;
    try {
      await run("security", "audit", "--export", "xml");
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });
  it("doctor reports mode, audit, integrity and honest platform / credential-storage notes", async () => {
    await run("security", "doctor");
    for (const s of ["Security mode", "Audit log", "Audit integrity", "Platform checks", "Credential storage", "no OS keychain"]) expect(text()).toContain(s);
  });
  it("`zg doctor` includes the security checks", async () => {
    await run("doctor");
    expect(text()).toContain("Security mode");
  });
  it("reset puts the defaults back and keeps the audit log", async () => {
    await run("config", "set", "security.mode", "strict");
    await run("security", "reset", "--yes");
    out.length = 0;
    await run("security", "status");
    expect(text()).toContain("Security mode: balanced");
    out.length = 0;
    await run("security", "audit");
    expect(text()).toContain("reset security settings");
  });
  it("audit retention and the audit switch are settable; secret-looking values are refused", async () => {
    await run("config", "set", "security.audit.retentionDays", "14");
    await run("config", "get", "security.audit.retentionDays");
    expect(text()).toContain("14");
    let failed = false;
    try {
      await run("config", "set", "security.mode", "sk-abcdefghijklmnopqrstuvwxyz123456");
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  });
});

describe("secret scan", () => {
  it("lists secret-type files without opening them and finds values by file:line only", async () => {
    const t = tmpWorkspace({ ".env": "A=sk-abcdefghijklmnopqrstuvwxyz123456\n", ".gitignore": "node_modules/\n", "src/a.ts": "const k = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';\n", "src/b.ts": "ok\n", "node_modules/x/y.js": "sk-abcdefghijklmnopqrstuvwxyz123456" });
    const s = await scanProjectSecrets(t.root);
    expect(s.sensitiveFiles).toEqual([".env"]);
    expect(s.contentHits).toEqual(["src/a.ts:1"]);
    expect(s.envIgnored).toBe(false);
    const rig = secRig();
    const txt = await secretsText({ engine: rig.engine, projectRoot: t.root, projectPolicyProblem: null, projectPolicyFile: null, platform: "linux", configDir: t.data, env: {} });
    expect(txt).toContain("src/a.ts:1");
    expect(txt).toContain("does not list .env");
    expect(txt).not.toContain("ghp_abcdefghijklmnop");
    expect(txt).not.toContain("sk-abcdefghijklmnop");
  });
  it("does not follow symlinks out of the project", async () => {
    const t = tmpWorkspace({ "a.ts": "x\n" });
    const fs = await import("node:fs");
    fs.symlinkSync(t.outside, path.join(t.root, "link"));
    const s = await scanProjectSecrets(t.root);
    expect(s.scanned).toBe(1);
  });
});
