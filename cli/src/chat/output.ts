import type { BackendStatus } from "./chat-backend";
import type { Message } from "./message";
import type { MessageCounts } from "./session";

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
  backend: BackendStatus;
  terminal: TerminalSummary;
}

export type OutputBlock =
  | { kind: "notice"; level: NoticeLevel; text: string }
  | { kind: "help"; commands: readonly CommandInfo[] }
  | { kind: "history"; messages: readonly Message[] }
  | { kind: "status"; status: StatusInfo }
  | { kind: "model"; backend: BackendStatus }
  | { kind: "version"; version: string; node: string; platform: string };
