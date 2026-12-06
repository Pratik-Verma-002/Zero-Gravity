import type { TaskView } from "../agent-state";
import type { StepStatus, TaskStatus } from "../agent-types";

export interface ProgressRow {
  id: string;
  title: string;
  state: StepStatus;
  current: boolean;
  note?: string;
}

/** Everything the terminal needs to draw task progress. No colours or symbols here: the UI decides how it looks. */
export interface ProgressModel {
  taskId: string;
  title: string;
  status: TaskStatus;
  statusLabel: string;
  completed: number;
  total: number;
  percent: number;
  rows: ProgressRow[];
  current: { id: string; title: string } | null;
  failed: { id: string; title: string; message: string }[];
  blocked: { id: string; title: string; reason: string }[];
  remaining: number;
  /** Prepared changes waiting for the user's decision (a bounded diff). */
  review: { stepId: string; preview: string; needsConfirm: boolean; kind?: "changes" | "command" | "git" | "mcp" } | null;
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  analyzing: "analysing the request",
  planning: "planning",
  "needs-clarification": "waiting for your answers",
  "awaiting-approval": "waiting for your approval of the plan",
  running: "running",
  "awaiting-step-approval": "waiting for your approval of a step",
  paused: "paused",
  completed: "completed",
  incomplete: "finished, but some steps could not be done",
  failed: "stopped: a step failed",
  cancelled: "cancelled",
  rejected: "plan rejected",
  "plan-invalid": "no valid plan could be produced",
};

export function buildProgress(view: TaskView): ProgressModel {
  const rows: ProgressRow[] = view.steps.map((s) => {
    const note = s.status === "failed" ? s.error?.message : s.status === "blocked" ? s.blockedReason : undefined;
    return { id: s.id, title: s.title, state: s.status, current: s.id === view.currentStepId && (s.status === "running" || s.status === "ready"), ...(note ? { note } : {}) };
  });
  const cur = view.steps.find((s) => s.id === view.currentStepId && s.status !== "completed") ?? view.steps.find((s) => s.status === "running") ?? null;
  return {
    taskId: view.id,
    title: view.planTitle ?? view.analysis?.objective ?? view.request,
    status: view.status,
    statusLabel: view.status === "failed" && view.steps.length === 0 ? "stopped: the task could not be planned" : STATUS_LABEL[view.status],
    completed: view.progress.completed,
    total: view.progress.total,
    percent: view.progress.percent,
    rows,
    review: ((): ProgressModel["review"] => {
      const r = view.steps.find((s) => s.review && s.status === "ready");
      return r?.review ? { stepId: r.id, preview: r.review.preview, needsConfirm: r.review.needsConfirm, ...(r.review.kind ? { kind: r.review.kind } : {}) } : null;
    })(),
    current: cur ? { id: cur.id, title: cur.title } : null,
    failed: view.steps.filter((s) => s.status === "failed").map((s) => ({ id: s.id, title: s.title, message: s.error?.message ?? "failed" })),
    blocked: view.steps.filter((s) => s.status === "blocked").map((s) => ({ id: s.id, title: s.title, reason: s.blockedReason ?? "blocked" })),
    remaining: view.steps.filter((s) => s.status === "pending" || s.status === "ready" || s.status === "running").length,
  };
}
