import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli/program";
import { createContext } from "../src/cli/context";
import { detectHost } from "../src/platform/detect";
import { defaultConfig } from "../src/config/schema";
import { ExtLayout } from "../src/extensions/layout";
import { chainPlan, happyBackend, scriptedBackend } from "./helpers/agent-fixtures";
import { cleanupExt, writePlugin, writeSkill } from "./helpers/ext-fixtures";
import { startChat, waitFor, type Harness } from "./helpers/harness";

afterAll(cleanupExt);
const made: string[] = [];
let base: string, proj: string, out: string[];
const startCwd = process.cwd();
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "zg-extcli-")));
  made.push(base);
  proj = path.join(base, "proj");
  mkdirSync(proj);
  writeFileSync(path.join(proj, "package.json"), "{}");
  process.chdir(proj);
  out = [];
});
afterEach(() => process.chdir(startCwd));
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function ctxFor(input = "", tty = false) {
  const host = detectHost();
  const platform = { ...host, terminal: { ...host.terminal, colorLevel: 0 as const } };
  const inp = new PassThrough();
  inp.end(input);
  const output = new Writable({ write: (c, _e, cb) => (out.push(c.toString()), cb()) });
  if (tty) {
    (inp as unknown as { isTTY: boolean }).isTTY = true;
    (output as unknown as { isTTY: boolean }).isTTY = true;
  }
  return createContext({ platform, configDir: path.join(base, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input: inp, output }, env: { PATH: process.env["PATH"] }, fetch: (() => { throw new Error("no network"); }) as never });
}
const run = (...a: string[]) => buildProgram(ctxFor()).parseAsync(["node", "zg", ...a]);
const runIn = (input: string, ...a: string[]) => buildProgram(ctxFor(input, true)).parseAsync(["node", "zg", ...a]);
const text = () => out.join("\n");
const fails = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};

describe("zg --help", () => {
  it("lists skills, plugins and agents with their subcommands", () => {
    const prog = buildProgram(ctxFor());
    const sub = (n: string) => prog.commands.find((c) => c.name() === n)!.commands.map((c) => c.name());
    for (const [c, subs] of [["skills", ["list", "search", "show", "install", "remove", "enable", "disable", "validate"]], ["plugins", ["list", "install", "remove", "enable", "disable", "inspect", "validate", "doctor"]], ["agents", ["list", "create", "show", "edit", "run", "enable", "disable", "remove", "doctor"]]] as const) for (const s of subs) expect(sub(c)).toContain(s);
  });
});

describe("zg skills", () => {
  it("lists built-ins, shows one, searches, and installs a local skill only after confirmation", async () => {
    await run("skills", "list");
    expect(text()).toContain("typescript-development");
    out = [];
    await run("skills", "show", "testing");
    expect(text()).toContain("Needs capabilities");
    out = [];
    await run("skills", "search", "kotlin");
    expect(text()).toContain("kotlin-development");
    const dir = writeSkill(path.join(base, "src"), { id: "cli-skill" });
    out = [];
    expect(await fails(runIn("n\n", "skills", "install", dir))).toMatch(/not approved/i);
    expect(existsSync(path.join(base, "cfg", "skills", "user", "cli-skill"))).toBe(false);
    out = [];
    await runIn("y\n", "skills", "install", dir);
    expect(text()).toContain("Installed cli-skill");
    expect(existsSync(path.join(base, "cfg", "skills", "user", "cli-skill"))).toBe(true);
  });

  it("without a terminal an install needs --yes", async () => {
    const dir = writeSkill(path.join(base, "src"), { id: "needs-yes" });
    expect(await fails(run("skills", "install", dir))).toMatch(/--yes|terminal/);
    await run("skills", "install", dir, "--yes");
    expect(text()).toContain("Installed needs-yes");
  });

  it("validate prints errors and sets a failing exit code; remote installs are refused", async () => {
    const dir = writeSkill(path.join(base, "src"), { id: "bad-one", extra: "oops: 1" });
    process.exitCode = 0;
    await run("skills", "validate", dir);
    expect(text()).toMatch(/\[fail\]/);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    expect(await fails(run("skills", "install", "https://example.com/s.zip", "--yes"))).toMatch(/network|not available/i);
  });

  it("enable/disable/remove work and a built-in cannot be removed", async () => {
    await run("skills", "disable", "testing");
    expect(text()).toContain("disabled");
    await run("skills", "enable", "testing");
    expect(await fails(run("skills", "remove", "testing", "--yes"))).not.toBe("");
  });
});

describe("zg plugins", () => {
  it("is off by default; install is disabled; enable shows the trust statement with limits and needs confirmation", async () => {
    await run("config", "set", "extensions.plugins.enabled", "true");
    const dir = writePlugin(path.join(base, "src"), { id: "cli-plugin", permissions: ["network"] });
    out = [];
    await runIn("y\n", "plugins", "install", dir);
    expect(text()).toMatch(/DISABLED/);
    expect(text()).toContain("network");
    out = [];
    expect(await fails(runIn("n\n", "plugins", "enable", "cli-plugin"))).toMatch(/not approved/i);
    expect(text()).toMatch(/third-party/);
    expect(text()).toMatch(/LIMIT|limit/);
    out = [];
    await run("plugins", "list");
    expect(text()).toMatch(/cli-plugin\s+1\.0\.0\s+disabled/);
    out = [];
    await run("plugins", "enable", "cli-plugin", "--yes");
    await run("plugins", "run", "cli-plugin", "greet", "there");
    expect(text()).toContain("hello there");
    await run("plugins", "doctor");
    await run("plugins", "remove", "cli-plugin", "--yes");
    expect(existsSync(path.join(base, "cfg", "plugins", "installed", "cli-plugin"))).toBe(false);
  });

  it("refuses to install or run while plugins are off", async () => {
    const dir = writePlugin(path.join(base, "src"), { id: "off-plugin" });
    expect(await fails(run("plugins", "install", dir, "--yes"))).toMatch(/turned off/);
  });
});

describe("zg agents", () => {
  it("lists built-ins and creates, shows, edits, disables and removes a custom agent non-interactively", async () => {
    await run("agents", "list");
    expect(text()).toContain("code-reviewer");
    out = [];
    await run("agents", "create", "docs-bot", "--description", "Docs", "--instructions", "Write docs.", "--filesystem", "edit");
    expect(text()).toContain("Created agent docs-bot");
    out = [];
    await run("agents", "show", "docs-bot");
    expect(text()).toContain("filesystem edit");
    expect(text()).toContain("terminal deny");
    await run("agents", "edit", "docs-bot", "--terminal", "ask");
    out = [];
    await run("agents", "show", "docs-bot");
    expect(text()).toContain("terminal ask");
    expect(await fails(run("agents", "edit", "docs-bot"))).toMatch(/Nothing to change/);
    expect(await fails(run("agents", "edit", "docs-bot", "--filesystem", "root"))).toMatch(/not valid/);
    await run("agents", "disable", "docs-bot");
    await run("agents", "remove", "docs-bot", "--yes");
    expect(existsSync(path.join(base, "cfg", "agents", "custom", "docs-bot.yaml"))).toBe(false);
  });

  it("without a terminal it does not guess, and an agent can never be created with unknown permissions", async () => {
    expect(await fails(run("agents", "create"))).toMatch(/needs an id/);
    expect(await fails(run("agents", "create", "x-bot", "--description", "d", "--instructions", "i", "--terminal", "allow"))).toMatch(/not valid/);
  });

  it("run without a ready provider says so and simulates nothing", async () => {
    expect(await fails(run("agents", "run", "code-reviewer", "review", "it"))).toMatch(/No provider/);
  });

  it("doctor and zg doctor include the extension checks", async () => {
    await run("agents", "doctor");
    expect(text()).toMatch(/agent/i);
    out = [];
    await run("doctor");
    expect(text()).toMatch(/Skills/);
    expect(text()).toMatch(/Plugins/);
    expect(text()).toMatch(/Agents/);
  });
});

describe("platform layout", () => {
  it("Termux, Windows, macOS and Linux layouts stay under the data folder and use the right separators", () => {
    const termux = new ExtLayout("/data/data/com.termux/files/home/.config/zero-gravity", "android");
    expect(termux.skillsUser).toBe("/data/data/com.termux/files/home/.config/zero-gravity/skills/user");
    expect(termux.pluginDir("p")).toBe("/data/data/com.termux/files/home/.config/zero-gravity/plugins/installed/p");
    const win = new ExtLayout("C:\\Users\\a\\AppData\\Roaming\\zero-gravity", "windows");
    expect(win.agentsUser).toBe("C:\\Users\\a\\AppData\\Roaming\\zero-gravity\\agents\\custom");
    expect(win.workspaceDir("C:\\code\\app", "skills")).toBe("C:\\code\\app\\.zg\\skills");
    const mac = new ExtLayout("/Users/a/Library/Application Support/zero-gravity", "macos");
    expect(mac.stateFile.startsWith("/Users/a/Library/Application Support/zero-gravity/")).toBe(true);
    for (const l of [termux, win, mac]) expect(l.skillsProject("abc123")).toContain("abc123");
  });
});

// ---- chat -----------------------------------------------------------------------------------

function chat(opts: { backend?: ReturnType<typeof scriptedBackend> } = {}): { h: Harness; dir: string } {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "zg-extchat-")));
  made.push(dir);
  const h = startChat({
    backend: opts.backend ?? happyBackend(chainPlan(1)),
    config: { ...defaultConfig(), extensions: { ...defaultConfig().extensions, plugins: { ...defaultConfig().extensions.plugins, enabled: true } } },
    extensions: { dataDir: dir, os: "linux", env: { PATH: process.env["PATH"] }, projectRoot: null },
  });
  return { h, dir };
}
async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 8000);
  return h.text().slice(from);
}
const mark = (h: Harness): number => h.text().length;
const end = async (h: Harness): Promise<string> => {
  h.input.end();
  await h.done;
  return h.text();
};

describe("slash commands in the chat", () => {
  it("/skills lists, activates explicitly with a reason, adds untrusted guidance to the next request, and deactivates", async () => {
    const backend = scriptedBackend(() => "plain reply");
    const { h } = chat({ backend });
    let m = mark(h);
    let t = await send(h, "/skills", "No skill is active", m);
    expect(t).toContain("typescript-development");
    m = mark(h);
    t = await send(h, "/skills activate testing", "testing", m);
    expect(h.text().slice(m)).toMatch(/activ/i);
    await send(h, "hello there", "plain reply");
    const sys = backend.calls[backend.calls.length - 1]!.messages[0]!.content;
    expect(sys).toMatch(/untrusted/);
    expect(sys.toLowerCase()).toContain("testing");
    m = mark(h);
    await send(h, "/skills deactivate testing", "testing", m);
    const before = backend.calls.length;
    await send(h, "again", "plain reply", mark(h));
    expect(backend.calls.length).toBe(before + 1);
    expect(backend.calls[backend.calls.length - 1]!.messages[0]!.content).not.toMatch(/Skill: testing|skill testing/i);
    await end(h);
  });

  it("/agents and /agent use select an agent without changing the provider; /agent use none clears it", async () => {
    const backend = scriptedBackend(() => "plain reply");
    const { h } = chat({ backend });
    let m = mark(h);
    await send(h, "/agents", "code-reviewer", m);
    m = mark(h);
    const t = await send(h, "/agent use code-reviewer", "selected", m);
    expect(t).toContain("read-files");
    await send(h, "review this", "plain reply", mark(h));
    expect(backend.calls[backend.calls.length - 1]!.messages[0]!.content).toContain("Code Reviewer");
    m = mark(h);
    await send(h, "/agent use none", "default", m);
    await end(h);
  });

  it("/agent run plans, shows status, and stop cancels; /plugins lists nothing installed", async () => {
    const { h } = chat();
    let m = mark(h);
    await send(h, "/agent run code-reviewer review the module", "Run R1", m);
    m = mark(h);
    await send(h, "/agent status R1", "awaiting-approval", m);
    m = mark(h);
    await send(h, "/agent stop R1", "cancelled", m);
    m = mark(h);
    await send(h, "/plugins", "PLUGINS", m);
    await end(h);
  });

  it("existing slash commands still work alongside the new ones", async () => {
    const { h } = chat();
    await send(h, "/help", "/skills");
    expect(h.text()).toContain("/agent");
    expect(h.text()).toContain("/plugins");
    await send(h, "/status", "Provider");
    await end(h);
  });

  it("without extension support the commands say so instead of failing", async () => {
    const h = startChat({ backend: scriptedBackend(() => "x") });
    await send(h, "/skills", "not set up");
    await end(h);
  });
});

void readFileSync;
