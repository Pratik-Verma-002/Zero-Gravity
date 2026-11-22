import { describe, expect, it } from "vitest";
import { AgentController } from "../src/agent/agent-controller";
import { AgentEventBus, type AgentEvent } from "../src/agent/agent-events";
import { TaskState, TASK_TRANSITIONS, STEP_TRANSITIONS } from "../src/agent/agent-state";
import { PermissionGate } from "../src/agent/execution/permission-gate";
import { MAX_STEP_ATTEMPTS } from "../src/agent/execution/execution-engine";
import { buildProgress } from "../src/agent/reporting/progress-reporter";
import { buildTaskSummary, summaryToText } from "../src/agent/reporting/task-summary";
import { defaultConfig, type Config } from "../src/config/schema";
import type { Plan } from "../src/agent/agent-types";
import { analysis, chainPlan, fakeGateway, happyBackend, json, scriptedBackend, step, type ScriptedBackend } from "./helpers/agent-fixtures";
import { providerError } from "../src/providers/errors";

type Mode = Config["approvalMode"];

function make(backend: ScriptedBackend | null, opts: { mode?: Mode; gateway?: ReturnType<typeof fakeGateway> } = {}) {
  const cfg = defaultConfig();
  cfg.approvalMode = opts.mode ?? "ask";
  cfg.network.retry.maxAttempts = 1;
  const bus = new AgentEventBus();
  const events: AgentEvent[] = [];
  bus.subscribe((e) => events.push(e));
  let n = 0;
  const ctl = new AgentController({ backend: () => backend, config: () => cfg, bus, ...(opts.gateway ? { gateway: opts.gateway } : {}), now: () => new Date(2026, 10, 21, 12, 0, n++) });
  return { ctl, events, types: () => events.map((e) => e.type), cfg };
}
const statuses = (v: { steps: readonly { id: string; status: string }[] }) => v.steps.map((s) => `${s.id}:${s.status}`);

describe("state transitions", () => {
  it("only allows the declared task and step transitions", () => {
    const t = new TaskState("T1", "x", () => new Date());
    expect(() => t.setStatus("completed")).toThrow();
    t.setStatus("planning");
    t.setStatus("awaiting-approval");
    expect(() => t.setStatus("paused")).toThrow();
    expect(TASK_TRANSITIONS.completed).toEqual([]);
    expect(STEP_TRANSITIONS.completed).toEqual([]);
  });
  it("blocks dependants transitively and unblocks them again", () => {
    const t = new TaskState("T1", "x", () => new Date());
    t.setPlan(chainPlan(4), []);
    t.setStepStatus("s1", "running");
    t.setStepStatus("s1", "failed");
    t.blockDependents("s1", "s1 failed");
    expect(statuses(t.snapshot())).toEqual(["s1:failed", "s2:blocked", "s3:blocked", "s4:blocked"]);
    t.unblockDependents("s1");
    t.setStepStatus("s1", "ready");
    t.refreshReadiness();
    expect(t.stepStatus("s2")).toBe("pending");
  });
});

describe("agent events", () => {
  it("numbers events in order and survives throwing listeners", () => {
    const bus = new AgentEventBus(() => new Date(0));
    const seen: number[] = [];
    bus.subscribe(() => { throw new Error("boom"); });
    bus.subscribe((e) => seen.push(e.seq));
    bus.emit("T1", { type: "task_paused" });
    bus.emit("T1", { type: "task_resumed" });
    expect(seen).toEqual([1, 2]);
  });
});

describe("running an approved plan", () => {
  it("does nothing until the plan is approved, then runs steps in dependency order with real provider calls", async () => {
    const b = happyBackend();
    const { ctl, types } = make(b);
    const v = await ctl.startTask("explain the module");
    expect(v.status).toBe("awaiting-approval");
    expect(b.ofKind("step")).toHaveLength(0);
    expect(types()).toEqual(["task_created", "task_analyzed", "plan_generated", "plan_validated"]);
    const done = await ctl.approve();
    expect(done.status).toBe("completed");
    expect(b.ofKind("step").map((c) => c.stepId)).toEqual(["s1", "s2", "s3"]);
    expect(statuses(done)).toEqual(["s1:completed", "s2:completed", "s3:completed"]);
  });
  it("orders events: started -> completed per step, then task_completed", async () => {
    const { ctl, types } = make(happyBackend());
    await ctl.startTask("explain");
    await ctl.approve();
    const t = types().slice(4).filter((x) => x !== "step_progress");
    expect(t).toEqual(["plan_approved", "step_started", "step_completed", "step_started", "step_completed", "step_started", "step_completed", "task_finished", "task_completed"]);
  });
  it("later steps see earlier results as untrusted data", async () => {
    const b = happyBackend(chainPlan(), {}, (id) => `RESULT-${id}`);
    const { ctl } = make(b);
    await ctl.startTask("explain");
    await ctl.approve();
    const second = b.ofKind("step")[1]!.messages.map((m) => m.content).join("\n");
    expect(second).toContain("RESULT-s1");
    expect(second.toLowerCase()).toContain("untrusted");
  });
  it("executes a step exactly once (no duplicate execution)", async () => {
    const b = happyBackend();
    const { ctl } = make(b);
    await ctl.startTask("x");
    await ctl.approve();
    await expect(ctl.approve()).rejects.toMatchObject({ code: "no-task" });
    await expect(ctl.resume()).rejects.toMatchObject({ code: "no-task" });
    expect(b.ofKind("step")).toHaveLength(3);
  });
  it("redacts secrets from the request and from step results", async () => {
    const key = "sk-abcdefghijklmnopqrstuvwx";
    const b = happyBackend(chainPlan(1), {}, () => `leaked ${key}`);
    const { ctl } = make(b);
    const v = await ctl.startTask(`use ${key} please`);
    expect(JSON.stringify(v)).not.toContain(key);
    expect(b.calls.map((c) => JSON.stringify(c.messages)).join("")).not.toContain(key);
    const done = await ctl.approve();
    expect(JSON.stringify(done)).not.toContain(key);
  });
  it("refuses to start without a provider and without a plan to approve", async () => {
    const { ctl } = make(null);
    await expect(ctl.startTask("x")).rejects.toMatchObject({ code: "no-provider" });
    expect(ctl.list()).toEqual([]);
    await expect(ctl.approve()).rejects.toMatchObject({ code: "no-task" });
  });
  it("allows one active task at a time and rejects empty requests", async () => {
    const { ctl } = make(happyBackend());
    await expect(ctl.startTask("   ")).rejects.toMatchObject({ code: "empty-request" });
    await ctl.startTask("first");
    await expect(ctl.startTask("second")).rejects.toMatchObject({ code: "task-active" });
  });
  it("can be switched off by configuration", async () => {
    const { ctl, cfg } = make(happyBackend());
    cfg.agent.enabled = false;
    await expect(ctl.startTask("x")).rejects.toMatchObject({ code: "disabled" });
  });
});

describe("approval workflow", () => {
  it("rejecting a plan stops it from ever running", async () => {
    const b = happyBackend();
    const { ctl, types } = make(b);
    await ctl.startTask("x");
    expect(ctl.reject().status).toBe("rejected");
    await expect(ctl.approve()).rejects.toMatchObject({ code: "no-task" });
    expect(b.ofKind("step")).toHaveLength(0);
    expect(types()).toContain("plan_rejected");
  });
  it("a revision asks the provider again and needs fresh approval", async () => {
    const b = scriptedBackend((c) => (c.kind === "analysis" ? json(analysis()) : c.kind === "plan" ? json(c.n === 1 ? chainPlan(3) : chainPlan(2)) : "out"));
    const { ctl } = make(b);
    await ctl.startTask("x");
    const v = await ctl.revise("only two steps");
    expect(v.status).toBe("awaiting-approval");
    expect(v.steps).toHaveLength(2);
    expect(b.ofKind("step")).toHaveLength(0);
  });
  it("answering clarification questions continues to planning", async () => {
    let asked = true;
    const b = scriptedBackend((c) => {
      if (c.kind === "analysis") { const r = json(analysis({ clarifyingQuestions: asked ? ["Which file?"] : [] })); asked = false; return r; }
      return c.kind === "plan" ? json(chainPlan(1)) : "ok";
    });
    const { ctl } = make(b);
    expect((await ctl.startTask("fix it")).status).toBe("needs-clarification");
    await expect(ctl.approve()).rejects.toMatchObject({ code: "invalid-state" });
    expect((await ctl.revise("the parser")).status).toBe("awaiting-approval");
  });
  it("approve is refused for a paused or failed task (only a waiting plan can be approved)", async () => {
    const { ctl } = make(happyBackend());
    await ctl.startTask("x");
    await ctl.approve({ stepByStep: true });
    await expect(ctl.approve()).rejects.toMatchObject({ code: "invalid-state" });
    const b2 = make(happyBackend(chainPlan(), {}, () => ({ error: providerError("mock", "service-unavailable") })));
    await b2.ctl.startTask("x");
    await b2.ctl.approve();
    await expect(b2.ctl.approve()).rejects.toMatchObject({ code: "invalid-state" });
  });
  it("step-by-step mode runs one step, then pauses until you resume", async () => {
    const b = happyBackend();
    const { ctl, types } = make(b);
    await ctl.startTask("x");
    let v = await ctl.approve({ stepByStep: true });
    expect(v.status).toBe("paused");
    expect(b.ofKind("step").map((c) => c.stepId)).toEqual(["s1"]);
    v = await ctl.resume();
    expect(v.status).toBe("paused");
    expect(b.ofKind("step").map((c) => c.stepId)).toEqual(["s1", "s2"]);
    v = await ctl.resume();
    expect(v.status).toBe("completed");
    expect(types().filter((t) => t === "task_paused")).toHaveLength(2);
  });
});

describe("permission gate and the tool boundary", () => {
  const modify = step("m", { capabilities: ["modify-files"], risk: "medium", targets: ["src/a.ts"] });
  const run = step("r", { capabilities: ["run-command"], risk: "high" });
  it("applies the approval mode to steps that change things", () => {
    const g = (mode: Mode) => new PermissionGate(() => mode);
    expect(g("ask").check(modify, false).status).toBe("needs-approval");
    expect(g("ask").check(modify, true).status).toBe("allowed");
    expect(g("auto-edit").check(modify, false).status).toBe("allowed");
    expect(g("read-only").check(modify, true).status).toBe("denied");
    expect(g("read-only").check(run, true).status).toBe("denied");
    expect(g("auto-edit").check(run, false).status).toBe("needs-approval");
    expect(g("auto-edit").check(run, true).status).toBe("allowed");
  });
  it("always denies protected targets, in every mode, even when approved", () => {
    const bad = step("x", { capabilities: ["modify-files"], targets: [".env"] });
    for (const m of ["ask", "auto-edit", "read-only"] as const) expect(new PermissionGate(() => m).check(bad, true).status).toBe("denied");
  });
  const toolPlan: Plan = { title: "Change it", steps: [step("a"), step("m", { dependsOn: ["a"], capabilities: ["modify-files"], risk: "medium", targets: ["src/a.ts"] }), step("v", { dependsOn: ["m"], title: "Verify the change" })] };
  it("with no tools connected (Phase 5) a tool step is blocked, not faked, and nothing downstream runs", async () => {
    const b = happyBackend(toolPlan, { category: "create-feature", needsFileChanges: true });
    const { ctl, types } = make(b, { mode: "auto-edit" });
    await ctl.startTask("add a thing");
    const v = await ctl.approve();
    expect(statuses(v)).toEqual(["a:completed", "m:blocked", "v:blocked"]);
    expect(v.status).toBe("incomplete");
    expect(b.ofKind("step").map((c) => c.stepId)).toEqual(["a"]);
    expect(types()).toContain("step_blocked");
    expect(v.steps[1]?.blockedReason).toContain("not available");
  });
  it("does not ask you to approve a step that cannot run anyway", async () => {
    const { ctl } = make(happyBackend(toolPlan, { category: "create-feature", needsFileChanges: true }), { mode: "ask" });
    await ctl.startTask("add a thing");
    const v = await ctl.approve();
    expect(v.status).toBe("incomplete");
    expect(v.steps[1]?.status).toBe("blocked");
  });
  it("sends structured requests through the gateway only after approval, and never runs shell text", async () => {
    const gw = fakeGateway(["modify-files", "read-files"]);
    const b = happyBackend(toolPlan, { category: "create-feature", needsFileChanges: true });
    const { ctl } = make(b, { mode: "ask", gateway: gw });
    await ctl.startTask("add a thing");
    let v = await ctl.approve();
    expect(v.status).toBe("awaiting-step-approval");
    expect(gw.requests).toHaveLength(0);
    v = await ctl.approveStep();
    expect(gw.requests).toHaveLength(1);
    expect(gw.requests[0]).toMatchObject({ stepId: "m", capabilities: ["modify-files"], targets: ["src/a.ts"] });
    expect(v.status).toBe("completed");
  });
  it("auto-edit mode needs no per-step approval for file changes, but still goes through the gateway", async () => {
    const gw = fakeGateway(["modify-files"]);
    const { ctl } = make(happyBackend(toolPlan, { category: "create-feature", needsFileChanges: true }), { mode: "auto-edit", gateway: gw });
    await ctl.startTask("add a thing");
    const v = await ctl.approve();
    expect(v.status).toBe("completed");
    expect(gw.requests).toHaveLength(1);
  });
  it("declining a waiting step skips it, blocks dependants and pauses", async () => {
    const gw = fakeGateway(["modify-files"]);
    const { ctl } = make(happyBackend(toolPlan, { category: "create-feature", needsFileChanges: true }), { mode: "ask", gateway: gw });
    await ctl.startTask("add a thing");
    await ctl.approve();
    const v = ctl.skipStep();
    expect(statuses(v)).toEqual(["a:completed", "m:skipped", "v:blocked"]);
    expect(v.status).toBe("paused");
    expect(gw.requests).toHaveLength(0);
  });
  it("read-only mode blocks modifying steps even with a gateway", async () => {
    const gw = fakeGateway(["modify-files"]);
    const { ctl } = make(happyBackend(toolPlan, { category: "create-feature", needsFileChanges: true }), { mode: "read-only", gateway: gw });
    await ctl.startTask("add a thing");
    const v = await ctl.approve();
    expect(gw.requests).toHaveLength(0);
    expect(v.steps.find((s) => s.id === "m")?.status).toBe("blocked");
    expect(v.steps.find((s) => s.id === "m")?.blockedReason).toContain("not permitted");
  });
  it("a failing tool is reported as a failed step with a safe message", async () => {
    const gw = fakeGateway(["modify-files"], () => ({ ok: false, summary: "", error: "disk full sk-abcdefghijklmnopqrstuvwx" }));
    const { ctl } = make(happyBackend(toolPlan, { category: "create-feature", needsFileChanges: true }), { mode: "auto-edit", gateway: gw });
    await ctl.startTask("add a thing");
    const v = await ctl.approve();
    expect(statuses(v)).toEqual(["a:completed", "m:failed", "v:blocked"]);
    expect(JSON.stringify(v)).not.toContain("sk-abc");
    expect(gw.requests).toHaveLength(1);
  });
});

describe("failures, retry, cancel, pause", () => {
  const failing = (failOn: string, times = 99) => {
    let n = 0;
    return happyBackend(chainPlan(), {}, (id) => (id === failOn && ++n <= times ? { error: providerError("mock", "service-unavailable") } : `ok ${id}`));
  };
  it("marks the step failed, blocks dependants, keeps earlier work, and does not restart on its own", async () => {
    const b = failing("s2");
    const { ctl, types } = make(b);
    await ctl.startTask("x");
    const v = await ctl.approve();
    expect(v.status).toBe("failed");
    expect(statuses(v)).toEqual(["s1:completed", "s2:failed", "s3:blocked"]);
    expect(v.steps[0]?.result?.summary).toContain("ok s1");
    const s2calls = b.ofKind("step").filter((c) => c.stepId === "s2").length;
    expect(s2calls).toBe(1);
    expect(types()).toContain("step_failed");
    expect(types()).toContain("step_blocked");
    expect(v.steps[1]?.error?.message).toBeTruthy();
  });
  it("retry requires confirmation, re-runs only the failed branch, and completes", async () => {
    const b = failing("s2", 1);
    const { ctl } = make(b);
    await ctl.startTask("x");
    await ctl.approve();
    expect(ctl.retryPreview()?.stepIds).toEqual(["s2"]);
    await expect(ctl.retry(false)).rejects.toMatchObject({ code: "invalid-state" });
    expect(b.ofKind("step").filter((c) => c.stepId === "s1")).toHaveLength(1);
    const v = await ctl.retry(true);
    expect(v.status).toBe("completed");
    expect(b.ofKind("step").filter((c) => c.stepId === "s1")).toHaveLength(1);
  });
  it(`stops retrying after ${MAX_STEP_ATTEMPTS} attempts`, async () => {
    const { ctl } = make(failing("s1"));
    await ctl.startTask("x");
    await ctl.approve();
    for (let i = 1; i < MAX_STEP_ATTEMPTS; i++) await ctl.retry(true);
    await expect(ctl.retry(true)).rejects.toMatchObject({ code: "invalid-state" });
  });
  it("only a failed task can be retried", async () => {
    const { ctl } = make(happyBackend());
    await ctl.startTask("x");
    await expect(ctl.retry(true)).rejects.toMatchObject({ code: "invalid-state" });
  });
  it("cancelling an idle plan cancels it, and cancelled tasks cannot run", async () => {
    const b = happyBackend();
    const { ctl, types } = make(b);
    await ctl.startTask("x");
    expect(ctl.cancel().status).toBe("cancelled");
    await expect(ctl.approve()).rejects.toMatchObject({ code: "no-task" });
    expect(types()).toContain("task_cancelled");
    expect(b.ofKind("step")).toHaveLength(0);
  });
  it("aborting a running step pauses the task; resume continues without redoing finished work", async () => {
    const b = happyBackend(chainPlan(), {}, (id) => (id === "s2" && b.ofKind("step").filter((c) => c.stepId === "s2").length === 1 ? { hang: true } : `ok ${id}`));
    const { ctl, types } = make(b);
    await ctl.startTask("x");
    const ac = new AbortController();
    const run = ctl.approve({}, ac.signal);
    await new Promise((r) => setTimeout(r, 60));
    ac.abort();
    const paused = await run;
    expect(paused.status).toBe("paused");
    expect(statuses(paused)).toEqual(["s1:completed", "s2:ready", "s3:pending"]);
    expect(types()).toContain("task_paused");
    const v = await ctl.resume();
    expect(v.status).toBe("completed");
    expect(b.ofKind("step").filter((c) => c.stepId === "s1")).toHaveLength(1);
    expect(types()).toContain("task_resumed");
  });
  it("cancel during a running step stops it", async () => {
    const b = happyBackend(chainPlan(), {}, () => ({ hang: true }));
    const { ctl } = make(b);
    await ctl.startTask("x");
    const run = ctl.approve();
    await new Promise((r) => setTimeout(r, 60));
    ctl.cancel();
    const v = await run;
    expect(v.status).toBe("cancelled");
    expect(v.steps.every((s) => s.status !== "running" && s.status !== "completed")).toBe(true);
  });
  it("/clear style reset forgets tasks", async () => {
    const { ctl } = make(happyBackend());
    await ctl.startTask("x");
    ctl.reset();
    expect(ctl.list()).toEqual([]);
  });
});

describe("a task that fails before it has a plan", () => {
  it("is described honestly, cannot be 'retried', and can be revised from the analysis stage", async () => {
    let fail = true;
    const b = scriptedBackend((c) => (c.kind === "analysis" ? (fail ? { error: providerError("mock", "service-unavailable") } : json(analysis())) : c.kind === "plan" ? json(chainPlan(1)) : "ok"));
    const { ctl } = make(b);
    const v = await ctl.startTask("x");
    expect(v.status).toBe("failed");
    const text = summaryToText(buildTaskSummary(v));
    expect(text).toContain("could not be planned");
    expect(text).not.toContain("retry to run the failed step");
    expect(buildProgress(v).statusLabel).toContain("could not be planned");
    await expect(ctl.retry(true)).rejects.toMatchObject({ code: "invalid-state" });
    fail = false;
    const again = await ctl.revise("please try again");
    expect(again.status).toBe("awaiting-approval");
  });
});

describe("progress and summary", () => {
  it("computes counts, percent, current step and failures", async () => {
    const b = happyBackend(chainPlan(4), {}, (id) => (id === "s3" ? { error: providerError("mock", "service-unavailable") } : "ok"));
    const { ctl } = make(b);
    const planned = await ctl.startTask("x");
    let p = buildProgress(planned);
    expect([p.completed, p.total, p.percent]).toEqual([0, 4, 0]);
    const v = await ctl.approve();
    p = buildProgress(v);
    expect([p.completed, p.total, p.percent, p.remaining]).toEqual([2, 4, 50, 0]);
    expect(p.failed.map((f) => f.id)).toEqual(["s3"]);
    expect(p.blocked.map((f) => f.id)).toEqual(["s4"]);
  });
  it("produces a deterministic honest summary", async () => {
    const { ctl } = make(happyBackend());
    await ctl.startTask("x");
    const v = await ctl.approve();
    const a = summaryToText(buildTaskSummary(v));
    expect(a).toBe(summaryToText(buildTaskSummary(v)));
    expect(a).toContain("No files were changed and no commands were run");
    expect(a).toContain("3");
  });
});
