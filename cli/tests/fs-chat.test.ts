import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseReadArgs, parseSearchArgs, splitArgs } from "../src/chat/fs-commands";
import type { Plan } from "../src/agent/agent-types";
import { analysis, json, scriptedBackend, step } from "./helpers/agent-fixtures";
import { cleanupAll, tmpWorkspace, type Tmp } from "./helpers/fs-fixtures";
import { startChat, waitFor, type Harness } from "./helpers/harness";

afterAll(cleanupAll);

const APP = "export const greeting = 'Hello';\nexport const name = 'zg';\n";
const proj = () => tmpWorkspace({ "package.json": '{"name":"demo"}', "src/app.ts": APP, "docs/guide.md": "Hello docs\n", ".env": "API_KEY=abc123\n" });
const ws = (t: Tmp) => ({ cwd: t.root, homedir: path.join(path.dirname(t.root), "no-home"), dataDir: t.data });

async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 4000);
  return h.text().slice(from);
}
const quiet = () => scriptedBackend(() => "plain reply");

describe("filesystem slash commands: parsing", () => {
  it("parses /read arguments", () => {
    expect(parseReadArgs("src/a.ts")).toEqual({ ok: true, path: "src/a.ts", allowSensitive: false });
    expect(parseReadArgs("src/a.ts 10-20")).toEqual({ ok: true, path: "src/a.ts", range: { start: 10, end: 20 }, allowSensitive: false });
    expect(parseReadArgs("src/a.ts 5")).toEqual({ ok: true, path: "src/a.ts", range: { start: 5, end: 124 }, allowSensitive: false });
    expect(parseReadArgs('"my dir/a b.ts" allow')).toEqual({ ok: true, path: "my dir/a b.ts", allowSensitive: true });
    for (const bad of ["", "a.ts 0-3", "a.ts 9-3", "a.ts foo", "a.ts 1-2 3-4"]) expect(parseReadArgs(bad).ok).toBe(false);
  });
  it("parses /search arguments", () => {
    expect(parseSearchArgs("hello world")).toEqual({ ok: true, mode: "text", query: "hello world", caseSensitive: false });
    expect(parseSearchArgs("name util")).toEqual({ ok: true, mode: "name", query: "util", caseSensitive: false });
    expect(parseSearchArgs("ext .ts --case")).toEqual({ ok: true, mode: "ext", query: ".ts", caseSensitive: true });
    expect(parseSearchArgs("--case Foo")).toEqual({ ok: true, mode: "text", query: "Foo", caseSensitive: true });
    expect(parseSearchArgs("   ").ok).toBe(false);
    expect(splitArgs(`a "b c" 'd e' f`)).toEqual(["a", "b c", "d e", "f"]);
  });
});

describe("filesystem slash commands in the chat", () => {
  it("/project, /tree, /read, /search describe and show the real project", async () => {
    const t = proj();
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const project = await send(h, "/project", "PROJECT");
    // a long temporary path (macOS: /private/var/folders/...) is cut to the terminal width with an ellipsis, so check its start
    expect(project).toContain(t.root.slice(0, 30));
    expect(project).toContain("Node.js");
    expect(project).toContain("nearest project folder");
    expect(project).toContain("each diff");
    let at = h.text().length;
    const tree = await send(h, "/tree", "PROJECT TREE", at);
    expect(tree).toContain("src/");
    expect(tree).toContain("app.ts");
    expect(tree).toContain(".env (protected)");
    at = h.text().length;
    const file = await send(h, "/read src/app.ts 2", "FILE  src/app.ts", at);
    expect(file).toContain("2  export const name = 'zg';");
    expect(file).toContain("showing 2-");
    at = h.text().length;
    const found = await send(h, "/search hello", "SEARCH", at);
    expect(found).toContain("src/app.ts:1");
    expect(found).toContain("docs/guide.md:1");
    expect(found).not.toContain("API_KEY");
    at = h.text().length;
    expect(await send(h, "/search name guide", "docs/guide.md", at)).toContain("1 match");
    h.input.end();
    await h.done;
  });
  it("protected and outside files are refused, and only an explicit allow reads a protected file for the user", async () => {
    const t = proj();
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    expect(await send(h, "/read .env", "will not read it")).toContain("environment file");
    let at = h.text().length;
    expect(await send(h, "/read ../outside/outside.txt", "outside", at)).toContain("..");
    at = h.text().length;
    expect(await send(h, "/read missing.ts", "does not exist", at)).toContain("missing.ts");
    at = h.text().length;
    const allowed = await send(h, "/read .env allow", "API_KEY", at);
    expect(allowed).toContain("explicit permission");
    expect(allowed).toContain("nothing was sent");
    h.input.end();
    await h.done;
  });
  it("says so when file access is not set up or the folder is the home directory", async () => {
    const none = startChat({ backend: quiet() });
    none.input.write("/project\n/read a.txt\n");
    none.input.end();
    await none.done;
    expect(none.text()).toContain("not set up");
    const t = tmpWorkspace({ "a.txt": "x" });
    const home = startChat({ backend: quiet(), workspace: { cwd: t.root, homedir: t.root, dataDir: t.data } });
    home.input.write("/project\n/tree\n");
    home.input.end();
    await home.done;
    expect(home.text()).toContain("does not use your home folder");
  });
  it("a configured project root is honoured and shown", async () => {
    const t = proj();
    const other = tmpWorkspace({ "a.txt": "x" });
    const cfg = (await import("../src/config/schema")).defaultConfig();
    cfg.filesystem.projectRoot = t.root;
    const h = startChat({ backend: quiet(), config: { filesystem: cfg.filesystem }, workspace: { cwd: other.root, homedir: "/nonexistent", dataDir: other.data } });
    expect(await send(h, "/project", "PROJECT")).toContain("filesystem.projectRoot");
    h.input.end();
    await h.done;
  });
  it("/backups with nothing yet, bad /restore usage, unknown ids", async () => {
    const h = startChat({ backend: quiet(), workspace: ws(proj()) });
    h.input.write("/backups\n/restore\n/restore op-nothing-here1 confirm\n/restore ../x\n");
    h.input.end();
    await h.done;
    const t = h.text();
    expect(t).toContain("no backups for this project yet");
    expect(t).toContain("Use /restore <id> to preview");
    expect(t).toContain("There is no backup with id");
    expect(t).toContain("not a valid operation id");
  });
});

describe("the complete workflow in the chat: plan, preview, approve, apply, restore", () => {
  const plan: Plan = {
    title: "Change greeting",
    steps: [step("s1", { title: "Read the app file", capabilities: ["read-files"], targets: ["src/app.ts"] }), step("s2", { title: "Change the greeting", dependsOn: ["s1"], capabilities: ["modify-files"], risk: "medium", targets: ["src/app.ts"] }), step("s3", { title: "Verify the change", dependsOn: ["s2"] })],
  };
  const edit = { operations: [{ op: "edit", path: "src/app.ts", edits: [{ type: "replace-text", find: "'Hello'", replace: "'Welcome to Zero Gravity'" }] }] };
  const backend = () => scriptedBackend((c) => (c.kind === "analysis" ? json(analysis({ category: "create-feature", needsFileChanges: true })) : c.kind === "plan" ? json(plan) : c.kind === "proposal" ? json(edit) : "ok"));

  it("shows the diff first, changes nothing until /task approve-step, then reports and can restore", async () => {
    const t = proj();
    const h = startChat({ backend: backend(), workspace: ws(t) });
    const planned = await send(h, "/task new change the greeting", "Nothing has run");
    expect(planned).toContain("modify-files");
    expect(planned).not.toContain("cannot do yet");
    let at = h.text().length;
    const preview = await send(h, "/task approve", "Nothing has been changed yet", at);
    expect(preview).toContain("CHANGE PREVIEW");
    expect(preview).toContain("File: src/app.ts");
    expect(preview).toContain("-export const greeting = 'Hello';");
    expect(preview).toContain("+export const greeting = 'Welcome to Zero Gravity';");
    expect(preview).toContain("/task approve-step");
    expect(readFileSync(path.join(t.root, "src/app.ts"), "utf8")).toBe(APP);
    at = h.text().length;
    const status = await send(h, "/task status", "CHANGE PREVIEW", at);
    expect(status).toContain("waiting for your approval of a step");
    at = h.text().length;
    const done = await send(h, "/task approve-step", "Task completed", at);
    expect(done).toContain("edited src/app.ts (+1 -1)");
    expect(readFileSync(path.join(t.root, "src/app.ts"), "utf8")).toContain("Welcome to Zero Gravity");
    at = h.text().length;
    const list = await send(h, "/backups", "BACKUPS", at);
    const id = /(op-\d{14}-[0-9a-f]{6})/.exec(list)![1]!;
    expect(list).toContain("src/app.ts");
    expect(list).not.toContain("Hello");
    at = h.text().length;
    expect(await send(h, `/restore ${id}`, "RESTORE PREVIEW", at)).toContain("restore src/app.ts");
    expect(readFileSync(path.join(t.root, "src/app.ts"), "utf8")).toContain("Welcome");
    at = h.text().length;
    await send(h, `/restore ${id} confirm`, "RESTORED", at);
    expect(readFileSync(path.join(t.root, "src/app.ts"), "utf8")).toBe(APP);
    h.input.end();
    await h.done;
  });
  it("/task skip-step rejects the diff and nothing changes", async () => {
    const t = proj();
    const h = startChat({ backend: backend(), workspace: ws(t) });
    await send(h, "/task new change the greeting", "Nothing has run");
    await send(h, "/task approve", "Nothing has been changed yet");
    const at = h.text().length;
    await send(h, "/task skip-step", "skipped", at);
    expect(readFileSync(path.join(t.root, "src/app.ts"), "utf8")).toBe(APP);
    h.input.end();
    await h.done;
  });
  it("a stale file is reported and left alone", async () => {
    const t = proj();
    const h = startChat({ backend: backend(), workspace: ws(t) });
    await send(h, "/task new change the greeting", "Nothing has run");
    await send(h, "/task approve", "Nothing has been changed yet");
    writeFileSync(path.join(t.root, "src/app.ts"), "// edited by hand\n");
    const at = h.text().length;
    const out = await send(h, "/task approve-step", "changed since you reviewed", at);
    expect(out).toContain("failed");
    expect(readFileSync(path.join(t.root, "src/app.ts"), "utf8")).toBe("// edited by hand\n");
    h.input.end();
    await h.done;
  });
  it("read-only approval mode blocks the change and the chat explains why", async () => {
    const t = proj();
    const h = startChat({ backend: backend(), workspace: ws(t), config: { approvalMode: "read-only" } });
    await send(h, "/task new change the greeting", "Nothing has run");
    const at = h.text().length;
    const out = await send(h, "/task approve", "blocked", at);
    expect(out).toContain("read-only");
    expect(readFileSync(path.join(t.root, "src/app.ts"), "utf8")).toBe(APP);
    h.input.end();
    await h.done;
  });
});
