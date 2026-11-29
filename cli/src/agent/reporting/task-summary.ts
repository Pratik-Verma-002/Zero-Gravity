import type { TaskView } from "../agent-state";
import type { StepStatus } from "../agent-types";
import { boundText } from "../execution/execution-result";

export interface SummaryStep {
  id: string;
  title: string;
  status: StepStatus;
  /** First part of the step's result, display-safe. */
  excerpt?: string;
  /** True when the excerpt is a report written by zg itself (applied file changes), not by the model. */
  excerptFromTool?: boolean;
  note?: string;
}

export interface TaskSummary {
  taskId: string;
  request: string;
  headline: string;
  status: TaskView["status"];
  completed: number;
  total: number;
  steps: SummaryStep[];
  notes: string[];
  nextActions: string[];
}

const EXCERPT = 600;

/**
 * The final summary is built from recorded task state, not written by the model, so it cannot claim
 * anything that did not happen. Step results are model output and are labelled as such by the UI.
 */
export function buildTaskSummary(view: TaskView): TaskSummary {
  const p = view.progress;
  const steps: SummaryStep[] = view.steps.map((s) => {
    const note = s.status === "failed" ? s.error?.message : s.status === "blocked" ? s.blockedReason : s.status === "skipped" ? "skipped by you" : undefined;
    return { id: s.id, title: s.title, status: s.status, ...(s.result ? { excerpt: boundText(s.result.summary, EXCERPT).text, ...((s.capabilities.includes("modify-files") || s.capabilities.includes("run-command") || s.capabilities.includes("git-change") || s.capabilities.includes("mcp-call")) && s.result.kind === "tool" ? { excerptFromTool: true } : {}) } : {}), ...(note ? { note } : {}) };
  });
  const notes: string[] = [];
  const done = view.steps.filter((s) => s.status === "completed");
  const changed = done.filter((s) => s.capabilities.includes("modify-files")).length;
  const ran = done.filter((s) => s.capabilities.includes("run-command")).length;
  const gitChanged = done.filter((s) => s.capabilities.includes("git-change")).length;
  const read = done.filter((s) => s.capabilities.includes("read-files") && !s.capabilities.includes("modify-files")).length;
  if (changed === 0 && ran === 0 && gitChanged === 0) notes.push("No files were changed and no commands were run by this task.");
  else notes.push(`${[changed ? `${changed} step(s) applied file changes` : "", ran ? `${ran} step(s) ran commands` : "", gitChanged ? `${gitChanged} step(s) changed the Git repository` : ""].filter(Boolean).join(" and ")}; the exact details are in their results above.`);
  if (read > 0) notes.push(`${read} step(s) read project files.`);
  if (p.blocked > 0) notes.push(`${p.blocked} step(s) could not run because they are blocked.`);
  if (view.failureNote) notes.push(view.failureNote);
  const next: string[] = [];
  if (view.status === "failed" && view.steps.length === 0) next.push("/task revise <request or changes> to try planning again, or /task cancel.");
  else if (view.status === "failed") next.push("/task retry to run the failed step again, or /task revise <what to change> for a new plan.");
  if (view.status === "incomplete") next.push("/task revise <what to change> to plan around the steps that could not run.");
  if (view.status === "paused") next.push("/task resume to continue.");
  const headline: Record<TaskView["status"], string> = {
    completed: "Task completed",
    incomplete: "Task finished with steps that could not be done",
    failed: "Task stopped because a step failed",
    cancelled: "Task cancelled",
    rejected: "Plan rejected",
    paused: "Task paused",
    running: "Task running",
    analyzing: "Task being analysed",
    planning: "Task being planned",
    "needs-clarification": "Task needs more information",
    "awaiting-approval": "Plan waiting for approval",
    "awaiting-step-approval": "Step waiting for approval",
    "plan-invalid": "No valid plan",
  };
  return { taskId: view.id, request: boundText(view.request, 200).text, headline: view.status === "failed" && view.steps.length === 0 ? "Task could not be planned" : headline[view.status], status: view.status, completed: p.completed, total: p.total, steps, notes, nextActions: next };
}

/** Plain-text form (used when the summary is added to the conversation history). */
export function summaryToText(s: TaskSummary): string {
  const lines = [`[Agent task ${s.taskId}] ${s.headline}: ${s.completed}/${s.total} steps completed.`];
  for (const st of s.steps) lines.push(`- ${st.id} ${st.title}: ${st.status}${st.note ? ` (${st.note})` : ""}`);
  lines.push(...s.notes);
  return lines.join("\n");
}
