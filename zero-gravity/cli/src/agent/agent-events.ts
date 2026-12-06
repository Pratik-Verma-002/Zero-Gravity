import type { SafeError, StepResult, TaskStatus, ValidationIssue } from "./agent-types";

interface Base {
  /** Strictly increasing per bus, so listeners can verify ordering. */
  seq: number;
  at: Date;
  taskId: string;
}

/**
 * Task lifecycle events. Step-level model text arrives as `step_progress` with the same incremental
 * `text` deltas the Phase 4 renderer already consumes; there is no second streaming system.
 */
export type AgentEvent =
  | (Base & { type: "task_created"; request: string })
  | (Base & { type: "task_analyzed"; category: string; needsClarification: boolean })
  | (Base & { type: "plan_generated"; steps: number; attempt: number })
  | (Base & { type: "plan_validated"; valid: boolean; issues: readonly ValidationIssue[]; attempt: number })
  | (Base & { type: "plan_approved"; stepByStep: boolean })
  | (Base & { type: "plan_rejected"; reason: "rejected" | "revision-requested" })
  | (Base & { type: "step_started"; stepId: string; attempt: number })
  | (Base & { type: "step_progress"; stepId: string; text: string })
  | (Base & { type: "step_approval_requested"; stepId: string; capabilities: readonly string[] })
  | (Base & { type: "step_review_requested"; stepId: string; preview: string; needsConfirm: boolean; kind?: "changes" | "command" | "git" | "mcp" })
  | (Base & { type: "step_output"; stepId: string; stream: "stdout" | "stderr" | "status"; text: string })
  | (Base & { type: "step_completed"; stepId: string; result: StepResult })
  | (Base & { type: "step_failed"; stepId: string; error: SafeError })
  | (Base & { type: "step_blocked"; stepId: string; reason: string; blockedBy: readonly string[] })
  | (Base & { type: "step_skipped"; stepId: string; reason: string })
  | (Base & { type: "task_paused" })
  | (Base & { type: "task_resumed" })
  | (Base & { type: "task_cancelled" })
  | (Base & { type: "task_finished"; status: Extract<TaskStatus, "completed" | "incomplete" | "failed"> })
  /** Reserved name from the brief: emitted together with task_finished when status is "completed". */
  | (Base & { type: "task_completed" });

export type AgentEventType = AgentEvent["type"];
type Distribute<T> = T extends unknown ? Omit<T, "seq" | "at" | "taskId"> : never;
export type AgentEventInput = Distribute<AgentEvent>;

export type AgentListener = (event: AgentEvent) => void;

/** Synchronous, in-memory event bus. A throwing listener never disturbs the engine or other listeners. */
export class AgentEventBus {
  readonly #listeners = new Set<AgentListener>();
  readonly #now: () => Date;
  #seq = 0;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  subscribe(listener: AgentListener): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  emit(taskId: string, input: AgentEventInput): AgentEvent {
    this.#seq += 1;
    const event = { ...input, seq: this.#seq, at: this.#now(), taskId } as AgentEvent;
    for (const l of [...this.#listeners]) {
      try {
        l(event);
      } catch {
        /* a UI bug must not break a task */
      }
    }
    return event;
  }
}
