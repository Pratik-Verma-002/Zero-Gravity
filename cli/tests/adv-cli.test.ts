import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli/program";
import { createContext } from "../src/cli/context";
import { detectHost } from "../src/platform/detect";
import { defaultConfig } from "../src/config/schema";
import { scriptedBackend } from "./helpers/agent-fixtures";
import { PROJECT } from "./helpers/adv-fixtures";
import { startChat, waitFor, type Harness } from "./helpers/harness";

const made: string[] = [];
let base: string, proj: string, out: string[];
const startCwd = process.cwd();
const rd = (rel: string) => readFileSync(path.join(proj, rel), "utf8");

function seed(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "zg-advcli-")));
  made.push(base);
  proj = path.join(base, "proj");
  mkdirSync(proj);
  seed(proj, PROJECT);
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
const pipe = (input: string, ...a: string[]) => buildProgram(ctxFor(input)).parseAsync(["node", "zg", ...a]);
const text = () => out.join("\n");
const fails = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "";
  } catch (e) {
    return `${(e as Error).message} ${(e as { hint?: string }).hint ?? ""}`;
  }
};

describe("zg --help", () => {
  it("lists every Phase 12 command and subcommand", () => {
    const prog = buildProgram(ctxFor());
    const names = prog.commands.map((c) => c.name());
    for (const n of ["analyze", "search", "index", "explain", "debug", "review", "refactor", "test", "docs", "lsp"]) expect(names).toContain(n);
    const sub = (n: string) => prog.commands.find((c) => c.name() === n)!.commands.map((c) => c.name());
    expect(sub("test")).toEqual(["discover", "analyze", "generate"]);
    expect(sub("docs")).toEqual(["generate", "explain"]);
    expect(sub("lsp")).toEqual(["status", "servers", "configure"]);
  });
  it("keeps the older commands", () => {
    const names = buildProgram(ctxFor()).commands.map((c) => c.name());
    for (const n of ["chat", "config", "doctor", "providers", "skills", "plugins", "agents", "mcp"]) expect(names).toContain(n);
  });
});

describe("read-only commands", () => {
  it("zg analyze / --file / --dependencies", async () => {
    await run("analyze");
    expect(text()).toMatch(/Languages:/);
    out = [];
    await run("analyze", "--file", "src/util.ts");
    expect(text()).toContain("Greeter");
    out = [];
    await run("analyze", "--dependencies");
    expect(text()).toMatch(/Package managers: npm/);
  });
  it("zg search <words> and --symbol; usage error when empty", async () => {
    await run("search", "greet");
    expect(text()).toContain("src/util.ts");
    out = [];
    await run("search", "--symbol", "Greeter");
    expect(text()).toContain("src/util.ts:8");
    expect(await fails(run("search"))).toMatch(/Say what to search for/);
  });
  it("zg index: temporary index by default, saved when turned on, status, clear", async () => {
    await run("index");
    expect(text()).toMatch(/Not saved: indexing is off/);
    out = [];
    await run("config", "set", "advanced.indexing.enabled", "true");
    out = [];
    await run("index");
    expect(text()).toMatch(/Saved in zg's data folder/);
    out = [];
    await run("index", "--status");
    expect(text()).toMatch(/Index: saved/);
    out = [];
    await run("index", "--clear");
    expect(text()).toMatch(/Index cleared/);
    expect(existsSync(path.join(proj, "src/util.ts"))).toBe(true);
  });
  it("zg debug reads piped output and a saved log; refuses empty input", async () => {
    await pipe("src/util.ts(3,10): error TS2322: bad type\n", "debug");
    expect(text()).toContain("start here: src/util.ts:3");
    out = [];
    writeFileSync(path.join(proj, "build.out"), "main.c:4:5: error: expected ';'\n");
    await run("debug", "--file", "build.out");
    expect(text()).toContain("[compiler]");
    expect(await fails(pipe("", "debug"))).toMatch(/no error output/);
  });
  it("zg review on files; shows severity, line and confidence", async () => {
    writeFileSync(path.join(proj, "src/bad.ts"), "debugger;\n");
    await run("review", "src/bad.ts");
    expect(text()).toMatch(/\[MEDIUM\] debugger statement left in code {2}\(confirmed\)/);
    expect(text()).toContain("src/bad.ts:1");
  });
  it("zg review without Git explains what to do", async () => {
    expect(await fails(run("review"))).toMatch(/Git repository|Git is not available|Review specific files/);
  });
  it("zg test discover / analyze, zg refactor suggestions, zg lsp status", async () => {
    await run("test", "discover");
    expect(text()).toMatch(/Vitest/);
    out = [];
    await run("test", "analyze");
    expect(text()).toMatch(/without a matching test/);
    out = [];
    await run("refactor");
    expect(text()).toMatch(/\[cycle\]/);
    out = [];
    await run("lsp", "status");
    expect(text()).toMatch(/Language servers: OFF/);
    expect(text()).toMatch(/never downloads or installs/);
  });
  it("explain needs a provider and says so instead of failing obscurely", async () => {
    expect(await fails(run("explain", "src/util.ts"))).toMatch(/provider|model|configured/i);
  });
});

describe("commands that could change files", () => {
  it("zg refactor --symbol --to previews only, with no --apply", async () => {
    await run("refactor", "--symbol", "greet", "--to", "salute");
    expect(text()).toMatch(/Preview only/);
    expect(text()).toMatch(/TEXTUAL/);
    expect(rd("src/util.ts")).toContain("function greet");
    expect(text()).not.toMatch(/Approve with: \/refactor apply/);
  });
  it("--apply asks first; declining changes nothing; accepting changes files and keeps a backup", async () => {
    await runIn("n\n", "refactor", "--symbol", "greet", "--to", "salute", "--apply");
    expect(text()).toMatch(/Nothing was changed/);
    expect(rd("src/util.ts")).toContain("function greet");
    out = [];
    await runIn("y\n", "refactor", "--symbol", "greet", "--to", "salute", "--apply");
    expect(text()).toMatch(/Applied/);
    expect(rd("src/util.ts")).toContain("function salute");
    expect(rd("src/index.ts")).toContain("salute(");
  });
  it("without a terminal and without --yes, --apply never writes", async () => {
    const msg = await fails(run("refactor", "--symbol", "greet", "--to", "salute", "--apply"));
    expect(rd("src/util.ts")).toContain("function greet");
    expect(msg === "" || /confirm|terminal|--yes/i.test(msg)).toBe(true);
  });
  it("zg docs generate previews; --apply --yes writes only the draft file", async () => {
    await run("docs", "generate", "readme");
    expect(text()).toMatch(/Preview only/);
    expect(existsSync(path.join(proj, "README.generated.md"))).toBe(false);
    out = [];
    await run("docs", "generate", "readme", "--apply", "--yes");
    expect(rd("README.generated.md")).toContain("# demo-app");
    expect(rd("README.md")).toBe("# demo\n");
    expect(await fails(run("docs", "generate", "poem"))).toMatch(/Unknown document kind/);
  });
  it("zg lsp configure saves your own command without starting or installing anything", async () => {
    await run("lsp", "configure", "python", "pylsp", "--verbose");
    expect(text()).toContain('python will use "pylsp --verbose"');
    expect(readFileSync(path.join(base, "cfg", "config.json"), "utf8")).toMatch(/pylsp/);
    expect(await fails(run("lsp", "configure", "python", "pylsp; rm -rf /"))).toMatch(/single program name/);
    expect(await fails(run("lsp", "configure", "Not A Lang", "x"))).toMatch(/not a language name/);
  });
});

// ---------- chat slash commands ----------
function chat(backend = scriptedBackend(() => "plain reply")): { h: Harness; dir: string } {
  const data = path.join(base, "data");
  mkdirSync(data, { recursive: true });
  const h = startChat({ backend, workspace: { cwd: proj, homedir: base, dataDir: data }, advanced: { dataDir: data, os: "linux", env: { PATH: process.env["PATH"] } } });
  return { h, dir: data };
}
async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 15000);
  return h.text().slice(from);
}
const mark = (h: Harness): number => h.text().length;
const end = async (h: Harness): Promise<string> => {
  h.input.end();
  await h.done;
  return h.text();
};

describe("slash commands in the chat", () => {
  it("/analyze /search /index /lsp /test /debug /review answer from the project", async () => {
    const { h } = chat();
    let t = await send(h, "/analyze", "Languages:", mark(h));
    expect(t).toContain("typescript");
    t = await send(h, "/analyze src/util.ts", "Greeter", mark(h));
    t = await send(h, "/search --index greet", "src/util.ts", mark(h));
    t = await send(h, "/search greet", "SEARCH", mark(h));
    t = await send(h, "/search --symbol Greeter", "src/util.ts:8", mark(h));
    t = await send(h, "/index --status", "Index:", mark(h));
    t = await send(h, "/lsp", "Language servers:", mark(h));
    t = await send(h, "/test discover", "Vitest", mark(h));
    t = await send(h, "/debug src/a.ts(1,1): error TS2322: bad", "start here: src/a.ts:1", mark(h));
    writeFileSync(path.join(proj, "src/bad.ts"), "debugger;\n");
    t = await send(h, "/review src/bad.ts", "debugger statement", mark(h));
    await end(h);
  });
  it("/refactor previews, nothing changes until /refactor apply, and discard works", async () => {
    const { h } = chat();
    let t = await send(h, "/refactor --symbol greet --to salute", "Approve with: /refactor apply", mark(h));
    expect(t).toMatch(/TEXTUAL/);
    expect(rd("src/util.ts")).toContain("function greet");
    t = await send(h, "/refactor discard", "Discarded", mark(h));
    t = await send(h, "/refactor apply", "Nothing is waiting", mark(h));
    expect(rd("src/util.ts")).toContain("function greet");
    await send(h, "/refactor --symbol greet --to salute", "Approve with", mark(h));
    t = await send(h, "/refactor apply", "Applied", mark(h));
    expect(t).toMatch(/Backup/);
    expect(rd("src/util.ts")).toContain("function salute");
    await end(h);
  });
  it("/docs generate and /test generate stage drafts that need /apply", async () => {
    const { h } = chat(scriptedBackend(() => "```ts\nimport { a } from '../src/a';\nexport const t = a;\n```"));
    let t = await send(h, "/docs generate readme", "Approve with: /docs apply", mark(h));
    expect(existsSync(path.join(proj, "README.generated.md"))).toBe(false);
    await send(h, "/docs apply", "Applied", mark(h));
    expect(existsSync(path.join(proj, "README.generated.md"))).toBe(true);
    t = await send(h, "/test generate src/a.ts", "Approve with: /test apply", mark(h));
    expect(existsSync(path.join(proj, "tests/a.test.ts"))).toBe(false);
    t = await send(h, "/test apply", "Nothing was run", mark(h));
    expect(existsSync(path.join(proj, "tests/a.test.ts"))).toBe(true);
    await end(h);
  });
  it("/explain uses the chat's provider; usage text for missing arguments", async () => {
    const { h } = chat(scriptedBackend(() => "It greets."));
    await send(h, "/explain src/util.ts", "It greets.", mark(h));
    await send(h, "/explain", "Usage: /explain", mark(h));
    await send(h, "/search --symbol", "Usage: /search --symbol", mark(h));
    await send(h, "/docs generate poem", "Unknown document kind", mark(h));
    await end(h);
  });
  it("outside a project, the commands say a project folder is needed", async () => {
    const h = startChat({ backend: scriptedBackend(() => "x") });
    await send(h, "/analyze", "needs a project folder", mark(h));
    await end(h);
  });
  it("shows the new commands in /help", async () => {
    const { h } = chat();
    const t = await send(h, "/help", "/lsp", mark(h));
    for (const c of ["/analyze", "/search", "/explain", "/debug", "/review", "/refactor", "/test", "/docs", "/index"]) expect(t).toContain(c);
    await end(h);
  });
});
