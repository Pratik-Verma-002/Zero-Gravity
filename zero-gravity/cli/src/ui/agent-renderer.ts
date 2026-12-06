import type { AgentEvent } from "../agent/agent-events";
import type { TaskView } from "../agent/agent-state";
import type { StepStatus } from "../agent/agent-types";
import type { ProgressModel } from "../agent/reporting/progress-reporter";
import type { TaskSummary } from "../agent/reporting/task-summary";
import { sanitizeForDisplay, truncate, wrapText } from "../utils/text";
import { renderCommandPreview, renderOutputLine } from "./exec-renderer";
import { renderChangePreview } from "./fs-renderer";
import { renderGitOperation } from "./git-renderer";
import { renderMcpCall } from "./mcp-renderer";
import type { Style } from "./style";

export interface AgentRenderEnv {
  style: Style;
  width: number;
}

const INDENT = "  ";
const BODY = "    ";

function marker(style: Style, state: StepStatus, current: boolean): string {
  const u = style.unicode;
  if (state === "completed") return style.ok(u ? "[✓]" : "[+]");
  if (state === "running" || current) return style.cyan("[>]");
  if (state === "failed") return style.fail(u ? "[✗]" : "[x]");
  if (state === "blocked") return style.gold("[!]");
  if (state === "skipped") return style.dim("[-]");
  if (state === "cancelled") return style.dim("[~]");
  return "[ ]";
}

function banner(env: AgentRenderEnv, suffix: string): string {
  const dash = env.style.unicode ? "—" : "-";
  return `${INDENT}${env.style.brand(`ZERO GRAVITY ${dash} AGENT TASK`)}${suffix ? `  ${env.style.dim(suffix)}` : ""}`;
}

function bar(style: Style, percent: number, width = 20): string {
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * width);
  const [on, off] = style.unicode ? ["█", "░"] : ["#", "-"];
  return `${style.cyan(on.repeat(filled))}${style.dim(off.repeat(width - filled))}`;
}

const clean = (t: string): string => sanitizeForDisplay(t).replace(/\s+/g, " ").trim();

/** The progress view from the brief: current task, step list with markers, overall progress, status. */
export function renderProgress(env: AgentRenderEnv, p: ProgressModel): string {
  const { style } = env;
  const w = Math.max(20, env.width - BODY.length - 6);
  const lines = [banner(env, p.taskId), "", `${INDENT}${style.bold("Task:")} ${truncate(clean(p.title), w)}`, "", `${INDENT}${style.bold("Progress:")} ${p.completed}/${p.total} steps  ${bar(style, p.percent)} ${p.percent}%`, `${INDENT}${style.bold("Status:")}   ${p.statusLabel}`];
  if (p.current) lines.push(`${INDENT}${style.bold("Current:")}  ${p.current.id} ${truncate(clean(p.current.title), w - 10)}`);
  lines.push("");
  for (const r of p.rows) {
    lines.push(`${INDENT}${marker(style, r.state, r.current)} ${truncate(clean(r.title), w)}  ${style.dim(r.id)}`);
    if (r.note) for (const l of wrapText(clean(r.note), env.width - BODY.length - 4)) lines.push(`${BODY}${style.dim(l)}`);
  }
  if (p.rows.length === 0) lines.push(`${INDENT}${style.dim("(no plan yet)")}`);
  if (p.review) lines.push("", p.review.kind === "mcp" ? renderMcpCall(env, p.review.preview, p.review.needsConfirm, { stepLabel: p.review.stepId }) : p.review.kind === "git" ? renderGitOperation(env, p.review.preview, { stepLabel: p.review.stepId }) : p.review.kind === "command" ? renderCommandPreview(env, p.review.preview, p.review.needsConfirm, { stepLabel: p.review.stepId }) : renderChangePreview(env, p.review.preview, p.review.needsConfirm, p.review.stepId));
  return lines.join("\n");
}

const RISK_PAINT = (style: Style, risk: string): string => (risk === "high" ? style.fail(risk) : risk === "medium" ? style.gold(risk) : style.ok(risk));

/** The plan shown before approval: steps, risks, what may change files, and what cannot run in this version. */
export function renderPlan(env: AgentRenderEnv, task: TaskView, unavailable: readonly string[], approvalMode: string): string {
  const { style } = env;
  const w = env.width - BODY.length - 4;
  const lines = [banner(env, task.id), ""];
  lines.push(`${INDENT}${style.bold("Request:")} ${truncate(clean(task.request), env.width - 14)}`);
  const a = task.analysis;
  if (a) {
    lines.push(`${INDENT}${style.bold("Objective:")} ${truncate(clean(a.objective), env.width - 16)}`, `${INDENT}${style.bold("Type:")} ${a.category}${a.needsFileChanges ? "" : style.dim("  (no file changes expected)")}`);
  }
  if (task.status === "needs-clarification" && a) {
    lines.push("", `${INDENT}${style.gold("I need a bit more information before planning:")}`);
    a.clarifyingQuestions.forEach((q, i) => wrapText(`${i + 1}. ${clean(q)}`, w).forEach((l, j) => lines.push(`${BODY}${j === 0 ? "" : "   "}${l}`)));
    lines.push("", `${INDENT}${style.dim("Answer with /task revise <your answers>, or /task cancel.")}`);
    return lines.join("\n");
  }
  if (task.status === "plan-invalid") {
    lines.push("", `${INDENT}${style.fail("No valid plan could be produced.")} ${task.failureNote ?? ""}`.trimEnd());
    for (const i of task.issues.filter((x) => x.severity === "error").slice(0, 8)) wrapText(`- ${clean(i.message)}`, w).forEach((l) => lines.push(`${BODY}${l}`));
    lines.push("", `${INDENT}${style.dim("Nothing was run. Use /task revise <hint> to ask for another plan, or /task cancel.")}`);
    return lines.join("\n");
  }
  if (task.planTitle) lines.push("", `${INDENT}${style.bold("Plan:")} ${truncate(clean(task.planTitle), env.width - 12)}  ${style.dim(`${task.steps.length} step${task.steps.length === 1 ? "" : "s"}`)}`);
  if (task.planSummary) for (const l of wrapText(clean(task.planSummary), w)) lines.push(`${BODY}${style.dim(l)}`);
  lines.push("");
  const mayChange: string[] = [];
  const willBlock: string[] = [];
  task.steps.forEach((s, i) => {
    const caps = s.capabilities.length > 0 ? s.capabilities.join(", ") : "model only";
    lines.push(`${INDENT}${style.cyan(`${i + 1}.`)} ${style.bold(clean(s.title))}  ${style.dim(s.id)}  risk: ${RISK_PAINT(style, s.risk)}  ${style.dim(`[${caps}]`)}`);
    for (const l of wrapText(clean(s.description), w)) lines.push(`${BODY}${l}`);
    if (s.dependsOn.length > 0) lines.push(`${BODY}${style.dim(`after: ${s.dependsOn.join(", ")}`)}`);
    lines.push(`${BODY}${style.dim(`done when: ${s.completionCriteria.map(clean).join("; ")}`)}`);
    if (s.targets.length > 0) lines.push(`${BODY}${style.dim(`files: ${s.targets.join(", ")}`)}`);
    if (s.capabilities.includes("modify-files") || s.capabilities.includes("run-command") || s.capabilities.includes("git-change") || s.capabilities.includes("mcp-call")) mayChange.push(s.id);
    if (s.capabilities.some((c) => unavailable.includes(c))) willBlock.push(s.id);
  });
  lines.push("");
  const high = task.steps.filter((s) => s.risk === "high").map((s) => s.id);
  lines.push(`${INDENT}${style.bold("Risks:")} ${task.steps.length} steps, ${high.length} high-risk${high.length ? ` (${high.join(", ")})` : ""}`);
  for (const r of a?.risks ?? []) wrapText(`- ${clean(r)}`, w).forEach((l) => lines.push(`${BODY}${l}`));
  if (mayChange.length > 0) lines.push(`${INDENT}${style.gold(style.unicode ? "▲" : "!")} Steps that would change files or run commands: ${mayChange.join(", ")}. Approval mode: ${approvalMode}; each of these needs its own permission check.`);
  else lines.push(`${INDENT}${style.dim("No step changes files or runs commands.")}`);
  if (willBlock.length > 0) lines.push(`${INDENT}${style.gold(style.unicode ? "▲" : "!")} Steps ${willBlock.join(", ")} need ${[...new Set(task.steps.filter((s) => willBlock.includes(s.id)).flatMap((s) => s.capabilities.filter((c) => unavailable.includes(c))))].join(", ")}, which this version of zg cannot do yet: they will be blocked, along with anything depending on them.`);
  for (const i of task.issues.filter((x) => x.severity === "warning")) wrapText(`${i.message}`, w).forEach((l) => lines.push(`${BODY}${style.dim(l)}`));
  if (task.status === "awaiting-approval") lines.push("", `${INDENT}${style.bold("Nothing has run.")} /task approve to run it, /task approve step-by-step to pause after each step, /task revise <changes> to change the plan, /task reject to drop it.`);
  return lines.join("\n");
}

export function renderTaskList(env: AgentRenderEnv, tasks: readonly TaskView[], activeId: string | null): string {
  const { style } = env;
  const lines = [`${INDENT}${style.bold("Tasks")}`];
  for (const t of tasks) {
    const p = t.progress;
    lines.push(`${BODY}${t.id === activeId ? style.cyan(">") : " "} ${style.gold(t.id)}  ${truncate(clean(t.planTitle ?? t.request), env.width - 34)}  ${style.dim(`${p.completed}/${p.total} · ${t.status}`)}`);
  }
  return lines.join("\n");
}

const STATUS_WORD: Record<StepStatus, string> = { pending: "pending", ready: "ready", running: "running", completed: "completed", failed: "FAILED", blocked: "blocked", skipped: "skipped", cancelled: "cancelled" };

export function renderTaskSummary(env: AgentRenderEnv, s: TaskSummary): string {
  const { style } = env;
  const w = env.width - BODY.length - 4;
  const paint = s.status === "completed" ? style.ok : s.status === "failed" ? style.fail : style.gold;
  const lines = [banner(env, `${s.taskId} · summary`.replace(" · ", style.unicode ? " · " : " - ")), "", `${INDENT}${paint(s.headline)}  ${style.dim(`${s.completed}/${s.total} steps completed`)}`, ""];
  for (const st of s.steps) {
    lines.push(`${INDENT}${marker(style, st.status, false)} ${truncate(clean(st.title), w)}  ${style.dim(`${st.id} · ${STATUS_WORD[st.status]}`)}`);
    if (st.note) wrapText(clean(st.note), w).forEach((l) => lines.push(`${BODY}${style.dim(l)}`));
    if (st.excerpt) {
      lines.push(`${BODY}${style.dim(st.excerptFromTool ? "result (reported by zero gravity from what it actually did):" : "result (written by the AI model, not verified):")}`);
      for (const l of wrapText(st.excerpt, w).slice(0, 12)) lines.push(`${BODY}${l}`);
    }
  }
  lines.push("");
  for (const n of s.notes) wrapText(clean(n), w).forEach((l, i) => lines.push(`${INDENT}${i === 0 ? style.dim(style.unicode ? "•" : "-") : " "} ${l}`));
  for (const n of s.nextActions) wrapText(clean(n), w).forEach((l) => lines.push(`${INDENT}${style.cyan(style.unicode ? "→" : ">")} ${l}`));
  return lines.join("\n");
}

/** One-line live progress for an event, or null if the event is not worth a line. `title` resolves a step id. */
export function renderAgentEvent(env: AgentRenderEnv, e: AgentEvent, title: (stepId: string) => string | null): string | null {
  const { style } = env;
  const t = (id: string): string => `${id}${title(id) ? ` ${truncate(clean(title(id)!), env.width - 24)}` : ""}`;
  switch (e.type) {
    case "step_started":
      return `\n${INDENT}${style.cyan(">")} ${style.bold(t(e.stepId))}${e.attempt > 1 ? style.dim(`  (attempt ${e.attempt})`) : ""}`;
    case "step_completed":
      return `${INDENT}${style.ok(style.unicode ? "✓" : "+")} ${t(e.stepId)} ${style.dim("done")}`;
    case "step_failed":
      return `${INDENT}${style.fail(style.unicode ? "✗" : "x")} ${t(e.stepId)} ${style.fail("failed")}: ${truncate(clean(e.error.message), env.width - 20)}`;
    case "step_blocked":
      return `${INDENT}${style.gold("!")} ${t(e.stepId)} ${style.gold("blocked")}: ${truncate(clean(e.reason), env.width - 24)}`;
    case "step_skipped":
      return `${INDENT}${style.dim("-")} ${t(e.stepId)} ${style.dim("skipped")}`;
    case "task_paused":
      return `${INDENT}${style.gold("||")} paused`;
    case "task_resumed":
      return `${INDENT}${style.cyan(">")} resumed`;
    case "step_review_requested":
      return `\n${e.kind === "mcp" ? renderMcpCall(env, e.preview, e.needsConfirm, { stepLabel: e.stepId }) : e.kind === "git" ? renderGitOperation(env, e.preview, { stepLabel: e.stepId }) : e.kind === "command" ? renderCommandPreview(env, e.preview, e.needsConfirm, { stepLabel: e.stepId }) : renderChangePreview(env, e.preview, e.needsConfirm, e.stepId)}`;
    case "step_output":
      return renderOutputLine(env, e.stream, e.text);
    case "plan_approved":
      return `${INDENT}${style.ok(style.unicode ? "✓" : "+")} plan approved${e.stepByStep ? " (step by step)" : ""}`;
    default:
      return null;
  }
}
