import { afterAll, describe, expect, it } from "vitest";
import { AgentController } from "../src/agent/agent-controller";
import type { Plan } from "../src/agent/agent-types";
import { CompositeToolGateway } from "../src/agent/execution/composite-gateway";
import { createGitProposer } from "../src/agent/execution/git-proposer";
import { GitToolGateway } from "../src/agent/execution/git-gateway";
import { validatePlan } from "../src/agent/planner/plan-validator";
import { policyFromSettings } from "../src/context/context-policy";
import { defaultConfig, type Config } from "../src/config/schema";
import { analysis, json, scriptedBackend, step, type Reply, type ScriptedCall } from "./helpers/agent-fixtures";
import { git, initRepo, mgrRig, write } from "./helpers/git-fixtures";
import { cleanupAll, tmpWorkspace } from "./helpers/fs-fixtures";

afterAll(cleanupAll);

const isGit = (c: ScriptedCall): boolean => c.messages[0]?.content.includes("choose ONE Git change") === true;

const stagePlan: Plan = { title: "Stage and commit", steps: [step("s1", { title: "Stage the new file", capabilities: ["git-change"], risk: "medium", targets: ["src/new.ts"] }), step("s2", { title: "Commit", capabilities: ["git-change"], risk: "medium", dependsOn: ["s1"] })] };
const readPlan: Plan = { title: "Review", steps: [step("s1", { title: "Look at the repository", capabilities: ["git-read"] }), step("s2", { title: "Summarise", dependsOn: ["s1"] })] };

async function rig(plan: Plan, action: (c: ScriptedCall) => Reply, o: { mode?: Config["approvalMode"] } = {}) {
  const t = tmpWorkspace({ "README.md": "# demo\n" });
  initRepo(t.root, { "README.md": "# demo\n" });
  write(t, "src/new.ts", "export const a = 1;\n");
  const cfg = defaultConfig();
  cfg.approvalMode = o.mode ?? "ask";
  cfg.network.retry.maxAttempts = 1;
  const backend = scriptedBackend((c) => (c.kind === "analysis" ? json(analysis({ category: "other", needsFileChanges: false })) : c.kind === "plan" ? json(plan) : isGit(c) ? action(c) : `Notes for ${c.stepId}.`));
  const m = await mgrRig(t, { mode: cfg.approvalMode, deps: {} });
  const gateway = new CompositeToolGateway({ git: new GitToolGateway({ git: m.mgr, proposer: createGitProposer({ backend: () => backend, network: () => cfg.network, policy: () => policyFromSettings(cfg.context), repairs: () => 0 }), settings: () => m.settings, repairs: 0 }) });
  const ctl = new AgentController({ backend: () => backend, config: () => cfg, gateway });
  return { ctl, t, backend, m, gateway, cfg };
}

describe("agent + git: approval workflow", () => {
  it("stages only after /task approve-step, and commits only what is staged", async () => {
    const r = await rig(stagePlan, (c) => (c.n === 1 ? json({ action: "stage", paths: ["src/new.ts"] }) : json({ action: "commit", message: "feat: add new module" })));
    await r.ctl.startTask("stage and commit the new file");
    let v = await r.ctl.approve();
    expect(v.status).toBe("awaiting-step-approval");
    expect(v.steps[0]!.review!.kind).toBe("git");
    expect(git(r.t.root, "diff", "--cached", "--name-only")).toBe(""); // nothing staged yet
    v = await r.ctl.approveStep();
    expect(git(r.t.root, "diff", "--cached", "--name-only").trim()).toBe("src/new.ts");
    expect(v.status).toBe("awaiting-step-approval");
    expect(v.steps[1]!.review!.preview).toContain("feat: add new module");
    expect(git(r.t.root, "log", "--oneline").trim().split("\n")).toHaveLength(1); // not committed yet
    v = await r.ctl.approveStep();
    expect(v.status).toBe("completed");
    expect(git(r.t.root, "log", "--oneline").trim().split("\n")).toHaveLength(2);
    expect(git(r.t.root, "log", "-1", "--format=%s").trim()).toBe("feat: add new module");
  });
  it("auto-edit mode does not skip the git preview", async () => {
    const r = await rig(stagePlan, () => json({ action: "stage", paths: ["src/new.ts"] }), { mode: "auto-edit" });
    await r.ctl.startTask("stage");
    const v = await r.ctl.approve();
    expect(v.status).toBe("awaiting-step-approval");
    expect(git(r.t.root, "diff", "--cached", "--name-only")).toBe("");
  });
  it("the gateway refuses to run a git change that is not approved, even when asked twice", async () => {
    const r = await rig(stagePlan, () => json({ action: "stage", paths: ["src/new.ts"] }));
    const base = { taskId: "t", stepId: "s1", capabilities: ["git-change"] as const, title: "Stage", description: "Stage", targets: ["src/new.ts"], request: "stage", priorResults: [], approved: false, confirmed: false };
    const ac = new AbortController();
    const a = await r.gateway.execute(base, ac.signal);
    const b = await r.gateway.execute(base, ac.signal);
    expect(a.review?.kind).toBe("git");
    expect(b.review?.kind).toBe("git");
    expect(git(r.t.root, "diff", "--cached", "--name-only")).toBe("");
    const done = await r.gateway.execute({ ...base, approved: true }, ac.signal);
    expect(done.ok).toBe(true);
    expect(git(r.t.root, "diff", "--cached", "--name-only").trim()).toBe("src/new.ts");
  });
  it("never stages secrets or wildcards the model asks for", async () => {
    const r = await rig(stagePlan, () => json({ action: "stage", paths: [".env", "."] }));
    write(r.t, ".env", "SECRET=1\n");
    const ac = new AbortController();
    const out = await r.gateway.execute({ taskId: "t", stepId: "s1", capabilities: ["git-change"], title: "Stage", description: "x", targets: [], request: "stage all", priorResults: [], approved: true, confirmed: false }, ac.signal);
    expect(out.ok).toBe(false);
    expect(git(r.t.root, "diff", "--cached", "--name-only")).toBe("");
  });
  it("read-only mode denies git changes but allows reading", async () => {
    const r = await rig(readPlan, () => json({ action: "stage", paths: ["src/new.ts"] }), { mode: "read-only" });
    const caps = r.gateway.available();
    expect(caps.has("git-read")).toBe(true);
    expect(caps.has("git-change")).toBe(false);
  });
  it("git-read steps are analysed from real repository data", async () => {
    const r = await rig(readPlan, () => "{}");
    await r.ctl.startTask("review the repo");
    const v = await r.ctl.approve();
    expect(v.status).toBe("completed");
    const prompt = r.backend.ofKind("step").map((c) => c.messages.map((m) => m.content).join("\n")).join("\n");
    expect(prompt).toContain("src/new.ts");
    expect(git(r.t.root, "diff", "--cached", "--name-only")).toBe("");
  });
});

describe("plan validation of git capabilities", () => {
  const cfg = defaultConfig();
  const avail = new Set(["git-read", "git-change", "read-files", "run-command"] as const);
  it("rejects mixing git-change with other tool capabilities or with git-read", () => {
    for (const caps of [["git-change", "run-command"], ["git-change", "git-read"], ["git-read", "read-files"]] as const) {
      const p: Plan = { title: "x", steps: [step("s1", { capabilities: [...caps] })] };
      const res = validatePlan(p, { maxSteps: cfg.agent.maxSteps, available: avail } as never);
      expect(JSON.stringify(res)).not.toContain('"ok":true');
    }
  });
});
