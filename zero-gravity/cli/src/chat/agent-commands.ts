import { AgentError } from "../agent/agent-errors";
import type { TaskView } from "../agent/agent-state";
import { buildProgress } from "../agent/reporting/progress-reporter";
import { buildTaskSummary } from "../agent/reporting/task-summary";
import type { CommandOutcome, SlashCommand, SlashContext } from "./slash-commands";
import type { OutputBlock } from "./output";

export type TaskCommand =
  | { name: "new"; request: string }
  | { name: "revise"; feedback: string }
  | { name: "approve"; stepByStep: boolean }
  | { name: "approve-step"; confirm: boolean }
  | { name: "skip-step" }
  | { name: "reject" }
  | { name: "status" }
  | { name: "pause" }
  | { name: "resume" }
  | { name: "cancel" }
  | { name: "retry"; confirmed: boolean };

export const TASK_USAGE = [
  "/task new <request>     understand the request and propose a plan (nothing runs yet)",
  "/task approve [step-by-step]   approve the plan and run it",
  "/task revise <changes>  ask for a different plan (also use it to answer questions)",
  "/task reject            reject the plan",
  "/task approve-step [confirm] | skip-step   apply or decline the prepared changes (confirm is needed to delete files)",
  "/task status | pause | resume | cancel",
  "/task retry [confirm]   run a failed step again",
];

export type ParsedTask = { ok: true; command: TaskCommand } | { ok: false; error: string };

/** Pure parser for `/task` arguments, so parsing can be tested without running anything. */
export function parseTaskArgs(args: string): ParsedTask {
  const trimmed = args.trim();
  const m = /^(\S*)\s*([\s\S]*)$/.exec(trimmed);
  const sub = (m?.[1] ?? "").toLowerCase();
  const rest = (m?.[2] ?? "").trim();
  const noArgs = (command: TaskCommand): ParsedTask => (rest === "" ? { ok: true, command } : { ok: false, error: `/task ${sub} does not take arguments (got "${rest.length > 40 ? `${rest.slice(0, 37)}...` : rest}").` });
  switch (sub) {
    case "":
    case "status":
      return noArgs({ name: "status" });
    case "new":
      return rest === "" ? { ok: false, error: "Describe what you want done: /task new <request>." } : { ok: true, command: { name: "new", request: rest } };
    case "revise":
    case "answer":
      return rest === "" ? { ok: false, error: `Say what should change or answer the questions: /task ${sub} <text>.` } : { ok: true, command: { name: "revise", feedback: rest } };
    case "approve": {
      if (rest === "") return { ok: true, command: { name: "approve", stepByStep: false } };
      if (["step-by-step", "stepwise", "steps", "step"].includes(rest.toLowerCase())) return { ok: true, command: { name: "approve", stepByStep: true } };
      return { ok: false, error: `Unknown option "${rest}". Use /task approve, or /task approve step-by-step.` };
    }
    case "approve-step":
      if (rest === "") return { ok: true, command: { name: "approve-step", confirm: false } };
      return rest.toLowerCase() === "confirm" ? { ok: true, command: { name: "approve-step", confirm: true } } : { ok: false, error: `Unknown option "${rest}". Use /task approve-step, or /task approve-step confirm for steps that delete files.` };
    case "skip-step":
      return noArgs({ name: "skip-step" });
    case "reject":
      return noArgs({ name: "reject" });
    case "pause":
      return noArgs({ name: "pause" });
    case "resume":
      return noArgs({ name: "resume" });
    case "cancel":
      return noArgs({ name: "cancel" });
    case "retry":
      if (rest === "") return { ok: true, command: { name: "retry", confirmed: false } };
      return rest.toLowerCase() === "confirm" ? { ok: true, command: { name: "retry", confirmed: true } } : { ok: false, error: `Unknown option "${rest}". Use /task retry, then /task retry confirm.` };
    default:
      return { ok: false, error: `Unknown task command "${sub}". Available: new, revise, approve, reject, approve-step, skip-step, status, pause, resume, cancel, retry.` };
  }
}

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });

function planBlock(ctx: SlashContext, view: TaskView): OutputBlock {
  return { kind: "task-plan", task: view, unavailable: ctx.agent.unavailableCapabilities(), approvalMode: ctx.settings.approvalMode };
}

/** Blocks that describe where a task ended up after a command, and what the user can do next. */
export function outcomeBlocks(ctx: SlashContext, view: TaskView): OutputBlock[] {
  const status = { kind: "task-status", progress: buildProgress(view), task: view } satisfies OutputBlock;
  switch (view.status) {
    case "awaiting-approval":
    case "plan-invalid":
    case "needs-clarification":
      return [planBlock(ctx, view)];
    case "awaiting-step-approval": {
      const id = view.currentStepId;
      const step = view.steps.find((s) => s.id === id);
      return [status, notice("warn", `Step ${id ?? "?"}${step ? ` (${step.title})` : ""} needs your approval${step?.capabilities.includes("run-command") ? " because it would run a command" : step?.capabilities.includes("mcp-call") ? " because it would call a tool of an external service" : step?.capabilities.includes("git-change") ? " because it would change the Git repository" : " because it would change files"}. Use /task approve-step to allow it, or /task skip-step to skip it.`)];
    }
    case "paused":
      return [status, notice("info", "Task paused. Finished steps are kept. Use /task resume to continue or /task cancel to stop.")];
    case "completed":
    case "incomplete":
    case "failed":
    case "cancelled":
      return [status, { kind: "task-summary", summary: buildTaskSummary(view) }];
    case "rejected":
      return [notice("info", `Plan rejected. Nothing was run. Start again with /task new <request>, or use /task revise on a task that is still open.`)];
    default:
      return [status];
  }
}

function describe(err: unknown): OutputBlock {
  if (err instanceof AgentError) return notice(err.code === "disabled" || err.code === "no-task" || err.code === "empty-request" ? "warn" : "error", err.hint ? `${err.message} ${err.hint}` : err.message);
  return notice("error", err instanceof Error ? err.message : "unexpected error");
}

async function runTask(args: string, ctx: SlashContext): Promise<CommandOutcome> {
  const parsed = parseTaskArgs(args);
  if (!parsed.ok) return { blocks: [notice("warn", `${parsed.error}\n${TASK_USAGE.join("\n")}`)] };
  const c = parsed.command;
  const agent = ctx.agent;
  try {
    switch (c.name) {
      case "new":
        return { blocks: outcomeBlocks(ctx, await agent.startTask(c.request, ctx.signal)) };
      case "revise":
        return { blocks: outcomeBlocks(ctx, await agent.revise(c.feedback, ctx.signal)) };
      case "approve":
        return { blocks: outcomeBlocks(ctx, await agent.approve({ stepByStep: c.stepByStep }, ctx.signal)) };
      case "approve-step":
        return { blocks: outcomeBlocks(ctx, await agent.approveStep({ confirm: c.confirm }, ctx.signal)) };
      case "skip-step":
        return { blocks: outcomeBlocks(ctx, agent.skipStep()) };
      case "reject":
        return { blocks: outcomeBlocks(ctx, agent.reject()) };
      case "resume":
        return { blocks: outcomeBlocks(ctx, await agent.resume(ctx.signal)) };
      case "pause":
        return { blocks: outcomeBlocks(ctx, agent.pause()) };
      case "cancel": {
        const view = agent.cancel();
        return { blocks: [notice("info", `Task ${view.id} cancelled. Steps that had finished are kept in the summary.`), ...outcomeBlocks(ctx, view).filter((b) => b.kind === "task-summary")] };
      }
      case "retry": {
        if (!c.confirmed) {
          const preview = agent.retryPreview();
          if (!preview) return { blocks: [notice("warn", "There is no failed task to retry.")] };
          if (preview.stepIds.length === 0) return { blocks: [notice("warn", "Every failed step has already been tried the maximum number of times. Use /task revise <what to change> for a new plan.")] };
          const risky = preview.nonIdempotent.length > 0 ? ` Steps ${preview.nonIdempotent.join(", ")} change files or run commands, so they will ask for your approval again and may not be safe to repeat.` : "";
          return { blocks: [notice("warn", `This will run step${preview.stepIds.length === 1 ? "" : "s"} ${preview.stepIds.join(", ")} again. Completed steps are not repeated.${risky} Use /task retry confirm to go ahead.`)] };
        }
        return { blocks: outcomeBlocks(ctx, await agent.retry(true, ctx.signal)) };
      }
      case "status": {
        const view = agent.view();
        if (!view) return { blocks: [notice("info", "There are no tasks in this session. Start one with /task new <request>.")] };
        return { blocks: [{ kind: "task-status", progress: buildProgress(view), task: view }] };
      }
    }
  } catch (err) {
    if (ctx.signal.aborted && !(err instanceof AgentError)) return { blocks: [notice("warn", "Cancelled.")] };
    return { blocks: [describe(err)] };
  }
}

/** `/plan`, `/tasks` and `/task ...`. Nothing here starts execution except an explicit /task approve (or resume/retry/approve-step). */
export const agentCommands: readonly SlashCommand[] = [
  {
    name: "plan",
    summary: "Show the current task plan",
    run: (_args, ctx) => {
      const view = ctx.agent.view();
      if (!view) return { blocks: [notice("info", "There is no task yet. Start one with /task new <request>.")] };
      return { blocks: [planBlock(ctx, view)] };
    },
  },
  {
    name: "tasks",
    summary: "List the tasks of this session",
    run: (_args, ctx) => {
      const tasks = ctx.agent.list();
      if (tasks.length === 0) return { blocks: [notice("info", "There are no tasks in this session. Start one with /task new <request>.")] };
      return { blocks: [{ kind: "tasks", tasks, activeId: ctx.agent.activeTask()?.id ?? null }] };
    },
  },
  {
    name: "task",
    summary: "Plan and run a task: /task new|approve|status|pause|resume|cancel|retry ...",
    run: runTask,
  },
];
