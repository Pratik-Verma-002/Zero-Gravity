import type { ModelList } from "../providers/types";
import type { ProviderStatus } from "../providers/registry";
import type { CompactionPlan } from "../context/compaction";
import type { ContextStatus } from "../context/context-manager";
import type { ContextPolicy } from "../context/context-policy";
import type { ProgressModel } from "../agent/reporting/progress-reporter";
import type { TaskSummary } from "../agent/reporting/task-summary";
import type { TaskView } from "../agent/agent-state";
import type { GitView } from "../ui/git-renderer";
import type { Message } from "./message";
import type { CompactionState, MessageCounts, UsageSummary } from "./session";
import type { ProviderView } from "./view";

/**
 * Structured output produced by commands. Commands return data; the renderer
 * (ui/renderer.ts) decides how it looks. This keeps logic and presentation apart.
 */
export type NoticeLevel = "info" | "warn" | "error";

export interface CommandInfo {
  name: string;
  aliases: readonly string[];
  summary: string;
}

export interface TerminalSummary {
  interactive: boolean;
  colorLevel: 0 | 1 | 2 | 3;
  unicode: boolean;
  columns: number;
}

export interface StatusInfo {
  sessionId: string;
  createdAt: Date;
  now: Date;
  counts: MessageCounts;
  provider: ProviderView;
  streaming: boolean;
  terminal: TerminalSummary;
}

export type OutputBlock =
  | { kind: "notice"; level: NoticeLevel; text: string }
  | { kind: "help"; commands: readonly CommandInfo[] }
  | { kind: "history"; messages: readonly Message[] }
  | { kind: "status"; status: StatusInfo }
  | { kind: "model"; view: ProviderView }
  | { kind: "provider"; view: ProviderView; providers: readonly ProviderStatus[] }
  | { kind: "models"; providerName: string; current: string | null; list: ModelList }
  | { kind: "usage"; usage: UsageSummary; view: ProviderView }
  | { kind: "context"; status: ContextStatus; policy: ContextPolicy; compaction: CompactionState | null; usage: UsageSummary; view: ProviderView; hasSystemPrompt: boolean }
  | { kind: "compact-plan"; plan: CompactionPlan; policy: ContextPolicy; view: ProviderView; compaction: CompactionState | null }
  | { kind: "task-plan"; task: TaskView; unavailable: readonly string[]; approvalMode: string }
  | { kind: "task-status"; progress: ProgressModel; task: TaskView }
  | { kind: "tasks"; tasks: readonly TaskView[]; activeId: string | null }
  | { kind: "task-summary"; summary: TaskSummary }
  | { kind: "raw"; text: string }
  | { kind: "git-view"; view: GitView }
  | { kind: "git-operation"; preview: string; manual: boolean }
  | { kind: "git-result"; title: string; lines: readonly string[] }
  | { kind: "command-preview"; preview: string; needsConfirm: boolean; manual: boolean }
  | { kind: "fs-view"; title: string; lines: readonly string[]; diff: boolean; footer?: string }
  | { kind: "version"; version: string; node: string; platform: string };
