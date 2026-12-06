import { chmodSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Plan } from "../src/agent/agent-types";
import { defaultConfig } from "../src/config/schema";
import { analysis, json, scriptedBackend, step } from "./helpers/agent-fixtures";
import { cleanupAll, tmpWorkspace, type Tmp } from "./helpers/fs-fixtures";
import { startChat, waitFor, type Harness } from "./helpers/harness";

afterAll(cleanupAll);

const proj = (extra: Record<string, string> = {}) => tmpWorkspace({ "package.json": '{"name":"demo","scripts":{"test":"node t.js"}}', "hello.js": "console.log('hello out'); console.error('hello err');", ...extra });
const ws = (t: Tmp) => ({ cwd: t.root, homedir: path.join(path.dirname(t.root), "no-home"), dataDir: t.data });
const quiet = () => scriptedBackend(() => "plain reply");

async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 6000);
  return h.text().slice(from);
}
const mark = (h: Harness): number => h.text().length;

describe("/exec in the chat", () => {
  it("shows help, and says so when there is no project folder", async () => {
    const h = startChat({ backend: quiet(), workspace: ws(proj()) });
    const help = await send(h, "/exec help", "EXECUTION COMMANDS");
    for (const w of ["/exec run", "/exec cmd", "/exec approve", "/exec reject", "/exec status", "/exec cancel", "/exec history", "/exec clear", "Ctrl+C"]) expect(help).toContain(w);
    h.input.end();
    await h.done;
    const none = startChat({ backend: quiet() });
    none.input.write("/exec status\n/exec cmd ls\n");
    none.input.end();
    await none.done;
    expect(none.text()).toContain("not set up");
  });
  it("previews first, runs nothing, then streams output with exit code and status after /exec approve", async () => {
    const t = proj();
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const preview = await send(h, "/exec cmd node hello.js", "Nothing has been run yet");
    expect(preview).toContain("COMMAND PREVIEW");
    expect(preview).toContain("node hello.js");
    expect(preview).toContain("Working directory:");
    expect(preview).toContain("Risk:");
    expect(preview).toContain("Medium");
    expect(preview).toContain("[Approve] /exec approve");
    expect(preview).toContain("[Reject] /exec reject");
    expect(preview).toContain("Approval is not proof the command is harmless");
    expect(preview).not.toContain("hello out");
    const at = mark(h);
    const status = await send(h, "/exec status", "EXECUTION STATUS", at);
    expect(status).toContain("node hello.js");
    expect(status).toContain("[risk: medium]");
    expect(status).toContain("not a sandbox");
    const at2 = mark(h);
    const run = await send(h, "/exec approve", "Exit code: 0", at2);
    expect(run).toContain("EXECUTION");
    expect(run).toContain("Command:");
    expect(run).toContain("Status:");
    expect(run).toContain("Running...");
    expect(run).toContain("hello out");
    expect(run).toContain("hello err");
    expect(run.indexOf("Running...")).toBeLessThan(run.indexOf("hello out"));
    await waitFor(() => /Status:\s+Completed/.test(h.text().slice(at2)), "completed status");
    const at3 = mark(h);
    const hist = await send(h, "/exec history", "EXECUTION HISTORY", at3);
    expect(hist).toContain("Completed");
    expect(hist).toContain("node hello.js");
    const at4 = mark(h);
    const one = await send(h, "/exec history 1", "EXECUTION 1", at4);
    expect(one).toContain("hello out");
    expect(one).toContain("Completed with exit code 0");
    h.input.end();
    await h.done;
  });
  it("one approval runs one command: a second /exec approve finds nothing waiting", async () => {
    const t = proj();
    writeFileSync(path.join(t.root, "count.js"), "require('node:fs').appendFileSync('runs.txt','x')");
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    await send(h, "/exec cmd node count.js", "Nothing has been run yet");
    await send(h, "/exec approve", "Exit code: 0");
    const at = mark(h);
    expect(await send(h, "/exec approve", "No command is waiting", at)).toContain("No command is waiting");
    expect((await import("node:fs")).readFileSync(path.join(t.root, "runs.txt"), "utf8")).toBe("x");
    h.input.end();
    await h.done;
  });
  it("shows a failing exit code and status", async () => {
    const t = proj({ "bad.js": "console.error('went wrong'); process.exit(3)" });
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    await send(h, "/exec cmd node bad.js", "Nothing has been run yet");
    const out = await send(h, "/exec approve", "Exit code: 3");
    expect(out).toContain("went wrong");
    await waitFor(() => /Status:\s+Failed/.test(h.text()), "failed status");
    expect(h.text()).toContain("Failed with exit code 3");
    h.input.end();
    await h.done;
  });
  it("blocked commands are shown as blocked and cannot be approved; nothing runs", async () => {
    const t = proj();
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const out = await send(h, "/exec cmd rm -rf .", "Blocked");
    expect(out).toContain("cannot be run");
    expect(out).toContain("Risk:");
    expect(out).not.toContain("[Approve]");
    const at = mark(h);
    expect(await send(h, "/exec approve confirm", "No command is waiting", at)).toContain("No command is waiting");
    expect(existsSync(path.join(t.root, "package.json"))).toBe(true);
    for (const bad of ["cat .env", "ls ../..", "sudo ls"]) {
      const a = mark(h);
      expect(await send(h, `/exec cmd ${bad}`, "cannot be run", a)).toContain("Blocked");
    }
    h.input.end();
    await h.done;
  });
  // POSIX-only: needs an executable #!/bin/sh script (not runnable on Windows)
  it.skipIf(process.platform === "win32")("a high-risk command needs 'confirm'; a plain approve is refused and the command stays waiting", async () => {
    const t = proj();
    writeFileSync(path.join(t.root, "tool.sh"), "#!/bin/sh\necho from-tool\n");
    chmodSync(path.join(t.root, "tool.sh"), 0o755);
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const pv = await send(h, "/exec cmd ./tool.sh", "Nothing has been run yet");
    expect(pv).toContain("High");
    expect(pv).toContain("approve confirm");
    const at = mark(h);
    expect(await send(h, "/exec approve", "high risk or uses a shell", at)).toContain("/exec approve confirm");
    expect(h.text().slice(at)).not.toContain("from-tool");
    const at2 = mark(h);
    expect(await send(h, "/exec approve confirm", "from-tool", at2)).toContain("from-tool");
    h.input.end();
    await h.done;
  });
  it("shell syntax is off by default and explained; with it on, the preview says SHELL MODE and needs confirm", async () => {
    const t = proj();
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const off = await send(h, "/exec cmd node hello.js | cat", "needs a shell");
    expect(off).toContain("execution.shell");
    h.input.end();
    await h.done;
    const cfg = defaultConfig();
    cfg.execution.shell = "ask";
    const h2 = startChat({ backend: quiet(), workspace: ws(t), config: { execution: cfg.execution } });
    const on = await send(h2, "/exec cmd node hello.js | cat", "Nothing has been run yet");
    expect(on).toContain("SHELL MODE");
    expect(on).toContain("approve confirm");
    const at = mark(h2);
    expect(await send(h2, "/exec approve confirm", "hello out", at)).toContain("hello out");
    h2.input.end();
    await h2.done;
  });
  it("/exec reject and /exec cancel dismiss the waiting command without running it", async () => {
    const t = proj({ "mark.js": "require('node:fs').writeFileSync('mark.txt','x')" });
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    await send(h, "/exec cmd node mark.js", "Nothing has been run yet");
    const a = mark(h);
    expect(await send(h, "/exec reject", "was not run", a)).toContain("Rejected");
    await send(h, "/exec cmd node mark.js", "Nothing has been run yet", mark(h));
    const b = mark(h);
    expect(await send(h, "/exec cancel", "Dismissed", b)).toContain("Nothing was run");
    const c = mark(h);
    expect(await send(h, "/exec cancel", "Nothing is running", c)).toContain("Ctrl+C");
    expect(existsSync(path.join(t.root, "mark.txt"))).toBe(false);
    h.input.end();
    await h.done;
  });
  it("validates arguments", async () => {
    const h = startChat({ backend: quiet(), workspace: ws(proj()) });
    expect(await send(h, "/exec cmd", "Which command")).toContain("/exec cmd <program args>");
    expect(await send(h, "/exec run", "What should the command do", mark(h))).toContain("/exec run <request>");
    expect(await send(h, "/exec bogus", "Unknown /exec option", mark(h))).toContain("/exec help");
    expect(await send(h, "/exec approve now", "No command is waiting", mark(h))).toContain("No command is waiting");
    expect(await send(h, "/exec history", "No commands have been run", mark(h))).toContain("No commands");
    expect(await send(h, "/exec cmd nonexistent-program-xyz", "was not found on PATH", mark(h))).toContain("does not install");
    expect(await send(h, "/exec cmd FOO=1 npm test", "Setting environment variables", mark(h))).toContain("envAllowlist");
    h.input.end();
    await h.done;
  });
  it("/exec run asks the AI, shows its command for review, and runs only after approval", async () => {
    const t = proj({ "t.js": "console.log('suite ok')" });
    const backend = scriptedBackend((c) => (c.kind === "command" ? json({ program: "node", args: ["t.js"], purpose: "Run the project tests", expectedEffect: "Runs the test script" }) : "plain reply"));
    const h = startChat({ backend, workspace: ws(t) });
    const pv = await send(h, "/exec run run the project tests", "Nothing has been run yet");
    expect(pv).toContain("node t.js");
    expect(pv).toContain("stated by the AI, not verified");
    expect(pv).not.toContain("suite ok");
    expect(backend.ofKind("command")).toHaveLength(1);
    expect(backend.ofKind("command")[0]!.messages.map((m) => m.content).join("\n")).toContain("test: node t.js");
    const at = mark(h);
    expect(await send(h, "/exec approve", "suite ok", at)).toContain("suite ok");
    h.input.end();
    await h.done;
  });
  it("/exec run without a provider says so and runs nothing", async () => {
    const h = startChat({ unconfigured: true, workspace: ws(proj()) });
    expect(await send(h, "/exec run run the tests", "No AI provider is connected")).toContain("/exec cmd");
    h.input.end();
    await h.done;
  });
  it("read-only approval mode and execution.permission=deny stop commands", async () => {
    const t = proj();
    const h = startChat({ backend: quiet(), workspace: ws(t), config: { approvalMode: "read-only" } });
    expect(await send(h, "/exec cmd node hello.js", "read-only")).toContain("does not allow running commands");
    h.input.end();
    await h.done;
    const cfg = defaultConfig();
    cfg.execution.permission = "deny";
    const h2 = startChat({ backend: quiet(), workspace: ws(t), config: { execution: cfg.execution } });
    expect(await send(h2, "/exec cmd node hello.js", "turned off")).toContain("execution.permission");
    h2.input.end();
    await h2.done;
  });
  it("secrets and terminal escape sequences in output never reach the screen", async () => {
    const t = proj({ "leak.js": "console.log('API_KEY=supersecret99 and sk-abcdefghijklmnopqrstuvwxyz1234'); console.log('\\u001b[2J\\u001b]0;pwned\\u0007visible');" });
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    await send(h, "/exec cmd node leak.js", "Nothing has been run yet");
    const out = await send(h, "/exec approve", "visible");
    expect(out).not.toContain("supersecret99");
    expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz1234");
    expect(out).toContain("[REDACTED]");
    expect(h.raw().includes("\u001b[2J")).toBe(false);
    expect(h.raw().includes("pwned")).toBe(false);
    h.input.end();
    await h.done;
  });
  it("/exec clear clears stored output but keeps the record of what ran", async () => {
    const h = startChat({ backend: quiet(), workspace: ws(proj()) });
    await send(h, "/exec cmd node hello.js", "Nothing has been run yet");
    await send(h, "/exec approve", "Exit code: 0");
    const a = mark(h);
    expect(await send(h, "/exec clear", "Cleared the stored output of 1 command", a)).toContain("kept");
    const b = mark(h);
    expect(await send(h, "/exec history 1", "output cleared", b)).toContain("node hello.js");
    h.input.end();
    await h.done;
  });
  it("existing commands still work next to /exec (help lists it)", async () => {
    const h = startChat({ backend: quiet(), workspace: ws(proj()) });
    const help = await send(h, "/help", "/exec");
    for (const c of ["/help", "/task", "/read", "/project", "/exec"]) expect(help).toContain(c);
    h.input.end();
    await h.done;
  });
});

describe("the agent flow in the chat: /task new -> /task approve -> preview -> /task approve-step", () => {
  const plan: Plan = { title: "Run the tests", steps: [step("s1", { title: "Run the test suite", capabilities: ["run-command"], risk: "medium" }), step("s2", { title: "Verify the result", dependsOn: ["s1"] })] };
  const backend = () => scriptedBackend((c) => (c.kind === "analysis" ? json(analysis({ category: "add-tests" })) : c.kind === "plan" ? json(plan) : c.kind === "command" ? json({ program: "node", args: ["t.js"], purpose: "Run tests", expectedEffect: "Runs tests" }) : "ok"));

  it("shows the command preview, runs nothing, then streams output after approve-step and summarises", async () => {
    const t = proj({ "t.js": "console.log('3 passed'); require('node:fs').writeFileSync('ran.txt','x')" });
    const h = startChat({ backend: backend(), workspace: ws(t) });
    const planned = await send(h, "/task new run the tests", "Nothing has run");
    expect(planned).toContain("run-command");
    expect(planned).not.toContain("cannot do yet");
    const at = mark(h);
    const pv = await send(h, "/task approve", "Nothing has been run yet", at);
    expect(pv).toContain("COMMAND PREVIEW");
    expect(pv).toContain("node t.js");
    expect(pv).toContain("[Approve] /task approve-step");
    expect(existsSync(path.join(t.root, "ran.txt"))).toBe(false);
    const at2 = mark(h);
    const run = await send(h, "/task approve-step", "Task completed", at2);
    expect(run).toContain("3 passed");
    expect(run).toContain("Exit code: 0");
    expect(run).toContain("Result: Completed with exit code 0");
    expect(run).toContain("1 step(s) ran commands");
    expect(existsSync(path.join(t.root, "ran.txt"))).toBe(true);
    const at3 = mark(h);
    expect(await send(h, "/exec history", "EXECUTION HISTORY", at3)).toContain("node t.js");
    h.input.end();
    await h.done;
  });
  it("/task skip-step rejects the command and nothing runs", async () => {
    const t = proj({ "t.js": "require('node:fs').writeFileSync('ran.txt','x')" });
    const h = startChat({ backend: backend(), workspace: ws(t) });
    await send(h, "/task new run the tests", "Nothing has run");
    await send(h, "/task approve", "Nothing has been run yet");
    await send(h, "/task skip-step", "skipped", mark(h));
    expect(existsSync(path.join(t.root, "ran.txt"))).toBe(false);
    h.input.end();
    await h.done;
  });
  it("read-only approval mode blocks the command step with the reason", async () => {
    const t = proj();
    const h = startChat({ backend: backend(), workspace: ws(t), config: { approvalMode: "read-only" } });
    await send(h, "/task new run the tests", "Nothing has run");
    const out = await send(h, "/task approve", "blocked", mark(h));
    expect(out).toContain("read-only");
    h.input.end();
    await h.done;
  });
});
