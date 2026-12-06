import { AgentError } from "../agent-errors";
import type { AgentEventBus, AgentEventInput } from "../agent-events";
import type { TaskState } from "../agent-state";
import { stepNeedsApproval, type TaskStatus } from "../agent-types";
import { transitiveDependencies } from "../planner/dependency-resolver";
import type { PermissionGate } from "./permission-gate";
import type { StepRunner } from "./step-runner";

export const MAX_STEP_ATTEMPTS = 3;

export interface RunOptions {
  /** Aborting pauses the task: the running step stops and goes back to "ready"; finished work is kept. */
  signal: AbortSignal;
  /** Run one step, then pause. */
  stepByStep?: boolean;
}

export interface ExecutionDeps {
  runner: StepRunner;
  gate: PermissionGate;
  bus: AgentEventBus;
}

/**
 * Runs an approved plan, one step at a time, in dependency order (ties broken by plan order, so the
 * same plan always runs the same way). Steps never run concurrently: two steps might touch the same
 * files. It never decides what a step does; it hands each step to the StepRunner, after the
 * PermissionGate has agreed.
 */
export class ExecutionEngine {
  readonly #deps: ExecutionDeps;
  readonly #running = new Set<string>();
  readonly #pauseRequested = new Set<string>();

  constructor(deps: ExecutionDeps) {
    this.#deps = deps;
  }

  isRunning(taskId: string): boolean {
    return this.#running.has(taskId);
  }

  /** Pause at the next step boundary (the step in progress is allowed to finish). */
  requestPause(taskId: string): void {
    this.#pauseRequested.add(taskId);
  }

  #emit(task: TaskState, event: AgentEventInput): void {
    this.#deps.bus.emit(task.id, event);
  }

  /** Execute (or continue) the task until it finishes, fails, pauses or needs a step approval. */
  async run(task: TaskState, options: RunOptions): Promise<TaskStatus> {
    if (this.#running.has(task.id)) throw new AgentError("invalid-state", "This task is already running.");
    if (!task.plan) throw new AgentError("invalid-state", "This task has no plan to run.");
    this.#running.add(task.id);
    this.#pauseRequested.delete(task.id);
    try {
      const resumed = task.status === "paused";
      task.setStatus("running");
      if (resumed) this.#emit(task, { type: "task_resumed" });
      return await this.#loop(task, options);
    } finally {
      this.#running.delete(task.id);
      this.#pauseRequested.delete(task.id);
    }
  }

  async #loop(task: TaskState, options: RunOptions): Promise<TaskStatus> {
    for (;;) {
      if (task.cancelRequested) return this.#cancel(task);
      if (options.signal.aborted || this.#pauseRequested.delete(task.id)) return this.#pause(task);

      task.refreshReadiness();
      const id = task.stepIds.find((sid) => task.stepStatus(sid) === "ready");
      if (id === undefined) break;
      const plan = task.planStep(id);
      const state = task.step(id);
      task.currentStepId = id;

      const missing = this.#deps.runner.unavailable(plan.capabilities);
      if (missing.length > 0) {
        const denied = this.#deps.gate.check(plan, false);
        const why = denied.status === "denied" ? `not permitted: ${denied.reason}` : `needs ${missing.join(", ")}, which is not available here (turned off by your settings, or not part of this version)`;
        this.#block(task, id, why);
        continue;
      }
      if (state.review && !state.approved) {
        // Resumed while changes were waiting for a decision: show them again, run nothing.
        task.setStatus("awaiting-step-approval");
        this.#emit(task, { type: "step_review_requested", stepId: id, preview: state.review.preview, needsConfirm: state.review.needsConfirm, ...(state.review.kind ? { kind: state.review.kind } : {}) });
        return task.status;
      }
      const decision = this.#deps.gate.check(plan, state.approved);
      if (decision.status === "denied") {
        this.#block(task, id, `not permitted: ${decision.reason}`);
        continue;
      }
      if (decision.status === "needs-approval") {
        task.setStatus("awaiting-step-approval");
        this.#emit(task, { type: "step_approval_requested", stepId: id, capabilities: plan.capabilities });
        return task.status;
      }

      task.setStepStatus(id, "running");
      this.#emit(task, { type: "step_started", stepId: id, attempt: state.attempts });
      const outcome = await this.#deps.runner.run({
        taskId: task.id,
        request: task.request,
        planTitle: task.plan?.title ?? "",
        planOutline: (task.plan?.steps ?? []).map((s) => ({ id: s.id, title: s.title })),
        step: plan,
        priorResults: transitiveDependencies(task.plan?.steps ?? [], id).flatMap((d) => {
          const r = task.step(d).result;
          return r ? [{ id: d, title: task.planStep(d).title, summary: r.summary }] : [];
        }),
        signal: options.signal,
        approved: state.approved,
        confirmed: state.confirmed === true,
        onText: (text) => this.#emit(task, { type: "step_progress", stepId: id, text }),
        onOutput: (stream, text) => this.#emit(task, { type: "step_output", stepId: id, stream, text }),
      });

      if (outcome.status === "aborted") {
        if (task.cancelRequested) return this.#cancel(task);
        task.setStepStatus(id, "ready");
        // An interrupted step is never silently re-run with its old approval: resuming prepares and asks again.
        state.approved = false;
        delete state.confirmed;
        delete state.review;
        this.#deps.runner.discard?.(task.id, id);
        return this.#pause(task);
      }
      if (outcome.status === "review") {
        // Prepared, not applied. This was not an attempt at the real work, so it does not count as one.
        task.setStepStatus(id, "ready");
        state.attempts = Math.max(0, state.attempts - 1);
        state.review = { preview: outcome.preview, needsConfirm: outcome.needsConfirm, ...(outcome.kind ? { kind: outcome.kind } : {}) };
        task.setStatus("awaiting-step-approval");
        this.#emit(task, { type: "step_review_requested", stepId: id, preview: outcome.preview, needsConfirm: outcome.needsConfirm, ...(outcome.kind ? { kind: outcome.kind } : {}) });
        return task.status;
      }
      if (outcome.status === "unavailable") {
        task.setStepStatus(id, "ready");
        this.#block(task, id, outcome.reason);
        continue;
      }
      if (outcome.status === "completed") {
        task.setStepStatus(id, "completed").result = outcome.result;
        delete state.review;
        task.unblockDependents(id);
        this.#emit(task, { type: "step_completed", stepId: id, result: outcome.result });
        if (options.stepByStep) {
          task.refreshReadiness();
          if (task.stepIds.some((sid) => task.stepStatus(sid) === "ready")) return this.#pause(task);
        }
        continue;
      }
      // failed: stop here, keep everything that completed, and let the user choose what to do next.
      task.setStepStatus(id, "failed").error = outcome.error;
      delete state.review;
      state.approved = false;
      delete state.confirmed;
      this.#emit(task, { type: "step_failed", stepId: id, error: outcome.error });
      for (const dep of task.blockDependents(id, `depends on step ${id}, which failed`)) {
        this.#emit(task, { type: "step_blocked", stepId: dep, reason: `depends on step ${id}, which failed`, blockedBy: [id] });
      }
      task.failureNote = `Step ${id} failed: ${outcome.error.message}`;
      task.setStatus("failed");
      this.#emit(task, { type: "task_finished", status: "failed" });
      return "failed";
    }
    return this.#finish(task);
  }

  #block(task: TaskState, id: string, reason: string): void {
    const st = task.step(id);
    task.setStepStatus(id, "blocked");
    st.blockedReason = reason;
    this.#emit(task, { type: "step_blocked", stepId: id, reason, blockedBy: [] });
    for (const dep of task.blockDependents(id, `depends on step ${id}, which is blocked`)) {
      this.#emit(task, { type: "step_blocked", stepId: dep, reason: `depends on step ${id}, which is blocked`, blockedBy: [id] });
    }
  }

  #pause(task: TaskState): TaskStatus {
    task.setStatus("paused");
    this.#emit(task, { type: "task_paused" });
    return "paused";
  }

  #finish(task: TaskState): TaskStatus {
    const c = task.counts();
    const status: Extract<TaskStatus, "completed" | "incomplete" | "failed"> = c.completed === c.total ? "completed" : c.failed > 0 ? "failed" : "incomplete";
    task.currentStepId = null;
    task.setStatus(status);
    this.#emit(task, { type: "task_finished", status });
    if (status === "completed") this.#emit(task, { type: "task_completed" });
    return status;
  }

  #cancel(task: TaskState): TaskStatus {
    for (const sid of task.stepIds) {
      delete task.step(sid).review;
      this.#deps.runner.discard?.(task.id, sid);
      const st = task.stepStatus(sid);
      if (st === "pending" || st === "ready" || st === "blocked" || st === "running" || st === "failed") task.setStepStatus(sid, "cancelled");
    }
    task.currentStepId = null;
    task.setStatus("cancelled");
    this.#emit(task, { type: "task_cancelled" });
    return "cancelled";
  }

  /** Cancel a task that is not currently executing (running tasks are cancelled via cancelRequested + abort). */
  cancel(task: TaskState): TaskStatus {
    if (this.#running.has(task.id)) {
      task.cancelRequested = true;
      return task.status;
    }
    return this.#cancel(task);
  }

  /** The user approves the step that is waiting. Does not run it; call `run` afterwards. */
  approveCurrentStep(task: TaskState, confirmed = false): string {
    const id = task.currentStepId;
    if (task.status !== "awaiting-step-approval" || id === null) throw new AgentError("invalid-state", "No step is waiting for approval.");
    if (!stepNeedsApproval(task.planStep(id))) throw new AgentError("invalid-state", "That step does not need approval.");
    const st = task.step(id);
    if (st.review?.needsConfirm && !confirmed) throw new AgentError("invalid-state", st.review.kind === "command" ? "This command is high risk or uses a shell, which needs the stronger confirmation." : st.review.kind === "git" ? "This Git operation needs the stronger confirmation." : st.review.kind === "mcp" ? "This external tool may delete or destroy data, which needs the stronger confirmation." : "This step deletes files, which needs the stronger confirmation.", "Check the preview, then use: /task approve-step confirm");
    st.approved = true;
    st.confirmed = confirmed;
    return id;
  }

  /** The user declines the waiting step: it is skipped and everything depending on it is blocked. */
  skipCurrentStep(task: TaskState, reason = "skipped by you"): string {
    const id = task.currentStepId;
    if (task.status !== "awaiting-step-approval" || id === null) throw new AgentError("invalid-state", "No step is waiting for approval.");
    task.setStepStatus(id, "skipped");
    delete task.step(id).review;
    this.#deps.runner.discard?.(task.id, id);
    this.#emit(task, { type: "step_skipped", stepId: id, reason });
    for (const dep of task.blockDependents(id, `depends on step ${id}, which was skipped`)) {
      this.#emit(task, { type: "step_blocked", stepId: dep, reason: `depends on step ${id}, which was skipped`, blockedBy: [id] });
    }
    task.setStatus("paused");
    this.#emit(task, { type: "task_paused" });
    return id;
  }

  /** Failed steps that may be run again (attempt limit not reached). */
  retryableSteps(task: TaskState): string[] {
    return task.stepIds.filter((id) => task.stepStatus(id) === "failed" && task.step(id).attempts < MAX_STEP_ATTEMPTS);
  }

  /** Put failed steps back to "ready" (re-approval is required for steps that change things). Never restarts completed work. */
  prepareRetry(task: TaskState, ids: readonly string[]): void {
    if (task.status !== "failed") throw new AgentError("invalid-state", "Only a failed task can be retried.");
    for (const id of ids) {
      const st = task.step(id);
      if (st.status !== "failed") throw new AgentError("invalid-state", `Step ${id} did not fail.`);
      task.setStepStatus(id, "ready");
      delete st.error;
      st.approved = false;
    }
    task.failureNote = null;
  }
}
