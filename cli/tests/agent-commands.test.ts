import { describe, expect, it } from "vitest";
import { parseTaskArgs } from "../src/chat/agent-commands";
import { chainPlan, fakeGateway, happyBackend, step } from "./helpers/agent-fixtures";
import { startChat, waitFor, type Harness } from "./helpers/harness";
import { providerError } from "../src/providers/errors";

describe("/task argument parsing", () => {
  const cmd = (a: string) => {
    const r = parseTaskArgs(a);
    return r.ok ? r.command : `ERR:${r.error}`;
  };
  it("parses every subcommand", () => {
    expect(cmd("")).toEqual({ name: "status" });
    expect(cmd("status")).toEqual({ name: "status" });
    expect(cmd("new add dark mode")).toEqual({ name: "new", request: "add dark mode" });
    expect(cmd("revise fewer steps")).toEqual({ name: "revise", feedback: "fewer steps" });
    expect(cmd("answer the parser")).toEqual({ name: "revise", feedback: "the parser" });
    expect(cmd("approve")).toEqual({ name: "approve", stepByStep: false });
    expect(cmd("approve step-by-step")).toEqual({ name: "approve", stepByStep: true });
    for (const n of ["skip-step", "reject", "pause", "resume", "cancel"]) expect(cmd(n)).toEqual({ name: n });
    expect(cmd("approve-step")).toEqual({ name: "approve-step", confirm: false });
    expect(cmd("approve-step confirm")).toEqual({ name: "approve-step", confirm: true });
    expect(cmd("approve-step now")).toContain("Unknown option");
    expect(cmd("retry")).toEqual({ name: "retry", confirmed: false });
    expect(cmd("retry confirm")).toEqual({ name: "retry", confirmed: true });
    expect(cmd("  STATUS ")).toEqual({ name: "status" });
  });
  it("gives helpful errors for bad input", () => {
    expect(cmd("new")).toContain("Describe what you want done");
    expect(cmd("revise")).toContain("/task revise <text>");
    expect(cmd("approve everything")).toContain('Unknown option "everything"');
    expect(cmd("pause now")).toContain("does not take arguments");
    expect(cmd("retry maybe")).toContain("confirm");
    expect(cmd("explode")).toContain("Unknown");
    expect(cmd("explode")).toContain("Available: new");
  });
});

async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 4000);
  return h.text().slice(from);
}

describe("agent slash commands in the chat", () => {
  it("/plan and /tasks with nothing to show are helpful, and existing commands still work", async () => {
    const h = startChat({ backend: happyBackend() });
    h.input.write("/plan\n/tasks\n/task\n/help\n/provider\n");
    h.input.end();
    await h.done;
    const t = h.text();
    expect(t).toContain("There is no task yet");
    expect(t).toContain("/task new");
    expect(t).toContain("/plan");
    expect(t).toContain("/tasks");
    expect(t).toContain("/context");
    expect(t).toContain("/compact");
  });
  it("plans first, shows risks, and does not execute until approved", async () => {
    const b = happyBackend();
    const h = startChat({ backend: b });
    await send(h, "/task new explain the module", "approve");
    const t = h.text();
    expect(t).toContain("AGENT TASK");
    expect(t).toContain("3 steps");
    expect(t).toContain("/task approve");
    expect(b.ofKind("step")).toHaveLength(0);
    // /plan shows it again
    const before = h.text().length;
    await send(h, "/plan", "Do s1", before);
    // approve runs it and shows progress
    const at = h.text().length;
    const out = await send(h, "/task approve", "completed", at);
    expect(out).toContain("[✓]");
    expect(b.ofKind("step")).toHaveLength(3);
    h.input.end();
    await h.done;
  });
  it("records a finished task in the session history", async () => {
    const h = startChat({ backend: happyBackend() });
    await send(h, "/task new explain", "approve");
    await send(h, "/task approve", "completed");
    h.input.end();
    await h.done;
    const msgs = h.session.messages;
    expect(msgs.some((m: { role: string; content: string }) => m.role === "user" && m.content.includes("[Agent task T1]"))).toBe(true);
  });
  it("refuses with a clear message when no provider is connected", async () => {
    const h = startChat({ unconfigured: true });
    h.input.write("/task new add dark mode\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("No AI provider is connected");
    expect(h.text()).toContain("Nothing was simulated");
  });
  it("/task approve with no plan, and unknown subcommands, run nothing", async () => {
    const b = happyBackend();
    const h = startChat({ backend: b });
    h.input.write("/task approve\n/task bogus\n/task new\n");
    h.input.end();
    await h.done;
    const t = h.text();
    expect(t).toContain("no active task");
    expect(t).toContain("Unknown");
    expect(t).toContain("Describe what you want done");
    expect(b.calls).toHaveLength(0);
  });
  it("reject, cancel and retry-confirm flows", async () => {
    const h = startChat({ backend: happyBackend() });
    await send(h, "/task new a", "approve");
    await send(h, "/task reject", "rejected");
    await send(h, "/task new b", "approve");
    await send(h, "/task cancel", "cancelled");
    await send(h, "/tasks", "T2");
    expect(h.text()).toContain("T1");
    h.input.end();
    await h.done;
  });
  it("a failed step explains itself and offers retry; retry needs confirm", async () => {
    let fail = true;
    const b = happyBackend(chainPlan(), {}, (id) => (id === "s2" && fail ? { error: providerError("mock", "service-unavailable") } : `ok ${id}`));
    const h = startChat({ backend: b, config: { network: { ...startChatNet(), retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } } } as never });
    await send(h, "/task new a", "approve");
    await send(h, "/task approve", "failed");
    expect(h.text()).toContain("/task retry");
    const at = h.text().length;
    await send(h, "/task retry", "confirm", at);
    expect(b.ofKind("step").filter((c) => c.stepId === "s2")).toHaveLength(1);
    fail = false;
    await send(h, "/task retry confirm", "completed", at);
    h.input.end();
    await h.done;
  });
  it("without tools, a plan that changes files warns up front and the step ends blocked", async () => {
    const plan = { title: "Change", steps: [step("a"), step("m", { dependsOn: ["a"], capabilities: ["modify-files"], risk: "medium", targets: ["src/a.ts"] }), step("v", { dependsOn: ["m"], title: "Verify the change" })] };
    const h = startChat({ backend: happyBackend(plan as never, { category: "create-feature", needsFileChanges: true }), config: { approvalMode: "auto-edit" } });
    await send(h, "/task new add a thing", "approve");
    expect(h.text()).toContain("Steps m need modify-files, which this version of zg cannot do yet");
    const at = h.text().length;
    const out = await send(h, "/task approve", "blocked", at);
    expect(out).toContain("[!]");
    h.input.end();
    await h.done;
  });
  it("/clear forgets tasks", async () => {
    const h = startChat({ backend: happyBackend() });
    await send(h, "/task new a", "approve");
    const at = h.text().length;
    await send(h, "/clear", "Screen cleared", at);
    h.input.write("/tasks\n");
    await waitFor(() => h.text().includes("There are no tasks in this session"), "empty list", 3000);
    h.input.end();
    await h.done;
  });
  it("gateway option reaches the agent (approval mode ask asks before changing files)", async () => {
    const gw = fakeGateway(["modify-files"]);
    const plan = { title: "Change", steps: [step("m", { capabilities: ["modify-files"], risk: "medium", targets: ["src/a.ts"] }), step("v", { dependsOn: ["m"], title: "Verify the change" })] };
    const h = startChat({ gateway: gw, backend: happyBackend(plan as never, { category: "create-feature", needsFileChanges: true }) });
    await send(h, "/task new a", "approve");
    await send(h, "/task approve", "approve-step");
    expect(gw.requests).toHaveLength(0);
    await send(h, "/task approve-step", "completed");
    expect(gw.requests).toHaveLength(1);
    h.input.end();
    await h.done;
  });
});

function startChatNet() {
  return { timeoutMs: 1000, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } } as never as import("../src/config/schema").Config["network"];
}
