import { AsyncLocalStorage } from "node:async_hooks";
import type { Level } from "./types";

export interface TaskContext {
  /** The agent or task that is running, for the audit log. */
  task: string;
  /** The levels this task was given. Anything else is refused as an escalation. */
  ceiling: readonly Level[];
}

const als = new AsyncLocalStorage<TaskContext>();

/**
 * Run `fn` as an agent task. Every security request made while it runs (including from code the task calls) is treated as
 * coming from the agent, limited to `ceiling`. A nested task can only narrow the ceiling, never widen it.
 */
export function runAsTask<T>(ctx: TaskContext, fn: () => Promise<T>): Promise<T> {
  const outer = als.getStore();
  const ceiling = outer ? ctx.ceiling.filter((l) => outer.ceiling.includes(l)) : ctx.ceiling;
  return als.run({ task: outer ? `${outer.task}>${ctx.task}` : ctx.task, ceiling }, fn);
}

export function currentTask(): TaskContext | undefined {
  return als.getStore();
}

/** Which permission levels an agent capability set needs. */
export function levelsForCapabilities(caps: Iterable<string>): Level[] {
  const out = new Set<Level>();
  for (const c of caps) {
    if (c === "read-files") out.add("read-only").add("analyze");
    else if (c === "modify-files") out.add("modify");
    else if (c === "run-command") out.add("command").add("dependency");
    else if (c === "git-read") out.add("analyze");
    else if (c === "git-change") out.add("git");
    else if (c === "mcp-call") out.add("external");
  }
  return [...out];
}
