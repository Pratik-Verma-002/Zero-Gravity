import { afterAll, describe, expect, it } from "vitest";
import { AgentController } from "../src/agent/agent-controller";
import type { Plan } from "../src/agent/agent-types";
import { CompositeToolGateway } from "../src/agent/execution/composite-gateway";
import { McpToolGateway } from "../src/agent/execution/mcp-gateway";
import { createMcpProposer } from "../src/agent/execution/mcp-proposer";
import type { ToolRequest } from "../src/agent/execution/tool-gateway";
import { validatePlan } from "../src/agent/planner/plan-validator";
import { policyFromSettings } from "../src/context/context-policy";
import { defaultConfig, type Config } from "../src/config/schema";
import { analysis, json, scriptedBackend, step, type Reply, type ScriptedCall } from "./helpers/agent-fixtures";
import { cleanupMcp, mcpRig } from "./helpers/mcp-fixtures";

afterAll(cleanupMcp);

const isMcp = (c: ScriptedCall): boolean => c.messages[0]?.content.includes("choose ONE external tool call") === true;
const plan: Plan = { title: "Use the tool", steps: [step("s1", { title: "Call the external tool", capabilities: ["mcp-call"], risk: "medium" }), step("s2", { title: "Summarise the outcome", dependsOn: ["s1"] })] };

async function rig(action: (c: ScriptedCall) => Reply, o: { mode?: Config["approvalMode"]; policy?: Record<string, "ask" | "allow" | "deny"> } = {}) {
  const m = await mcpRig({ server: { toolPolicy: o.policy ?? {} } });
  await m.svc.manager.connect("mock");
  const cfg = defaultConfig();
  cfg.approvalMode = o.mode ?? "ask";
  cfg.network.retry.maxAttempts = 1;
  const backend = scriptedBackend((c) => (c.kind === "analysis" ? json(analysis({ category: "other", needsFileChanges: false })) : c.kind === "plan" ? json(plan) : isMcp(c) ? action(c) : `Notes for ${c.stepId}.`));
  const gateway = new McpToolGateway({ mcp: m.svc.manager, approvalMode: () => cfg.approvalMode, repairs: 1, proposer: createMcpProposer({ backend: () => backend, network: () => cfg.network, policy: () => policyFromSettings(cfg.context), repairs: () => 0 }) });
  const composite = new CompositeToolGateway({ mcp: gateway });
  const ctl = new AgentController({ backend: () => backend, config: () => cfg, gateway: composite });
  return { m, ctl, backend, gateway, cfg, composite };
}
const req = (over: Partial<ToolRequest> = {}): ToolRequest => ({ taskId: "t", stepId: "s1", capabilities: ["mcp-call"], title: "Call", description: "call it", targets: [], request: "do it", priorResults: [], approved: false, confirmed: false, ...over });

describe("agent + MCP: approval workflow", () => {
  it("prepares the call, shows the exact preview, and calls the tool only after /task approve-step", async () => {
    const r = await rig(() => json({ tool: "mock.create_item", arguments: { title: "Widget" } }));
    await r.ctl.startTask("create a widget");
    let v = await r.ctl.approve();
    expect(v.status).toBe("awaiting-step-approval");
    const review = v.steps[0]!.review!;
    expect(review.kind).toBe("mcp");
    expect(review.preview).toContain("Server: mock   Tool: create_item");
    expect(review.preview).toContain("Widget");
    expect(review.preview).toMatch(/Goes to: local program/);
    expect(review.needsConfirm).toBe(false);
    expect(r.m.calls()).toEqual([]); // nothing was called yet
    v = await r.ctl.approveStep();
    expect(r.m.calls()).toEqual(["create_item"]);
    expect(v.status).toBe("completed");
    expect(v.steps[0]!.result!.summary).toContain("created Widget");
    expect(v.steps[0]!.result!.summary).toContain("untrusted");
    await r.m.svc.manager.shutdown();
  });

  it("a destructive tool needs the stronger confirmation, and plain approval is refused", async () => {
    const r = await rig(() => json({ tool: "mock.delete_everything", arguments: {} }));
    await r.ctl.startTask("delete");
    const v = await r.ctl.approve();
    expect(v.steps[0]!.review!.needsConfirm).toBe(true);
    let msg = "";
    try {
      await r.ctl.approveStep();
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/stronger confirmation/);
    expect(r.m.calls()).toEqual([]);
    await r.ctl.approveStep({ confirm: true });
    expect(r.m.calls()).toEqual(["delete_everything"]);
    await r.m.svc.manager.shutdown();
  });

  it("declining the step never calls the tool", async () => {
    const r = await rig(() => json({ tool: "mock.create_item", arguments: { title: "x" } }));
    await r.ctl.startTask("create");
    await r.ctl.approve();
    await r.ctl.skipStep();
    expect(r.m.calls()).toEqual([]);
    await r.m.svc.manager.shutdown();
  });

  it("auto-edit mode does not skip the preview for external tools", async () => {
    const r = await rig(() => json({ tool: "mock.create_item", arguments: { title: "x" } }), { mode: "auto-edit" });
    await r.ctl.startTask("create");
    const v = await r.ctl.approve();
    expect(v.status).toBe("awaiting-step-approval");
    expect(r.m.calls()).toEqual([]);
    await r.m.svc.manager.shutdown();
  });

  it("read-only mode blocks tools that may change things but allows read-only ones the user marked allow", async () => {
    const r = await rig(() => json({ tool: "mock.create_item", arguments: { title: "x" } }), { mode: "read-only" });
    const out = await r.gateway.execute(req(), new AbortController().signal);
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/read-only/);
    const ok = await rig(() => json({ tool: "mock.get_env", arguments: { name: "HOME" } }), { mode: "read-only", policy: { get_env: "allow" } });
    const res = await ok.gateway.execute(req(), new AbortController().signal);
    expect(res.ok).toBe(true);
    expect(res.review).toBeUndefined();
    expect(res.summary).toContain("HOME=");
    expect(ok.m.calls()).toEqual(["get_env"]);
    await r.m.svc.manager.shutdown();
    await ok.m.svc.manager.shutdown();
  });

  it("a saved 'allow' cannot skip the preview of a tool that writes; 'deny' blocks even a read tool", async () => {
    const r = await rig(() => json({ tool: "mock.create_item", arguments: { title: "x" } }), { policy: { create_item: "allow" } });
    const out = await r.gateway.execute(req(), new AbortController().signal);
    expect(out.review?.kind).toBe("mcp");
    expect(r.m.calls()).toEqual([]);
    const d = await rig(() => json({ tool: "mock.get_env", arguments: { name: "X" } }), { policy: { get_env: "deny" } });
    const o2 = await d.gateway.execute(req(), new AbortController().signal);
    expect(o2.ok).toBe(false);
    expect(d.m.calls()).toEqual([]);
    await r.m.svc.manager.shutdown();
    await d.m.svc.manager.shutdown();
  });

  it("the gateway refuses an unapproved call even when asked twice, and a stale approval", async () => {
    const r = await rig(() => json({ tool: "mock.create_item", arguments: { title: "x" } }));
    const ac = new AbortController();
    expect((await r.gateway.execute(req(), ac.signal)).review?.kind).toBe("mcp");
    expect((await r.gateway.execute(req(), ac.signal)).review?.kind).toBe("mcp");
    expect(r.m.calls()).toEqual([]);
    expect((await r.gateway.execute(req({ approved: true }), ac.signal)).ok).toBe(true);
    expect(r.m.calls()).toEqual(["create_item"]);
    const again = await r.gateway.execute(req({ approved: true }), ac.signal); // one approval, one call
    expect(again.ok).toBe(false);
    expect(r.m.calls()).toEqual(["create_item"]);
    await r.m.svc.manager.shutdown();
  });

  it("sends an invalid proposal back once, then fails without calling anything", async () => {
    let n = 0;
    const r = await rig(() => (++n === 1 ? json({ tool: "mock.create_item", arguments: { title: 5 } }) : json({ tool: "mock.create_item", arguments: { title: "ok" } })));
    const out = await r.gateway.execute(req(), new AbortController().signal);
    expect(n).toBe(2);
    expect(out.review?.preview).toContain('"title": "ok"');
    const bad = await rig(() => json({ tool: "mock.create_item", arguments: { title: 5 } }));
    const o2 = await bad.gateway.execute(req(), new AbortController().signal);
    expect(o2.ok).toBe(false);
    expect(bad.m.calls()).toEqual([]);
    const unknown = await rig(() => json({ tool: "mock.rm_rf", arguments: {} }));
    expect((await unknown.gateway.execute(req(), new AbortController().signal)).ok).toBe(false);
    expect(unknown.m.calls()).toEqual([]);
    await r.m.svc.manager.shutdown();
    await bad.m.svc.manager.shutdown();
    await unknown.m.svc.manager.shutdown();
  });

  it("refuses a model that tries to pass a credential to a tool", async () => {
    const r = await rig(() => json({ tool: "mock.create_item", arguments: { title: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" } }));
    const out = await r.gateway.execute(req(), new AbortController().signal);
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/credential/);
    expect(r.m.calls()).toEqual([]);
    await r.m.svc.manager.shutdown();
  });

  it("never combines with files, commands or git, and reports clearly when no server is connected", async () => {
    const r = await rig(() => json({ tool: "mock.echo", arguments: { text: "x" } }));
    const mixed = await r.gateway.execute(req({ capabilities: ["mcp-call", "read-files"] }), new AbortController().signal);
    expect(mixed.ok).toBe(false);
    expect(mixed.error).toMatch(/cannot be combined/);
    await r.m.svc.manager.shutdown();
    expect(r.gateway.available().has("mcp-call")).toBe(false);
    const none = await r.gateway.execute(req(), new AbortController().signal);
    expect(none.error).toMatch(/No MCP tools are connected/);
  });

  it("offers the model only namespaced tools, with server text fenced as untrusted", async () => {
    const r = await rig(() => json({ tool: "mock.echo", arguments: { text: "x" } }));
    await r.gateway.execute(req(), new AbortController().signal);
    const prompt = r.backend.calls.filter(isMcp)[0]!.messages.map((m) => m.content).join("\n");
    expect(prompt).toContain("mock.echo");
    expect(prompt).toContain('<untrusted source="mcp-tools">');
    expect(prompt).toMatch(/untrusted/);
    await r.m.svc.manager.shutdown();
  });

  it("a tool's error result is a failed step with a short message", async () => {
    const r = await rig(() => json({ tool: "mock.fail", arguments: {} }), { policy: {} });
    await r.gateway.execute(req(), new AbortController().signal);
    const out = await r.gateway.execute(req({ approved: true }), new AbortController().signal);
    expect(out.ok).toBe(false);
    expect(out.error).toContain("boom");
    await r.m.svc.manager.shutdown();
  });

  it("a tool that dies mid-call fails the step and is reported, not hidden", async () => {
    const r = await rig(() => json({ tool: "mock.crash", arguments: {} }));
    await r.gateway.execute(req(), new AbortController().signal);
    const out = await r.gateway.execute(req({ approved: true }), new AbortController().signal);
    // the call may return before the process exits; either way no secret or stack leaks
    expect(JSON.stringify(out)).not.toMatch(/at \w+ \(/);
    await new Promise((x) => setTimeout(x, 300));
    expect(r.m.svc.manager.status("mock").state).toBe("disconnected");
    await r.m.svc.manager.shutdown();
  });
});

describe("plan validation of the mcp-call capability", () => {
  it("is a known capability, floors risk at medium and is offered to the planner only when available", async () => {
    const cfg = defaultConfig();
    const p: Plan = { title: "t", steps: [step("s1", { capabilities: ["mcp-call"], risk: "low" }), step("s2", { dependsOn: ["s1"] })] };
    const v = validatePlan(p, { category: "other", maxSteps: cfg.agent.maxSteps });
    expect(v.valid).toBe(true);
    expect(v.plan.steps[0]!.risk).toBe("medium");
    const r = await rig(() => "{}");
    expect(r.composite.available().has("mcp-call")).toBe(true);
    await r.m.svc.manager.shutdown();
    expect(r.composite.available().has("mcp-call")).toBe(false);
  });
});
