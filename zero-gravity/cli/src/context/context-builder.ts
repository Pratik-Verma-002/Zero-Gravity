import type { Message } from "../chat/message";
import type { ChatMessage } from "../providers/types";
import { ContextError } from "./context-errors";

export interface BuildInput {
  /** Standing instructions from the user's config. */
  systemPrompt?: string | null;
  /** Compaction summary or excerpts replacing older messages, already labelled. */
  compactionNote?: string | null;
  history: readonly Pick<Message, "role" | "content">[];
  /** The message being sent now. Always the last message, never dropped. */
  newUserMessage: string;
}

/**
 * Build the provider payload: one system message (instructions, then any compaction note), then the
 * history in order, then the new user message. All providers receive the same shape; adapters map
 * it to their own wire format.
 */
export function buildContext(input: BuildInput): ChatMessage[] {
  const system = [input.systemPrompt?.trim(), input.compactionNote?.trim()].filter((s): s is string => !!s).join("\n\n");
  const out: ChatMessage[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of input.history) out.push({ role: m.role, content: m.content });
  out.push({ role: "user", content: input.newUserMessage });
  validateSequence(out);
  return out;
}

/**
 * Providers reject (or silently mishandle) malformed conversations, so zg refuses to send them:
 * an optional leading system message, then strictly alternating user/assistant starting with user and
 * ending with user, with no empty messages.
 */
export function validateSequence(messages: readonly ChatMessage[]): void {
  let i = 0;
  if (messages[0]?.role === "system") i = 1;
  const rest = messages.slice(i);
  if (rest.length === 0) throw new ContextError("invalid-sequence", "The request has no user message.");
  rest.forEach((m, n) => {
    if (m.role === "system") throw new ContextError("invalid-sequence", "A system message appears after the conversation started.");
    if (m.content.trim() === "") throw new ContextError("empty-message", "The request contains an empty message.");
    const expected = n % 2 === 0 ? "user" : "assistant";
    if (m.role !== expected) throw new ContextError("invalid-sequence", `The conversation does not alternate between user and assistant (message ${n + 1} is "${m.role}").`);
  });
  if (rest[rest.length - 1]?.role !== "user") throw new ContextError("invalid-sequence", "The request must end with a user message.");
}
