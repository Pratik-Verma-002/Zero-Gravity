import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli/program";
import { createContext } from "../src/cli/context";
import { detectHost } from "../src/platform/detect";
import { MOCK_SERVER } from "./helpers/mcp-fixtures";

const made: string[] = [];
let base: string;
let proj: string;
let out: string[];
const startCwd = process.cwd();
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "zg-mcpcli-")));
  made.push(base);
  proj = path.join(base, "proj");
  mkdirSync(proj);
  writeFileSync(path.join(proj, "package.json"), "{}");
  process.chdir(proj);
  out = [];
});
afterEach(() => process.chdir(startCwd));
afterAll(() => {
  // Windows keeps a folder busy for a moment after a child process or the working directory used it
  for (const d of made) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* a temp folder that stays busy must not fail the suite; the OS cleans it */ }
  }
});

function ctxFor(input = "", env: Record<string, string | undefined> = {}) {
  const host = detectHost();
  const platform = { ...host, terminal: { ...host.terminal, colorLevel: 0 as const } };
  const inp = new PassThrough();
  inp.end(input);
  const output = new Writable({ write: (c, _e, cb) => (out.push(c.toString()), cb()) });
  return createContext({ platform, configDir: path.join(base, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input: inp, output }, env: { PATH: process.env["PATH"], ...env }, fetch: (() => { throw new Error("no network"); }) as never });
}
const run = (...args: string[]) => buildProgram(ctxFor()).parseAsync(["node", "zg", ...args]);
const runEnv = (env: Record<string, string>, ...args: string[]) => buildProgram(ctxFor("", env)).parseAsync(["node", "zg", ...args]);
const text = () => out.join("\n");
const fails = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};
const cfgFile = () => readFileSync(path.join(base, "cfg", "config.json"), "utf8");
const addMock = () => run("mcp", "add", "mock", "--transport", "stdio", "--command", process.execPath, "--arg", MOCK_SERVER);

describe("zg --help", () => {
  it("lists mcp and integrations with their subcommands", () => {
    const prog = buildProgram(ctxFor());
    const sub = (n: string) => prog.commands.find((c) => c.name() === n)!.commands.flatMap((c) => [c.name(), ...c.aliases()]);
    for (const c of ["mcp", "integrations"]) expect(prog.commands.map((x) => x.name())).toContain(c);
    for (const c of ["list", "add", "remove", "enable", "disable", "inspect", "connect", "disconnect", "status", "tools", "resources", "prompts", "doctor"]) expect(sub("mcp")).toContain(c);
    for (const c of ["list", "search", "categories", "connect", "status", "inspect", "disconnect", "remove", "browse", "refresh", "doctor", "connected"]) expect(sub("integrations")).toContain(c);
  });
});

describe("zg mcp", () => {
  it("add stores names only, never starts anything, and never replaces silently", async () => {
    await run("config", "set", "mcp.enabled", "true");
    await addMock();
    expect(text()).toMatch(/Nothing was started/);
    expect(JSON.parse(cfgFile()).mcp.servers.mock.command).toBe(process.execPath);
    const msg = await fails(run("mcp", "add", "mock", "--transport", "stdio", "--command", "other"));
    expect(msg).toMatch(/already exists/);
    expect(JSON.parse(cfgFile()).mcp.servers.mock.command).toBe(process.execPath);
  });

  it("refuses credentials, shell strings and unsafe URLs, and saves nothing", async () => {
    expect(await fails(run("mcp", "add", "a", "--transport", "stdio", "--command", "npx -y x"))).toMatch(/no spaces or shell/);
    expect(await fails(run("mcp", "add", "b", "--transport", "stdio", "--command", "npx", "--arg", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"))).toMatch(/credential/);
    expect(await fails(run("mcp", "add", "c", "--transport", "stdio", "--command", "npx", "--env", "TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789"))).toMatch(/credential/);
    expect(await fails(run("mcp", "add", "d", "--transport", "stdio", "--command", "npx", "--env", "TOKEN="))).toMatch(/name the variable/);
    expect(await fails(run("mcp", "add", "e", "--transport", "http", "--url", "http://evil.example.com/mcp"))).toMatch(/https/);
    expect(await fails(run("mcp", "add", "f", "--transport", "http", "--url", "https://x.y/mcp?token=abc"))).toMatch(/query/);
    expect(await fails(run("mcp", "add", "g", "--transport", "ftp"))).toMatch(/stdio or http/);
    expect(existsSync(path.join(base, "cfg", "config.json")) ? JSON.parse(cfgFile()).mcp?.servers ?? {} : {}).toEqual({});
  });

  it("lists, enables/disables a server, sets tool decisions and removes with confirmation", async () => {
    await run("config", "set", "mcp.enabled", "true");
    await addMock();
    out = [];
    await run("mcp", "list");
    expect(text()).toMatch(/MCP: ON/);
    expect(text()).toContain("mock");
    await run("mcp", "disable", "mock");
    expect(JSON.parse(cfgFile()).mcp.servers.mock.enabled).toBe(false);
    await run("mcp", "enable", "mock");
    expect(JSON.parse(cfgFile()).mcp.servers.mock.enabled).toBe(true);
    await run("mcp", "policy", "mock", "list_x", "deny");
    expect(JSON.parse(cfgFile()).mcp.servers.mock.toolPolicy).toEqual({ list_x: "deny" });
    expect(await fails(run("mcp", "policy", "mock", "t", "maybe"))).toMatch(/allow, ask, deny/);
    expect(await fails(run("mcp", "remove", "mock"))).toMatch(/no terminal|--yes/);
    expect(JSON.parse(cfgFile()).mcp.servers.mock).toBeTruthy();
    await run("mcp", "remove", "mock", "--yes");
    expect(JSON.parse(cfgFile()).mcp.servers).toEqual({});
    expect(await fails(run("mcp", "remove", "mock", "--yes"))).toMatch(/No MCP server/);
  });

  it("inspect, tools, resources and prompts connect once, show the data, and stop the server", async () => {
    await run("config", "set", "mcp.enabled", "true");
    await addMock();
    out = [];
    await run("mcp", "inspect", "mock");
    expect(text()).toMatch(/State: connected/);
    expect(text()).toMatch(/Tools: 10\s+Resources: 2\s+Prompts: 1/);
    out = [];
    await run("mcp", "tools", "mock");
    expect(text()).toMatch(/mock\.delete_everything\s+destructive/);
    out = [];
    await run("mcp", "resources", "mock", "--read", "mock://docs/readme");
    expect(text()).toContain("Resource text");
    out = [];
    await run("mcp", "resources", "mock", "--read", "mock://docs/blob");
    expect(text()).toMatch(/binary .* not shown and not saved/);
    out = [];
    await run("mcp", "prompts", "mock", "--show", "review");
    expect(text()).toMatch(/required file/);
  });

  it("is refused while MCP is off, and connect to an unknown server is a clear error", async () => {
    await addMock();
    expect(await fails(run("mcp", "inspect", "mock"))).toMatch(/MCP is turned off/);
    await run("config", "set", "mcp.enabled", "true");
    expect(await fails(run("mcp", "inspect", "ghost"))).toMatch(/No MCP server/);
  });

  it("doctor shows names and states but no values", async () => {
    await run("config", "set", "mcp.enabled", "true");
    await run("mcp", "add", "x", "--transport", "stdio", "--command", process.execPath, "--arg", MOCK_SERVER, "--env", "K=UNSET_VAR_NAME");
    out = [];
    await runEnv({ OTHER_SECRET: "supersecretvalue1" }, "mcp", "doctor");
    expect(text()).toMatch(/UNSET_VAR_NAME \(for K\) is not set/);
    expect(text()).not.toContain("supersecretvalue1");
    out = [];
    await run("doctor");
    expect(text()).toMatch(/mcp x/);
  });
});

describe("zg integrations", () => {
  it("lists the catalog with publisher and verification status; search, categories and inspect work", async () => {
    await run("integrations", "list");
    for (const id of ["github", "gitlab", "bitbucket", "firebase", "supabase", "postgresql", "mysql", "mongodb", "sqlite", "vercel", "cloudflare", "netlify", "aws", "playwright", "sentry", "linear", "google-drive", "slack"]) expect(text()).toContain(id);
    out = [];
    await run("integrations", "search", "database");
    expect(text()).toContain("mongodb");
    expect(text()).not.toContain("github");
    out = [];
    await run("integrations", "categories");
    expect(text()).toMatch(/source-control/);
    out = [];
    await run("integrations", "inspect", "supabase");
    expect(text()).toMatch(/read_only=true/);
    expect(text()).toMatch(/NOT confirmed/);
    out = [];
    await run("integrations", "inspect", "postgresql");
    expect(text()).toMatch(/archive/);
    expect(text()).toMatch(/Config: none/);
    expect(await fails(run("integrations", "search", "x", "--category", "nope"))).toMatch(/unknown category/);
    expect(await fails(run("integrations", "inspect", "nope"))).toMatch(/No catalog entry/);
  });

  it("connect shows the access summary first and needs approval; no terminal and no --yes means nothing is added", async () => {
    await run("config", "set", "mcp.enabled", "true");
    out = [];
    const msg = await fails(run("integrations", "connect", "github"));
    expect(text()).toMatch(/Access requested/);
    expect(text()).toMatch(/does NOT authorize everything/);
    expect(msg).toMatch(/no terminal|approval/);
    expect(JSON.parse(cfgFile()).mcp.servers).toEqual({});
  });

  it("with approval but a missing token variable, the server is saved, NEVER shown as connected, and the failure is explained", async () => {
    await run("config", "set", "mcp.enabled", "true");
    out = [];
    const msg = await fails(run("integrations", "connect", "github", "--yes"));
    expect(msg).toMatch(/GITHUB_PERSONAL_ACCESS_TOKEN is not set/);
    expect(text()).toMatch(/NOT connected/);
    expect(text()).not.toMatch(/Connected \(initialized/);
    const saved = JSON.parse(cfgFile()).mcp.servers.github;
    expect(saved).toMatchObject({ integration: "github", authMethod: "env", credentialEnv: "GITHUB_PERSONAL_ACCESS_TOKEN" });
    expect(cfgFile()).not.toMatch(/ghp_/);
    expect(await fails(run("integrations", "connect", "github", "--yes"))).toMatch(/already exists/);
  });

  it("refuses entries zg cannot configure honestly, and binds a connection to this project on request", async () => {
    await run("config", "set", "mcp.enabled", "true");
    for (const id of ["postgresql", "slack", "google-drive", "aws", "bitbucket", "mysql", "sqlite"]) expect(await fails(run("integrations", "connect", id, "--yes"))).toMatch(/cannot be configured/);
    await fails(run("integrations", "connect", "firebase", "--this-project", "--yes"));
    const s = JSON.parse(cfgFile()).mcp.servers;
    const name = Object.keys(s).find((n) => n.startsWith("firebase-"))!;
    expect(name).toBeTruthy();
    expect(s[name].projectPath).toBe(proj);
    out = [];
    await run("integrations", "connected");
    expect(text()).toContain(name);
    await run("integrations", "remove", name, "--yes");
    expect(JSON.parse(cfgFile()).mcp.servers[name]).toBeUndefined();
  });

  it("doctor checks the catalog and does not touch the network", async () => {
    await run("integrations", "doctor");
    expect(text()).toMatch(/Integration catalog\s+18 entries/);
    expect(text()).toMatch(/re-check an entry/);
  });
});
