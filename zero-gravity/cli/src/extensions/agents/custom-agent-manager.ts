import { copyFile, lstat, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { TaskView } from "../../agent/agent-state";
import type { Capability } from "../../agent/agent-types";
import type { ToolGateway } from "../../agent/execution/tool-gateway";
import type { ChatBackend } from "../../providers/backend";
import { atomicWriteFile } from "../../utils/fs";
import { redactSecrets } from "../../utils/redact";
import { describeExtensionError, ExtensionError } from "../errors";
import type { ExtLayout } from "../layout";
import type { SkillManager } from "../skills/skill-manager";
import type { AuditLog, StateStore } from "../state";
import type { HostFacts, Scope } from "../types";
import { stringifyYaml } from "../yaml-lite";
import { agentGuidance, AgentRun, isTerminal, runConfig, type RunConfig } from "./agent-executor";
import { allowedCapabilities, toolAllowed } from "./agent-permissions";
import { AgentRegistry } from "./agent-registry";
import { loadAgentDir } from "./agent-loader";
import { AgentDefinitionSchema, type AgentDefinition, type AgentRecord, type AgentRunStatus, type AgentView, type BrokenAgent } from "./agent-types";
import { builtinAgents } from "./builtin-agents";
import { ConflictGuard, writeClaims } from "./conflict-guard";
import { describeZodIssues } from "../skills/skill-parser";

export interface AgentSettings {
  enabled: boolean;
  maxDelegationDepth: number;
  maxConcurrent: number;
  timeoutSeconds: number;
  maxRuns: number;
}

export interface AgentManagerDeps {
  layout: ExtLayout;
  state: StateStore;
  audit: AuditLog;
  host: HostFacts;
  projectRoot: () => string | null;
  projectId: () => Promise<string | null>;
  settings: () => AgentSettings;
  skills: SkillManager;
  extra?: () => Promise<{ records: AgentRecord[]; broken: BrokenAgent[] }>;
  /** The provider and model the session is using now. */
  currentBackend: () => ChatBackend | null;
  /** A specific provider/model for an agent that asks for one. Null when it is not set up or not ready. */
  backendFor?: (provider: string, model: string | null) => Promise<ChatBackend | null>;
  /** The tools an agent may use: the global gateway narrowed to the definition (see RestrictedGateway). */
  gatewayFor: (def: AgentDefinition) => ToolGateway;
  config: () => RunConfig;
  now?: () => Date;
}

export interface RunSummary {
  id: string;
  agentId: string;
  agentName: string;
  request: string;
  status: AgentRunStatus;
  depth: number;
  parentRunId: string | null;
  progress: { completed: number; total: number } | null;
  createdAt: Date;
  note: string | null;
}

export type AgentPatch = Partial<{
  name: string;
  description: string;
  instructions: string;
  skills: string[];
  tools: string[];
  model: Partial<AgentDefinition["model"]>;
  permissions: Partial<AgentDefinition["permissions"]>;
  limits: Partial<AgentDefinition["limits"]>;
  context: Partial<AgentDefinition["context"]>;
  output: Partial<AgentDefinition["output"]>;
}>;

export class CustomAgentManager {
  readonly #d: AgentManagerDeps;
  readonly #guard = new ConflictGuard();
  readonly #runs = new Map<string, AgentRun>();
  readonly #now: () => Date;
  #reg: AgentRegistry | null = null;
  #counter = 0;
  #selected: { id: string; guidance: string; caps: ReadonlySet<Capability>; def: AgentDefinition } | null = null;

  constructor(deps: AgentManagerDeps) {
    this.#d = deps;
    this.#now = deps.now ?? (() => new Date());
  }

  // ---- definitions -------------------------------------------------------------------------

  async refresh(): Promise<AgentRegistry> {
    const records: AgentRecord[] = builtinAgents().map((def) => ({ id: def.id, scope: "builtin" as const, file: "", def }));
    const broken: BrokenAgent[] = [];
    const roots: { scope: Scope; dir: string }[] = [{ scope: "user", dir: this.#d.layout.agentsUser }];
    const pid = await this.#d.projectId();
    if (pid) roots.push({ scope: "project", dir: this.#d.layout.agentsProject(pid) });
    const root = this.#d.projectRoot();
    if (root) roots.push({ scope: "workspace", dir: this.#d.layout.workspaceDir(root, "agents") });
    for (const r of roots) {
      const l = await loadAgentDir(r.dir, r.scope);
      records.push(...l.records);
      broken.push(...l.broken);
    }
    if (this.#d.extra) {
      const x = await this.#d.extra();
      records.push(...x.records);
      broken.push(...x.broken);
    }
    const state = await this.#d.state.load();
    const skills = await this.#d.skills.registry();
    this.#reg = new AgentRegistry({ records, broken, disabled: new Set(state.disabled.agents), workspaceEnabled: new Set(pid ? (state.workspaceEnabled[pid]?.agents ?? []) : []), usableSkills: new Set(skills.ids().filter((i) => skills.usable(i))) });
    if (this.#selected && !this.#reg.usable(this.#selected.id)) this.#selected = null;
    return this.#reg;
  }

  async registry(): Promise<AgentRegistry> {
    return this.#reg ?? this.refresh();
  }

  async list(): Promise<AgentView[]> {
    return (await this.registry()).views();
  }

  async broken(): Promise<BrokenAgent[]> {
    return (await this.registry()).broken;
  }

  async show(id: string): Promise<{ view: AgentView; record: AgentRecord }> {
    const reg = await this.registry();
    const r = reg.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no agent "${id}".`, "See: zg agents list");
    return { view: reg.view(id)!, record: r.record };
  }

  async setEnabled(id: string, on: boolean): Promise<AgentView> {
    const reg = await this.registry();
    const r = reg.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no agent "${id}".`);
    const pid = await this.#d.projectId();
    if (r.record.scope === "workspace") {
      if (!pid) throw new ExtensionError("invalid-state", "Repository agents belong to a project; run zg inside it.");
      await this.#d.state.update((s) => {
        const e = (s.workspaceEnabled[pid] ??= { skills: [], agents: [] });
        e.agents = on ? [...new Set([...e.agents, id])] : e.agents.filter((x) => x !== id);
      });
    } else {
      await this.#d.state.update((s) => {
        s.disabled.agents = on ? s.disabled.agents.filter((x) => x !== id) : [...new Set([...s.disabled.agents, id])];
      });
    }
    await this.#d.audit.record("user", on ? "agent-enable" : "agent-disable", id);
    if (!on && this.#selected?.id === id) this.#selected = null;
    return (await this.refresh()).view(id)!;
  }

  #folder(scope: "user" | "project", pid: string | null): string {
    if (scope === "project") {
      if (!pid) throw new ExtensionError("invalid-state", "A project agent needs a project folder; run zg inside it.");
      return this.#d.layout.agentsProject(pid);
    }
    return this.#d.layout.agentsUser;
  }

  /** Validate and save a new agent. Never replaces an existing one. */
  async create(input: unknown, scope: "user" | "project" = "user"): Promise<AgentRecord> {
    const parsed = AgentDefinitionSchema.safeParse(input);
    if (!parsed.success) throw new ExtensionError("invalid-manifest", `The agent is not valid: ${describeZodIssues(parsed.error.issues).join("; ")}.`);
    const def = parsed.data;
    if (redactSecrets(def.instructions) !== def.instructions) throw new ExtensionError("invalid-manifest", "The instructions look like they contain a credential. Remove it; agents never need secrets.");
    const dir = this.#folder(scope, await this.#d.projectId());
    const reg = await this.registry();
    if (await this.#exists(dir, def.id)) throw new ExtensionError("duplicate", `An agent file for "${def.id}" already exists in your ${scope} agents. It was not changed.`, `Edit it: zg agents edit ${def.id}`);
    const file = path.join(dir, `${def.id}.yaml`);
    await atomicWriteFile(file, stringifyYaml(def));
    await this.#d.audit.record("user", "agent-create", `${def.id} (${scope})${reg.get(def.id)?.record.scope === "builtin" ? " replaces the built-in template" : ""}`);
    await this.refresh();
    return { id: def.id, scope, file, def };
  }

  async #exists(dir: string, id: string): Promise<boolean> {
    for (const ext of [".yaml", ".yml", ".json"]) if (await lstat(path.join(dir, `${id}${ext}`)).then(() => true, () => false)) return true;
    return false;
  }

  /** Change an agent's definition. Only user and project agents can be edited (copy a built-in first with `customize`). */
  async update(id: string, patch: AgentPatch): Promise<AgentRecord> {
    const { record } = await this.show(id);
    if (record.scope !== "user" && record.scope !== "project") throw new ExtensionError("invalid-state", `"${id}" is ${record.scope === "builtin" ? "built in" : `a ${record.scope} agent`} and cannot be edited here.`, record.scope === "builtin" ? `Make your own copy first: zg agents customize ${id}` : "Edit the file yourself.");
    const d = record.def;
    const merged = { ...d, ...patch, model: { ...d.model, ...patch.model }, permissions: { ...d.permissions, ...patch.permissions }, limits: { ...d.limits, ...patch.limits }, context: { ...d.context, ...patch.context }, output: { ...d.output, ...patch.output } };
    const parsed = AgentDefinitionSchema.safeParse(merged);
    if (!parsed.success) throw new ExtensionError("invalid-manifest", `The change is not valid: ${describeZodIssues(parsed.error.issues).join("; ")}.`);
    if (redactSecrets(parsed.data.instructions) !== parsed.data.instructions) throw new ExtensionError("invalid-manifest", "The instructions look like they contain a credential.");
    await mkdir(this.#d.layout.stateBackups, { recursive: true, mode: 0o700 });
    await copyFile(record.file, path.join(this.#d.layout.stateBackups, `agent-${id}-${Date.now()}${path.extname(record.file)}`));
    await atomicWriteFile(record.file, record.file.endsWith(".json") ? `${JSON.stringify(parsed.data, null, 2)}\n` : stringifyYaml(parsed.data));
    await this.#d.audit.record("user", "agent-edit", `${id}: ${Object.keys(patch).join(",")}`);
    await this.refresh();
    if (this.#selected?.id === id) await this.select(id);
    return { ...record, def: parsed.data };
  }

  async remove(id: string): Promise<void> {
    const { record } = await this.show(id);
    if (record.scope === "builtin") throw new ExtensionError("invalid-state", `"${id}" is built in and cannot be removed.`, `Turn it off instead: zg agents disable ${id}`);
    if (record.scope !== "user" && record.scope !== "project") throw new ExtensionError("invalid-state", `"${id}" comes from ${record.scope === "workspace" ? "your repository" : "a plugin"}; zg does not delete it.`, `Use: zg agents disable ${id}`);
    if (this.#liveRunsOf(id).length) throw new ExtensionError("invalid-state", `Agent "${id}" has runs in progress. Cancel them first.`);
    await rm(record.file, { force: true });
    if (this.#selected?.id === id) this.#selected = null;
    await this.#d.audit.record("user", "agent-remove", id);
    await this.refresh();
  }

  /** Copy a built-in template to the user's folder so it can be edited. */
  async customize(id: string): Promise<AgentRecord> {
    const { record } = await this.show(id);
    if (record.scope !== "builtin") throw new ExtensionError("invalid-state", `"${id}" is not a built-in template.`);
    return this.create({ ...record.def, author: `${record.def.author ?? "ZERO GRAVITY"} (customized)` }, "user");
  }

  // ---- current agent (shapes the main conversation and /task) --------------------------------

  /** Select an agent for the conversation. Your provider and model are NOT changed. Pass null to go back to the default. */
  async select(id: string | null): Promise<AgentView | null> {
    if (id === null) {
      this.#selected = null;
      return null;
    }
    const reg = await this.refresh();
    const r = reg.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no agent "${id}".`, "See: /agents");
    if (!r.enabled) throw new ExtensionError("disabled", `Agent "${id}" is disabled.`, `Enable it: zg agents enable ${id}`);
    const skills = await this.#d.skills.contextFor(r.record.def.skills);
    this.#selected = { id, def: r.record.def, caps: allowedCapabilities(r.record.def), guidance: agentGuidance(r.record.def, r.record.scope, skills.text) };
    await this.#d.audit.record("user", "agent-select", id);
    return reg.view(id);
  }

  selected(): { id: string; def: AgentDefinition } | null {
    return this.#selected ? { id: this.#selected.id, def: this.#selected.def } : null;
  }
  /** Guidance text for the selected agent (empty when none). */
  guidance(): string {
    return this.#selected?.guidance ?? "";
  }
  /** Capabilities the selected agent may use, or null when no agent is selected. */
  allowedCaps(): ReadonlySet<Capability> | null {
    return this.#selected?.caps ?? null;
  }
  toolFilter(): ((id: string) => boolean) | null {
    const s = this.#selected;
    return s ? (id) => toolAllowed(s.def, id) : null;
  }

  // ---- runs (delegation) -------------------------------------------------------------------

  #liveRunsOf(agentId?: string): AgentRun[] {
    return [...this.#runs.values()].filter((r) => !isTerminal(r.status) && (agentId === undefined || r.agentId === agentId));
  }

  #run(id: string): AgentRun {
    const r = this.#runs.get(id.toUpperCase()) ?? this.#runs.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no run "${id}".`, "See: /agent status");
    return r;
  }

  /** Start a specialist on a task. It analyses and plans; nothing runs until the user approves its plan. */
  async start(agentId: string, request: string, o: { parentRunId?: string; signal?: AbortSignal } = {}): Promise<RunSummary> {
    const st = this.#d.settings();
    if (!st.enabled) throw new ExtensionError("disabled", "Custom agents are turned off.", "Turn them on with: zg config set extensions.agents.enabled true");
    const reg = await this.refresh();
    const r = reg.get(agentId);
    if (!r) throw new ExtensionError("not-found", `There is no agent "${agentId}".`, "See: /agents list");
    if (!r.enabled) throw new ExtensionError("disabled", `Agent "${agentId}" is disabled.`, `Enable it: zg agents enable ${agentId}`);
    if (r.problems.length) throw new ExtensionError("incompatible", `Agent "${agentId}" cannot run: ${r.problems.join("; ")}.`);
    const parent = o.parentRunId ? this.#run(o.parentRunId) : null;
    const depth = (parent?.depth ?? 0) + 1;
    if (depth > st.maxDelegationDepth) throw new ExtensionError("limit-reached", st.maxDelegationDepth === 0 ? "Delegation to custom agents is turned off (extensions.agents.maxDelegationDepth is 0)." : `Delegation is limited to ${st.maxDelegationDepth} level(s) deep; agents cannot start further agents beyond that.`, "Raise extensions.agents.maxDelegationDepth only if you need nested delegation.");
    const live = this.#liveRunsOf();
    if (live.length >= st.maxConcurrent) throw new ExtensionError("limit-reached", `${live.length} agent run(s) are already open (the limit is ${st.maxConcurrent}).`, "Finish or cancel one (/agent stop <run>), or raise extensions.agents.maxConcurrent.");
    const done = [...this.#runs.values()].filter((x) => isTerminal(x.status));
    while (this.#runs.size >= st.maxRuns && done.length) this.#runs.delete(done.shift()!.id);
    if (this.#runs.size >= st.maxRuns) throw new ExtensionError("limit-reached", `Too many runs are open (limit ${st.maxRuns}).`);
    const clean = redactSecrets(request).trim();
    if (clean === "") throw new ExtensionError("invalid-state", "Say what the agent should do, for example: /agent run code-reviewer review my staged changes.");
    const def = r.record.def;
    let backend: ChatBackend | null;
    if (def.model.provider === "inherit") backend = this.#d.currentBackend();
    else backend = (await this.#d.backendFor?.(def.model.provider, def.model.name === "inherit" ? null : def.model.name)) ?? null;
    if (!backend) throw new ExtensionError("incompatible", def.model.provider === "inherit" ? "No AI provider is connected, so the agent cannot run. Nothing was simulated." : `The provider "${def.model.provider}" this agent asks for is not set up or not ready. Nothing was simulated.`, "Use /provider to connect one, or edit the agent's model setting.");
    const skills = await this.#d.skills.contextFor(def.skills);
    const id = `R${++this.#counter}`;
    const run = new AgentRun({ id, def, request: clean, depth, parentRunId: parent?.id ?? null, backend, guidance: agentGuidance(def, r.record.scope, skills.text), gateway: this.#d.gatewayFor(def), config: () => runConfig(this.#d.config(), def), now: this.#now });
    if (skills.missing.length) run.note = `skills not available: ${skills.missing.join(", ")}`;
    this.#runs.set(id, run);
    await this.#d.audit.record("user", "agent-run", `${agentId} as ${id} (depth ${depth})`);
    try {
      await run.controller.startTask(clean, o.signal);
    } catch (err) {
      run.note = describeExtensionError(err instanceof Error ? new ExtensionError("plugin-failed", err.message) : err);
      this.#sync(run);
      throw err;
    }
    return this.#summary(run);
  }

  #summary(run: AgentRun): RunSummary {
    const v = run.view();
    return { id: run.id, agentId: run.agentId, agentName: run.agentName, request: run.request, status: run.status, depth: run.depth, parentRunId: run.parentRunId, progress: v ? { completed: v.progress.completed, total: v.progress.total } : null, createdAt: run.createdAt, note: run.note };
  }

  /** Free the run's claims and timer once it is over. */
  #sync(run: AgentRun): void {
    if (isTerminal(run.status)) {
      this.#guard.release(run.id);
      run.claimed = false;
      if (run.timer) clearTimeout(run.timer);
      run.timer = null;
    }
  }

  runs(): RunSummary[] {
    for (const r of this.#runs.values()) this.#sync(r);
    return [...this.#runs.values()].map((r) => this.#summary(r));
  }

  status(runId: string): { summary: RunSummary; task: TaskView | null } {
    const r = this.#run(runId);
    this.#sync(r);
    return { summary: this.#summary(r), task: r.view() };
  }

  /** Approve a run's plan and let it start. Refused when another open run intends to change the same files. */
  async approve(runId: string, o: { stepByStep?: boolean; signal?: AbortSignal } = {}): Promise<RunSummary> {
    const r = this.#run(runId);
    const v = r.view();
    if (!v) throw new ExtensionError("invalid-state", "The run has no plan yet.");
    const clash = this.#guard.claim(r.id, writeClaims(v));
    if (clash) throw new ExtensionError("limit-reached", `Run ${clash.other} also plans to change ${clash.what}. Two agents should not edit the same thing at once.`, `Review ${clash.other} first: let it finish or cancel it (/agent stop ${clash.other}), then approve this one.`);
    r.claimed = true;
    const secs = this.#d.settings().timeoutSeconds;
    r.timer = setTimeout(() => {
      r.timedOut = true;
      try {
        r.controller.cancel();
      } catch {
        /* already finished */
      }
      this.#sync(r);
    }, secs * 1000);
    r.timer.unref?.();
    try {
      await r.controller.approve({ ...(o.stepByStep ? { stepByStep: true } : {}) }, o.signal);
    } catch (err) {
      this.#guard.release(r.id);
      throw err;
    } finally {
      this.#sync(r);
    }
    return this.#summary(r);
  }

  async approveStep(runId: string, o: { confirm?: boolean; signal?: AbortSignal } = {}): Promise<RunSummary> {
    const r = this.#run(runId);
    try {
      await r.controller.approveStep({ ...(o.confirm ? { confirm: true } : {}) }, o.signal);
    } finally {
      this.#sync(r);
    }
    return this.#summary(r);
  }

  skipStep(runId: string): RunSummary {
    const r = this.#run(runId);
    r.controller.skipStep();
    return this.#summary(r);
  }

  reject(runId: string): RunSummary {
    const r = this.#run(runId);
    r.controller.reject();
    this.#sync(r);
    return this.#summary(r);
  }

  /** Stop a run. Anything already running is cancelled; unapproved changes are discarded. */
  cancel(runId: string): RunSummary {
    const r = this.#run(runId);
    if (isTerminal(r.status)) throw new ExtensionError("invalid-state", `Run ${r.id} is already ${r.status}.`);
    r.controller.cancel();
    this.#sync(r);
    return this.#summary(r);
  }

  cancelAll(): number {
    let n = 0;
    for (const r of this.#liveRunsOf()) {
      try {
        r.controller.cancel();
        n++;
      } catch {
        /* already over */
      }
      this.#sync(r);
    }
    return n;
  }

  /** What a finished (or running) specialist produced, as untrusted text with its step results. */
  result(runId: string): string {
    const r = this.#run(runId);
    const v = r.view();
    if (!v) return `Run ${r.id}: no plan.`;
    const lines = [`Run ${r.id} (${r.agentName}) ${r.status}: ${v.planTitle ?? r.request}`];
    for (const s of v.steps) {
      const sum = (s.result as { summary?: string } | undefined)?.summary;
      lines.push(`- ${s.id} ${s.title} [${s.status}]${sum ? `: ${sum.replace(/\s+/g, " ").slice(0, 400)}` : ""}`);
    }
    return lines.join("\n");
  }

  guard(): ConflictGuard {
    return this.#guard;
  }

  async shutdown(): Promise<void> {
    this.cancelAll();
  }

  async doctor(): Promise<{ ok: boolean; lines: string[] }> {
    const reg = await this.refresh();
    const lines: string[] = [];
    let ok = true;
    for (const b of reg.broken) {
      ok = false;
      lines.push(`! ${b.file || b.id}: ${b.message}`);
    }
    for (const id of reg.ids()) {
      const r = reg.get(id)!;
      for (const w of r.warnings) lines.push(`- ${id}: ${w}`);
    }
    const files = await readdir(this.#d.layout.agentsUser).catch(() => []);
    lines.push(`${reg.ids().length} agent(s) available, ${files.length} user file(s), ${reg.broken.length} problem(s)`);
    return { ok, lines };
  }
}
