import type { Message } from "../chat/message";
import { runTurn } from "../chat/engine";
import type { ChatBackend } from "../providers/backend";
import type { ChatMessage, ProviderError } from "../providers/types";
import { ContextError } from "./context-errors";
import { estimateTextTokens } from "./token-counter";

export type CompactionMethod = "ai-summary" | "excerpt";

export interface CompactionPlan {
  /** How many of the oldest messages would be compacted (always whole user+assistant turns). */
  count: number;
  /** Messages kept exactly as they are. */
  keep: number;
  /** The messages that would be compacted, oldest first. */
  messages: readonly Message[];
  /** Heuristic estimate of the tokens those messages use now (not exact). */
  estimatedTokens: number;
}

/**
 * Pick the oldest whole turns, leaving at least `keepRecent` messages untouched. History always
 * alternates user/assistant starting with a user message, so an even count leaves the kept part
 * starting with a user message. The most recent messages, including the latest request, are never selected.
 */
export function planCompaction(history: readonly Message[], keepRecent: number): CompactionPlan | null {
  const candidates = history.length - Math.max(2, keepRecent);
  const count = Math.floor(candidates / 2) * 2;
  if (count < 2) return null;
  const messages = history.slice(0, count);
  return {
    count,
    keep: history.length - count,
    messages,
    estimatedTokens: messages.reduce((n, m) => n + estimateTextTokens(m.content) + 4, 0),
  };
}

export interface CompactionInput {
  /** Existing compaction note, if the conversation was compacted before. */
  previous: string | null;
  messages: readonly Pick<Message, "role" | "content">[];
  signal: AbortSignal;
}

export interface CompactionResult {
  method: CompactionMethod;
  /** Text that replaces the compacted messages in later requests (already labelled). */
  note: string;
}

/** Extensible: add another strategy by implementing this interface. */
export interface Compactor {
  readonly method: CompactionMethod;
  /** True if running it sends conversation text to the connected provider. */
  readonly sendsDataToProvider: boolean;
  compact(input: CompactionInput): Promise<CompactionResult>;
}

export const AI_SUMMARY_HEADER = "[Summary of earlier conversation, written by the AI model; it may omit or distort details]";
export const EXCERPT_HEADER = "[Earlier conversation was compacted without summarising. Only the user's own earlier messages are kept below, shortened where long. The assistant's earlier replies are no longer included.]";

export const EXCERPT_MORE_HEADER = "[Further earlier messages, not summarised: only the user's own messages, shortened where long]";

const SUMMARY_INSTRUCTIONS = [
  "You are condensing the earlier part of a conversation so it can continue with less text.",
  "Write a faithful summary of ONLY what is in the conversation below. Do not invent facts, files or decisions.",
  "Preserve: the user's requirements and instructions; decisions made and why; unresolved tasks and open questions; technical constraints; file, directory and project references (exact names and paths).",
  "Use short bullet points under these headings when they apply: Requirements, Decisions, Open tasks, Constraints, Files and projects.",
  "Do not address the user and do not add commentary.",
].join("\n");

function transcript(messages: readonly Pick<Message, "role" | "content">[]): string {
  return messages.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`).join("\n\n");
}

/**
 * Summarises with the connected provider's model: a real request. If the request fails or returns
 * nothing, compaction fails and NOTHING is changed. A summary is never invented locally.
 */
export class AiSummaryCompactor implements Compactor {
  readonly method = "ai-summary" as const;
  readonly sendsDataToProvider = true;
  readonly #backend: ChatBackend;
  readonly #timeoutMs: number;

  constructor(backend: ChatBackend, timeoutMs = 120_000) {
    this.#backend = backend;
    this.#timeoutMs = timeoutMs;
  }

  async compact(input: CompactionInput): Promise<CompactionResult> {
    const body = [input.previous ? `Existing summary of even earlier messages:\n${input.previous}\n\n` : "", "Conversation to condense:\n\n", transcript(input.messages)].join("");
    const messages: ChatMessage[] = [
      { role: "system", content: SUMMARY_INSTRUCTIONS },
      { role: "user", content: body },
    ];
    const result = await runTurn(this.#backend, messages, { signal: input.signal, stream: false, idleTimeoutMs: this.#timeoutMs });
    if (result.status === "cancelled") throw new ContextError("compaction-failed", "Compaction was cancelled. Nothing was changed.");
    if (result.status === "failed") throw new ContextError("compaction-failed", `The provider could not summarise the conversation (${describe(result.error)}). Nothing was changed.`);
    const text = result.text.trim();
    if (text === "") throw new ContextError("compaction-failed", "The provider returned an empty summary. Nothing was changed.");
    return { method: this.method, note: `${AI_SUMMARY_HEADER}\n${text}` };
  }
}

function describe(error: ProviderError): string {
  return error.message.replace(/\.$/, "");
}

const EXCERPT_MAX_CHARS = 400;

/**
 * Deterministic fallback that needs no AI: keeps the user's own earlier messages verbatim (shortened
 * with a visible marker when long). It is NOT a summary and is labelled as such.
 */
export class ExcerptCompactor implements Compactor {
  readonly method = "excerpt" as const;
  readonly sendsDataToProvider = false;

  async compact(input: CompactionInput): Promise<CompactionResult> {
    const lines: string[] = [];
    for (const m of input.messages) {
      if (m.role !== "user") continue;
      const flat = m.content.replace(/\s+/g, " ").trim();
      lines.push(`- ${flat.length > EXCERPT_MAX_CHARS ? `${flat.slice(0, EXCERPT_MAX_CHARS)} [shortened]` : flat}`);
    }
    const previous = input.previous;
    if (previous && !previous.startsWith(EXCERPT_HEADER)) {
      // An AI summary already exists: keep it intact and append the new excerpts under their own label.
      return { method: this.method, note: `${previous}\n\n${EXCERPT_MORE_HEADER}\n${lines.join("\n")}` };
    }
    const earlier = previous ? previous.slice(EXCERPT_HEADER.length).trim() : null;
    const body = [earlier, ...lines].filter((s): s is string => !!s).join("\n");
    return { method: this.method, note: `${EXCERPT_HEADER}\n${body}` };
  }
}
