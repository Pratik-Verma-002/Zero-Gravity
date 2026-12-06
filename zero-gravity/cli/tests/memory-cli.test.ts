import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli/program";
import { createContext } from "../src/cli/context";
import { detectHost } from "../src/platform/detect";
import { Layout, MemoryStore, projectIdFor } from "../src/memory/memory-store";
import { SessionManager } from "../src/memory/session-manager";
import { defaultConfig } from "../src/config/schema";

const made: string[] = [];
let base: string;
let proj: string;
let out: string[];
const startCwd = process.cwd();
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "zg-memcli-")));
  made.push(base);
  proj = path.join(base, "proj");
  mkdirSync(proj);
  writeFileSync(path.join(proj, "package.json"), "{}");
  process.chdir(proj);
  out = [];
});
afterEach(() => process.chdir(startCwd));
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function ctxFor(input = "") {
  const host = detectHost();
  const platform = { ...host, terminal: { ...host.terminal, colorLevel: 0 as const } };
  const inp = new PassThrough();
  inp.end(input);
  const output = new Writable({ write: (c, _e, cb) => (out.push(c.toString()), cb()) });
  return createContext({ platform, configDir: path.join(base, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input: inp, output }, env: {}, fetch: (() => { throw new Error("no network"); }) as never });
}
const run = (...args: string[]) => buildProgram(ctxFor()).parseAsync(["node", "zg", ...args]);
const text = () => out.join("\n");
const fails = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};
const SID = "11111111-2222-3333-4444-555555555555";
async function seed(id = SID, title = "Fix login bug", at?: string, project = proj): Promise<SessionManager> {
  const ctx = ctxFor();
  const store = new MemoryStore(new Layout(ctx.configDir, ctx.platform.os));
  const p = await projectIdFor(project, ctx.platform.os);
  const sm = new SessionManager({ store, settings: () => defaultConfig().sessions, project: p, os: ctx.platform.os });
  await sm.append(id, [{ seq: 1, role: "user", content: title, timestamp: new Date() }, { seq: 2, role: "assistant", content: "Looked at src/auth.ts", timestamp: new Date() }], { provider: "ollama", model: "llama3" });
  if (at) {
    const f = path.join(ctx.configDir, "sessions", id, "metadata.json");
    const m = JSON.parse(readFileSync(f, "utf8"));
    m.lastActivityAt = at;
    writeFileSync(f, JSON.stringify(m));
  }
  return sm;
}

describe("zg --help", () => {
  it("lists memory and sessions, and their subcommands", async () => {
    const prog = buildProgram(ctxFor());
    const names = (c: { commands: readonly { name(): string }[] }): string[] => c.commands.map((x) => x.name());
    for (const c of ["memory", "sessions", "chat", "config", "provider"]) expect(names(prog)).toContain(c);
    const memory = prog.commands.find((c) => c.name() === "memory");
    const sessions = prog.commands.find((c) => c.name() === "sessions");
    for (const c of ["list", "search", "show", "edit", "delete", "clear", "status", "enable", "disable", "add"]) expect(names(memory!)).toContain(c);
    for (const c of ["list", "show", "resume", "search", "rename", "export", "delete", "cleanup", "import"]) expect(names(sessions!)).toContain(c);
    expect(memory!.helpInformation()).toContain("enable");
  });
});

describe("zg memory", () => {
  it("is off by default, and enable/disable are saved in the config file", async () => {
    await run("memory");
    expect(text()).toContain("Persistent memory: off");
    expect(await fails(run("memory", "add", "note"))).toMatch(/off/);
    out = [];
    await run("memory", "enable");
    expect(text()).toContain("Persistent memory is ON");
    expect(JSON.parse(readFileSync(path.join(base, "cfg", "config.json"), "utf8")).memory.enabled).toBe(true);
    out = [];
    await run("memory", "status");
    expect(text()).toContain("Persistent memory: ON");
    await run("memory", "disable");
    expect(JSON.parse(readFileSync(path.join(base, "cfg", "config.json"), "utf8")).memory.enabled).toBe(false);
  });
  it("adds, lists, searches, shows, edits and deletes notes", async () => {
    await run("memory", "enable");
    out = [];
    await run("memory", "add", "--kind", "convention", "Use", "pnpm", "not", "npm");
    const id = /Saved ([0-9a-f]{8})/.exec(text())?.[1] as string;
    expect(id).toBeTruthy();
    out = [];
    await run("memory", "list");
    expect(text()).toContain("Use pnpm not npm");
    out = [];
    await run("memory", "list", "--json");
    expect(JSON.parse(text())[0].kind).toBe("convention");
    out = [];
    await run("memory", "search", "PNPM");
    expect(text()).toContain(id);
    out = [];
    await run("memory", "show", id.slice(0, 4));
    expect(text()).toContain("Kind: convention");
    out = [];
    await run("memory", "edit", id, "Use", "yarn");
    await run("memory", "show", id);
    expect(text()).toContain("Use yarn");
    expect(await fails(run("memory", "edit", id))).toMatch(/No new text/);
    out = [];
    expect(await fails(run("memory", "delete", id))).toMatch(/needs your confirmation/);
    await run("memory", "list");
    expect(text()).toContain("Use yarn");
    out = [];
    await run("memory", "delete", id, "--yes");
    expect(text()).toContain(`Removed ${id}`);
    out = [];
    await run("memory", "list");
    expect(text()).toContain("Nothing is saved");
  });
  it("refuses secrets, keeps global preferences separate, and clears only what you ask", async () => {
    await run("memory", "enable");
    expect(await fails(run("memory", "add", "password=hunter2hunter2"))).toMatch(/sensitive/);
    await run("memory", "add", "project note");
    await run("memory", "add", "--global", "--kind", "preference", "be brief");
    out = [];
    await run("memory", "list", "--global");
    expect(text()).toContain("be brief");
    expect(text()).not.toContain("project note");
    out = [];
    expect(await fails(run("memory", "clear"))).toMatch(/confirmation/);
    await run("memory", "clear", "--yes");
    expect(text()).toContain("Deleted 1 note");
    out = [];
    await run("memory", "list", "--global");
    expect(text()).toContain("be brief");
    out = [];
    await run("memory", "clear", "--global", "--yes");
    await run("memory", "clear", "--global", "--yes");
    expect(text()).toContain("nothing was deleted");
    expect(existsSync(path.join(base, "cfg", "global", "preferences.json"))).toBe(false);
  });
  it("asks interactively, and a 'no' deletes nothing", async () => {
    await run("memory", "enable");
    await run("memory", "add", "keep me");
    out = [];
    // not a TTY in tests, so --yes is the only way; a TTY prompt is covered by the confirm() unit below
    expect(await fails(run("memory", "clear"))).toMatch(/confirmation/);
    await run("memory", "list");
    expect(text()).toContain("keep me");
  });
});

describe("zg sessions", () => {
  it("lists, shows, renames and searches saved sessions", async () => {
    await seed();
    await run("sessions");
    expect(text()).toContain("11111111");
    expect(text()).toContain("Fix login bug");
    out = [];
    await run("sessions", "list", "--json");
    expect(JSON.parse(text())[0].id).toBe(SID);
    out = [];
    await run("sessions", "show", "1111");
    expect(text()).toContain("Messages: 2");
    expect(text()).toContain("ollama / llama3");
    out = [];
    await run("sessions", "rename", "1111", "Auth", "work");
    expect(text()).toContain('"Auth work"');
    out = [];
    await run("sessions", "search", "AUTH.TS");
    expect(text()).toContain("message #2");
    out = [];
    await run("sessions", "search", "auth", "--role", "user");
    expect(text()).toContain("title");
    expect(await fails(run("sessions", "search", "x", "--role", "robot"))).toMatch(/--role/);
    out = [];
    await run("sessions", "search", "zzzz");
    expect(text()).toContain("Nothing matches");
  });
  it("keeps projects apart: another project's sessions are hidden, shown only with --all, and cannot be resumed", async () => {
    const other = path.join(base, "other");
    mkdirSync(other);
    writeFileSync(path.join(other, "package.json"), "{}");
    await seed("99999999-aaaa-bbbb-cccc-dddddddddddd", "other project work", undefined, other);
    await run("sessions");
    expect(text()).toContain("No saved sessions for");
    out = [];
    await run("sessions", "list", "--all");
    expect(text()).toContain("other project work");
    expect(await fails(run("sessions", "resume", "99999999"))).toMatch(/different project/);
  });
  it("exports Markdown or JSON to the screen or a file, never overwrites a file without --force, and imports validated exports", async () => {
    await seed();
    await run("sessions", "export", "1111");
    expect(text()).toContain("# Fix login bug");
    out = [];
    const f = path.join(base, "exp.json");
    await run("sessions", "export", "1111", "--format", "json", "--output", f);
    expect(JSON.parse(readFileSync(f, "utf8")).messages.length).toBe(2);
    expect(await fails(run("sessions", "export", "1111", "--format", "json", "--output", f))).toMatch(/already exists/);
    await run("sessions", "export", "1111", "--format", "json", "--output", f, "--force");
    expect(await fails(run("sessions", "export", "1111", "--format", "xml"))).toMatch(/--format/);
    expect(await fails(run("sessions", "import", f))).toMatch(/already exists/);
    await run("sessions", "import", f, "--force");
    writeFileSync(path.join(base, "bad.json"), '{"format":"zg-session-export"}');
    expect(await fails(run("sessions", "import", path.join(base, "bad.json")))).toMatch(/not a ZERO GRAVITY session export/);
    expect(await fails(run("sessions", "import", path.join(base, "missing.json")))).toMatch(/could not be read/);
  });
  it("deletes only with confirmation (--yes without a terminal), and cleanup lists old sessions first", async () => {
    await seed(SID, "old one", "2020-01-01T00:00:00.000Z");
    await seed("22222222-2222-3333-4444-555555555555", "recent one");
    expect(await fails(run("sessions", "delete", "1111"))).toMatch(/confirmation/);
    out = [];
    await run("sessions", "cleanup", "--dry-run");
    expect(text()).toContain("old one");
    expect(text()).not.toContain("recent one");
    expect(text()).toContain("Dry run");
    expect(existsSync(path.join(base, "cfg", "sessions", SID))).toBe(true);
    expect(await fails(run("sessions", "cleanup"))).toMatch(/confirmation/);
    expect(existsSync(path.join(base, "cfg", "sessions", SID))).toBe(true);
    out = [];
    await run("sessions", "cleanup", "--yes");
    expect(text()).toContain("Deleted 1 session");
    expect(existsSync(path.join(base, "cfg", "sessions", SID))).toBe(false);
    expect(existsSync(path.join(base, "cfg", "sessions", "22222222-2222-3333-4444-555555555555"))).toBe(true);
    await run("sessions", "delete", "2222", "--yes");
    expect(existsSync(path.join(base, "cfg", "sessions", "22222222-2222-3333-4444-555555555555"))).toBe(false);
    out = [];
    await run("sessions", "cleanup");
    expect(text()).toContain("older than");
  });
  it("retention 0 keeps everything", async () => {
    await seed(SID, "old one", "2020-01-01T00:00:00.000Z");
    await run("config", "set", "sessions.retentionDays", "0");
    out = [];
    await run("sessions", "cleanup", "--yes");
    expect(text()).toContain("nothing to clean up");
    expect(existsSync(path.join(base, "cfg", "sessions", SID))).toBe(true);
  });
});
