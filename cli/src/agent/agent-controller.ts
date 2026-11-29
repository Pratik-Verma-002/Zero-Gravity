import type { Config } from "../config/schema";
import { policyFromSettings } from "../context/context-policy";
import type { ChatBackend } from "../providers/backend";
import type { TokenUsage } from "../providers/types";
import { redactSecrets } from "../utils/redact";
import { AgentEngine } from "./agent-engine";
import { AgentError } from "./agent-errors";
import { AgentEventBus } from "./agent-events";
import { ACTIVE_TASK_STATUSES, TaskState, type TaskView } from "./agent-state";
import { ExecutionEngine, MAX_STEP_ATTEMPTS } from "./execution/execution-engine";
import { PermissionGate } from "./execution/permission-gate";
import { DefaultStepRunner } from "./execution/step-runner";
import { NO_TOOLS, type ToolGateway } from "./execution/tool-gateway";
import { CAPABILITIES, stepNeedsApproval } from "./agent-types";

export interface AgentDeps {
  backend: () => ChatBackend | null;
  /** Live settings (read on every use, so `zg config` changes in the same process are honoured). */
  config: () => Pick<Config, "agent" | "network" | "context" | "approvalMode" | "streaming">;
  gateway?: ToolGateway;
  bus?: AgentEventBus;
  now?: () => Date;
  newId?: () => string;
  onUsage?: (usage: TokenUsage | undefined) => void;
}

const MAX_REQUEST_CHARS = 4_000;

/**
 * Session-level owner of agent tasks (in memory only). Every state change goes through here, so the
 * slash commands cannot reach around the approval rules: a plan only runs after `approve`, and
 * a step that changes things only runs after the permission gate and (usually) its own approval.
 */
export class AgentController {
  readonly bus: AgentEventBus;
  readonly #deps: AgentDeps;
  readonly #tasks: TaskState[] = [];
  readonly #engine: AgentEngine;
  readonly #exec: ExecutionEngine;
  readonly #gateway: ToolGateway;
  readonly #now: () => Date;
  #counter = 0;
  #busy = false;
  #abort: AbortController | null = null;

  constructor(deps: AgentDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? (() => new Date());
    this.bus = deps.bus ?? new AgentEventBus(this.#now);
    this.#gateway = deps.gateway ?? NO_TOOLS;
    const cfg = deps.config;
    this.#engine = new AgentEngine({
      backend: deps.backend,
      bus: this.bus,
      network: () => cfg().network,
      policy: () => policyFromSettings(cfg().context),
      maxSteps: () => cfg().agent.maxSteps,
      maxRepairs: () => cfg().agent.maxPlanRepairs,
      available: () => [...this.#gateway.available()],
      ...(deps.onUsage ? { onUsage: deps.onUsage } : {}),
    });
    const runner = new DefaultStepRunner({
      backend: deps.backend,
      gateway: this.#gateway,
      network: () => cfg().network,
      streaming: () => cfg().streaming,
      ...(deps.onUsage ? { onUsage: deps.onUsage } : {}),
    });
    this.#exec = new ExecutionEngine({ runner, gate: new PermissionGate(() => cfg().approvalMode, () => runner.reviewsChanges?.() === true, () => runner.reviewsCommands?.() === true, () => runner.reviewsGit?.() === true, () => runner.reviewsMcp?.() === true), bus: this.bus });
  }

  // ---- queries -------------------------------------------------------------------------------

  list(): TaskView[] {
    return this.#tasks.map((t) => t.snapshot());
  }

  /** The task commands act on: the most recent one that is not finished for good. */
  activeTask(): TaskState | null {
    for (let i = this.#tasks.length - 1; i >= 0; i--) {
      const t = this.#tasks[i]!;
      if (ACTIVE_TASK_STATUSES.includes(t.status)) return t;
    }
    return null;
  }

  /** The active task, or else the most recent task of any status. */
  current(): TaskState | null {
    return this.activeTask() ?? this.#tasks[this.#tasks.length - 1] ?? null;
  }

  view(): TaskView | null {
    return this.current()?.snapshot() ?? null;
  }

  /** Capabilities that cannot be carried out right now (shown next to the plan). */
  unavailableCapabilities(): string[] {
    const have = this.#gateway.available();
    return CAPABILITIES.filter((c) => !have.has(c));
  }

  stepTitle(taskId: string, stepId: string): string | null {
    return this.#tasks.find((t) => t.id === taskId)?.plan?.steps.find((s) => s.id === stepId)?.title ?? null;
  }

  get busy(): boolean {
    return this.#busy;
  }

  /** What could be retried right now, for the confirmation message. */
  retryPreview(): { stepIds: string[]; nonIdempotent: string[] } | null {
    const t = this.activeTask();
    if (!t || t.status !== "failed") return null;
    const ids = this.#exec.retryableSteps(t);
    return { stepIds: ids, nonIdempotent: ids.filter((id) => stepNeedsApproval(t.planStep(id))) };
  }

  // ---- internals -----------------------------------------------------------------------------

  #requireEnabled(): void {
    if (!this.#deps.config().agent.enabled) throw new AgentError("disabled", "The agent task commands are turned off.", "Turn them on with: zg config set agent.enabled true");
  }

  #require(): TaskState {
    const t = this.activeTask();
    if (!t) throw new AgentError("no-task", "There is no active task.", "Start one with /task new <what you want done>.");
    return t;
  }

  async #exclusive<T>(signal: AbortSignal | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#busy) throw new AgentError("invalid-state", "A task operation is already in progress.");
    this.#busy = true;
    const ac = new AbortController();
    const onAbort = (): void => ac.abort();
    if (signal?.aborted) ac.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    this.#abort = ac;
    try {
      return await fn(ac.signal);
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.#abort = null;
      this.#busy = false;
    }
  }

  // ---- commands ------------------------------------------------------------------------------

  /** Create a task, understand it and plan it. Never executes anything. */
  async startTask(request: string, signal?: AbortSignal): Promise<TaskView> {
    this.#requireEnabled();
    const clean = redactSecrets(request).trim();
    if (clean === "") throw new AgentError("empty-request", "Describe what you want done, for example: /task new add a dark mode setting.");
    if (clean.length > MAX_REQUEST_CHARS) throw new AgentError("empty-request", `The request is too long (${clean.length} characters; the limit is ${MAX_REQUEST_CHARS}).`);
    if (this.#deps.backend() === null) throw new AgentError("no-provider", "No AI provider is connected, so the task cannot be analysed or planned. Nothing was simulated.", "Use /provider to choose one, then try again.");
    const open = this.activeTask();
    if (open) throw new AgentError("task-active", `Task ${open.id} is still ${open.status}.`, "Finish it, or use /task cancel, before starting another.");
    const task = new TaskState(this.#nextId(), clean, this.#now);
    this.#tasks.push(task);
    this.bus.emit(task.id, { type: "task_created", request: clean });
    return this.#exclusive(signal, async (s) => {
      await this.#engine.prepare(task, s);
      return task.snapshot();
    });
  }

  /** Change the plan (or answer questions): the model plans again; completed steps are kept. */
  async revise(feedback: string, signal?: AbortSignal): Promise<TaskView> {
    this.#requireEnabled();
    const task = this.#require();
    const note = redactSecrets(feedback).trim();
    if (note === "") throw new AgentError("empty-request", "Say what should change, for example: /task revise skip the tests step.");
    const allowed = ["awaiting-approval", "plan-invalid", "failed", "incomplete", "needs-clarification"];
    if (!allowed.includes(task.status)) throw new AgentError("invalid-state", `A task that is ${task.status} cannot be revised.`, task.status === "running" || task.status === "paused" ? "Cancel it first, or let it finish." : undefined);
    if (this.#deps.backend() === null) throw new AgentError("no-provider", "No AI provider is connected, so the plan cannot be revised.", "Use /provider to choose one.");
    return this.#exclusive(signal, async (s) => {
      // Without an analysis (it was never produced, or the user is answering its questions) start again from the analysis.
      const hadAnalysis = task.analysis !== null && task.status !== "needs-clarification";
      task.userNotes.push(note);
      if (task.plan) this.bus.emit(task.id, { type: "plan_rejected", reason: "revision-requested" });
      task.setStatus(hadAnalysis ? "planning" : "analyzing");
      await this.#engine.prepare(task, s, hadAnalysis ? { feedback: note } : undefined);
      return task.snapshot();
    });
  }

  /** Approve the plan and run it. Only valid for a task that is waiting for plan approval. */
  async approve(options: { stepByStep?: boolean } = {}, signal?: AbortSignal): Promise<TaskView> {
    this.#requireEnabled();
    const task = this.#require();
    if (task.status !== "awaiting-approval") throw new AgentError("invalid-state", task.status === "running" || task.status === "paused" ? `Task ${task.id} was already approved (${task.status}).` : `Task ${task.id} has no plan waiting for approval (it is ${task.status}).`);
    if (!task.plan) throw new AgentError("invalid-state", "There is no plan to approve.");
    task.stepByStep = options.stepByStep === true;
    this.bus.emit(task.id, { type: "plan_approved", stepByStep: task.stepByStep });
    return this.#run(task, signal);
  }

  reject(): TaskView {
    const task = this.#require();
    if (task.status !== "awaiting-approval") throw new AgentError("invalid-state", `Task ${task.id} has no plan waiting for approval (it is ${task.status}).`);
    task.setStatus("rejected");
    this.bus.emit(task.id, { type: "plan_rejected", reason: "rejected" });
    return task.snapshot();
  }

  /** Approve the step that is waiting (one that modifies files or runs a command) and continue. */
  async approveStep(options: { confirm?: boolean } = {}, signal?: AbortSignal): Promise<TaskView> {
    const task = this.#require();
    this.#exec.approveCurrentStep(task, options.confirm === true);
    return this.#run(task, signal);
  }

  /** Decline the waiting step: it is skipped, dependants are blocked, and the task pauses. */
  skipStep(): TaskView {
    const task = this.#require();
    this.#exec.skipCurrentStep(task);
    return task.snapshot();
  }

  pause(): TaskView {
    const task = this.#require();
    if (this.#exec.isRunning(task.id)) {
      this.#exec.requestPause(task.id);
      return task.snapshot();
    }
    if (task.status === "awaiting-step-approval") {
      task.setStatus("paused");
      this.bus.emit(task.id, { type: "task_paused" });
      return task.snapshot();
    }
    throw new AgentError("invalid-state", `Task ${task.id} is ${task.status}, not running.`, task.status === "paused" ? "It is already paused." : undefined);
  }

  async resume(signal?: AbortSignal): Promise<TaskView> {
    this.#requireEnabled();
    const task = this.#require();
    if (task.status !== "paused") throw new AgentError("invalid-state", `Task ${task.id} is ${task.status}, not paused.`);
    return this.#run(task, signal);
  }

  cancel(): TaskView {
    const task = this.#require();
    if (this.#exec.isRunning(task.id)) {
      this.#exec.cancel(task);
      this.#abort?.abort();
      return task.snapshot();
    }
    if (this.#busy) this.#abort?.abort(); // planning in progress: the pipeline reports cancellation itself
    if (task.status === "analyzing" || task.status === "planning") {
      task.cancelRequested = true;
      return task.snapshot();
    }
    this.#exec.cancel(task);
    return task.snapshot();
  }

  /** Re-run failed steps. `confirmed` must be true: the caller shows what will happen first. */
  async retry(confirmed: boolean, signal?: AbortSignal): Promise<TaskView> {
    this.#requireEnabled();
    const task = this.#require();
    if (task.status !== "failed") throw new AgentError("invalid-state", `Task ${task.id} is ${task.status}; only a failed task can be retried.`);
    if (!confirmed) throw new AgentError("invalid-state", "Retry needs confirmation.", "Use /task retry confirm.");
    if (!task.plan) throw new AgentError("invalid-state", `Task ${task.id} failed before it had a plan, so there is no step to retry.`, "Use /task revise <request or changes> to try planning again, or /task cancel.");
    const ids = this.#exec.retryableSteps(task);
    if (ids.length === 0) throw new AgentError("invalid-state", `Every failed step has already been tried ${MAX_STEP_ATTEMPTS} times.`, "Use /task revise <what to change> for a new plan.");
    this.#exec.prepareRetry(task, ids);
    return this.#run(task, signal);
  }

  /** `/clear`: cancel anything still open and forget all tasks of this session. */
  reset(): void {
    const open = this.activeTask();
    if (open && !this.#exec.isRunning(open.id) && open.status !== "analyzing" && open.status !== "planning") this.#exec.cancel(open);
    this.#abort?.abort();
    this.#tasks.length = 0;
  }

  #run(task: TaskState, signal: AbortSignal | undefined): Promise<TaskView> {
    return this.#exclusive(signal, async (s) => {
      await this.#exec.run(task, { signal: s, stepByStep: task.stepByStep });
      return task.snapshot();
    });
  }

  #nextId(): string {
    if (this.#deps.newId) return this.#deps.newId();
    this.#counter += 1;
    return `T${this.#counter}`;
  }
}
