import { AgentError } from "./agent-errors";
import type { Plan, PlanStep, SafeError, StepResult, StepStatus, TaskAnalysis, TaskStatus, ValidationIssue } from "./agent-types";
import { readySteps, transitiveDependents } from "./planner/dependency-resolver";

export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  analyzing: ["planning", "needs-clarification", "failed", "cancelled"],
  planning: ["awaiting-approval", "plan-invalid", "needs-clarification", "failed", "cancelled"],
  "needs-clarification": ["analyzing", "cancelled"],
  "awaiting-approval": ["running", "rejected", "planning", "cancelled"],
  running: ["awaiting-step-approval", "paused", "completed", "incomplete", "failed", "cancelled"],
  "awaiting-step-approval": ["running", "paused", "cancelled"],
  paused: ["running", "cancelled"],
  completed: [],
  incomplete: ["planning", "cancelled"],
  failed: ["running", "planning", "analyzing", "cancelled"],
  cancelled: [],
  rejected: [],
  "plan-invalid": ["planning", "cancelled"],
};

export const STEP_TRANSITIONS: Readonly<Record<StepStatus, readonly StepStatus[]>> = {
  pending: ["ready", "blocked", "skipped", "cancelled"],
  ready: ["running", "pending", "blocked", "skipped", "cancelled"],
  running: ["completed", "failed", "ready", "cancelled"],
  completed: [],
  failed: ["ready", "cancelled"],
  blocked: ["pending", "skipped", "cancelled"],
  skipped: [],
  cancelled: [],
};

export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ["completed", "cancelled", "rejected"];
/** Statuses in which a task still occupies the single "active task" slot. */
export const ACTIVE_TASK_STATUSES: readonly TaskStatus[] = ["analyzing", "planning", "needs-clarification", "awaiting-approval", "running", "awaiting-step-approval", "paused", "failed", "incomplete", "plan-invalid"];

export interface StepState {
  id: string;
  status: StepStatus;
  attempts: number;
  startedAt?: Date;
  finishedAt?: Date;
  result?: StepResult;
  error?: SafeError;
  blockedBy: string[];
  blockedReason?: string;
  /** User approved this specific step (needed for steps that modify files or run commands). */
  approved: boolean;
  /** The user also gave the stronger confirmation (needed when the step deletes files). */
  confirmed?: boolean;
  /** Changes prepared for this step, waiting for the user's decision. The text is a bounded unified diff. */
  review?: { preview: string; needsConfirm: boolean; kind?: "changes" | "command" | "git" | "mcp" };
}

export interface StepView extends Readonly<Omit<StepState, "blockedBy">> {
  title: string;
  description: string;
  dependsOn: readonly string[];
  expectedResult: string;
  risk: PlanStep["risk"];
  completionCriteria: readonly string[];
  capabilities: readonly PlanStep["capabilities"][number][];
  targets: readonly string[];
  blockedBy: readonly string[];
}

export interface TaskView {
  id: string;
  request: string;
  status: TaskStatus;
  createdAt: Date;
  updatedAt: Date;
  analysis: TaskAnalysis | null;
  planTitle: string | null;
  planSummary: string | null;
  steps: readonly StepView[];
  currentStepId: string | null;
  stepByStep: boolean;
  issues: readonly ValidationIssue[];
  planVersion: number;
  progress: { completed: number; total: number; failed: number; blocked: number; skipped: number; cancelled: number; running: number; percent: number };
  cancelRequested: boolean;
  failureNote: string | null;
}

/** In-memory state of ONE task. All status changes go through the transition tables above. */
export class TaskState {
  readonly id: string;
  readonly request: string;
  readonly createdAt: Date;
  readonly #now: () => Date;
  #status: TaskStatus = "analyzing";
  #updatedAt: Date;
  analysis: TaskAnalysis | null = null;
  plan: Plan | null = null;
  issues: ValidationIssue[] = [];
  planVersion = 0;
  stepByStep = false;
  cancelRequested = false;
  /** Extra details the user gave while answering questions or asking for plan changes (redacted). */
  userNotes: string[] = [];
  failureNote: string | null = null;
  readonly #steps = new Map<string, StepState>();
  #currentStepId: string | null = null;

  constructor(id: string, request: string, now: () => Date) {
    this.id = id;
    this.request = request;
    this.#now = now;
    this.createdAt = now();
    this.#updatedAt = this.createdAt;
  }

  get status(): TaskStatus {
    return this.#status;
  }
  get updatedAt(): Date {
    return this.#updatedAt;
  }
  get currentStepId(): string | null {
    return this.#currentStepId;
  }
  set currentStepId(id: string | null) {
    this.#currentStepId = id;
  }

  setStatus(to: TaskStatus): void {
    if (to === this.#status) return;
    if (!TASK_TRANSITIONS[this.#status].includes(to)) throw new AgentError("invalid-state", `A task that is ${this.#status} cannot become ${to}.`);
    this.#status = to;
    this.#updatedAt = this.#now();
  }

  /** Install a (validated) plan. Resets all step state: only done before execution or when re-planning. */
  setPlan(plan: Plan, kept: readonly StepState[] = []): void {
    this.plan = plan;
    this.planVersion += 1;
    this.#steps.clear();
    const keep = new Map(kept.map((k) => [k.id, k]));
    for (const s of plan.steps) {
      const prior = keep.get(s.id);
      this.#steps.set(s.id, prior ? { ...prior, blockedBy: [] } : { id: s.id, status: "pending", attempts: 0, blockedBy: [], approved: false });
    }
    this.#currentStepId = null;
    this.refreshReadiness();
  }

  planStep(id: string): PlanStep {
    const step = this.plan?.steps.find((s) => s.id === id);
    if (!step) throw new AgentError("unknown-step", `There is no step "${id}" in this task.`);
    return step;
  }

  step(id: string): StepState {
    const s = this.#steps.get(id);
    if (!s) throw new AgentError("unknown-step", `There is no step "${id}" in this task.`);
    return s;
  }

  stepStatus = (id: string): StepStatus => this.step(id).status;

  get stepIds(): string[] {
    return this.plan?.steps.map((s) => s.id) ?? [];
  }

  setStepStatus(id: string, to: StepStatus): StepState {
    const s = this.step(id);
    if (to === s.status) return s;
    if (!STEP_TRANSITIONS[s.status].includes(to)) throw new AgentError("invalid-state", `Step ${id} is ${s.status} and cannot become ${to}.`);
    s.status = to;
    const at = this.#now();
    if (to === "running") {
      s.attempts += 1;
      s.startedAt = at;
      delete s.finishedAt;
    }
    if (to === "completed" || to === "failed" || to === "cancelled" || to === "skipped") s.finishedAt = at;
    if (to !== "blocked") {
      s.blockedBy = [];
      delete s.blockedReason;
    }
    this.#updatedAt = at;
    return s;
  }

  /** pending -> ready when every dependency completed; ready -> pending when that is no longer true. */
  refreshReadiness(): void {
    if (!this.plan) return;
    const ready = new Set(readySteps(this.plan.steps, this.stepStatus));
    for (const s of this.plan.steps) {
      const st = this.step(s.id).status;
      if (st === "pending" && ready.has(s.id)) this.setStepStatus(s.id, "ready");
      else if (st === "ready" && !s.dependsOn.every((d) => this.stepStatus(d) === "completed")) this.setStepStatus(s.id, "pending");
    }
  }

  /** Mark every not-yet-finished step that (transitively) depends on `id` as blocked. Returns the steps changed. */
  blockDependents(id: string, reason: string): string[] {
    if (!this.plan) return [];
    const changed: string[] = [];
    for (const dep of transitiveDependents(this.plan.steps, id)) {
      const st = this.step(dep);
      if (st.status === "pending" || st.status === "ready") {
        this.setStepStatus(dep, "blocked");
        st.blockedBy = [id];
        st.blockedReason = reason;
        changed.push(dep);
      } else if (st.status === "blocked" && !st.blockedBy.includes(id)) {
        st.blockedBy = [...st.blockedBy, id];
      }
    }
    return changed;
  }

  /** Undo blocking caused by `id` (after a successful retry): steps blocked only by it return to pending. */
  unblockDependents(id: string): string[] {
    const changed: string[] = [];
    for (const st of this.#steps.values()) {
      if (st.status === "blocked" && st.blockedBy.includes(id)) {
        st.blockedBy = st.blockedBy.filter((b) => b !== id);
        if (st.blockedBy.length === 0) {
          this.setStepStatus(st.id, "pending");
          changed.push(st.id);
        }
      }
    }
    this.refreshReadiness();
    return changed;
  }

  counts(): TaskView["progress"] {
    const c = { completed: 0, total: this.#steps.size, failed: 0, blocked: 0, skipped: 0, cancelled: 0, running: 0, percent: 0 };
    for (const s of this.#steps.values()) {
      if (s.status === "completed") c.completed += 1;
      else if (s.status === "failed") c.failed += 1;
      else if (s.status === "blocked") c.blocked += 1;
      else if (s.status === "skipped") c.skipped += 1;
      else if (s.status === "cancelled") c.cancelled += 1;
      else if (s.status === "running") c.running += 1;
    }
    c.percent = c.total === 0 ? 0 : Math.round((c.completed / c.total) * 100);
    return c;
  }

  snapshot(): TaskView {
    const steps: StepView[] = (this.plan?.steps ?? []).map((p) => {
      const st = this.step(p.id);
      return { ...st, blockedBy: [...st.blockedBy], title: p.title, description: p.description, dependsOn: [...p.dependsOn], expectedResult: p.expectedResult, risk: p.risk, completionCriteria: [...p.completionCriteria], capabilities: [...p.capabilities], targets: [...p.targets] };
    });
    return {
      id: this.id,
      request: this.request,
      status: this.#status,
      createdAt: this.createdAt,
      updatedAt: this.#updatedAt,
      analysis: this.analysis,
      planTitle: this.plan?.title ?? null,
      planSummary: this.plan?.summary ?? null,
      steps,
      currentStepId: this.#currentStepId,
      stepByStep: this.stepByStep,
      issues: [...this.issues],
      planVersion: this.planVersion,
      progress: this.counts(),
      cancelRequested: this.cancelRequested,
      failureNote: this.failureNote,
    };
  }
}
