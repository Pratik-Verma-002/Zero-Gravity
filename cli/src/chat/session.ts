import { randomUUID } from "node:crypto";
import type { TokenUsage } from "../providers/types";
import type { Message, MessageRole } from "./message";

export interface SessionOptions {
  /** Injectable clock for deterministic tests. */
  now?: () => Date;
  /** Injectable id for deterministic tests. */
  id?: string;
}

export interface MessageCounts {
  user: number;
  assistant: number;
  total: number;
}

export interface UsageSummary {
  /** Completed requests this session. */
  requests: number;
  /** Requests whose provider reported token counts. */
  reportedRequests: number;
  last: TokenUsage | null;
  totals: { inputTokens: number; outputTokens: number; totalTokens: number };
}

/**
 * In-memory conversation state for one `zg` run.
 * Nothing is persisted: persistence and resume belong to a later phase.
 */
export class ChatSession {
  readonly id: string;
  readonly createdAt: Date;
  readonly #now: () => Date;
  #messages: Message[] = [];
  #seq = 0;
  #requests = 0;
  #reported = 0;
  #last: TokenUsage | null = null;
  #totals = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

  constructor(options: SessionOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.id = options.id ?? randomUUID();
    this.createdAt = this.#now();
  }

  /** First 8 characters of the id, for compact display. */
  get shortId(): string {
    return this.id.slice(0, 8);
  }

  /** A snapshot in chronological order. Mutating the returned array does not affect the session. */
  get messages(): readonly Message[] {
    return [...this.#messages];
  }

  add(role: MessageRole, content: string): Message {
    if (content.trim() === "") throw new Error("cannot add an empty message to a session");
    this.#seq += 1;
    const message: Message = Object.freeze({
      seq: this.#seq,
      role,
      content,
      timestamp: this.#now(),
    });
    this.#messages.push(message);
    return message;
  }

  /** Remove all messages. The session id and creation time are kept. Returns how many were removed. */
  clear(): number {
    const removed = this.#messages.length;
    this.#messages = [];
    return removed;
  }

  /** Record a completed request. `usage` is exactly what the provider reported (or undefined). */
  recordRequest(usage?: TokenUsage): void {
    this.#requests += 1;
    if (!usage) return;
    this.#reported += 1;
    this.#last = { ...usage };
    const input = usage.inputTokens ?? 0;
    const output = usage.outputTokens ?? 0;
    this.#totals.inputTokens += input;
    this.#totals.outputTokens += output;
    this.#totals.totalTokens += usage.totalTokens ?? input + output;
  }

  usageSummary(): UsageSummary {
    return { requests: this.#requests, reportedRequests: this.#reported, last: this.#last ? { ...this.#last } : null, totals: { ...this.#totals } };
  }

  counts(): MessageCounts {
    let user = 0;
    let assistant = 0;
    for (const m of this.#messages) {
      if (m.role === "user") user += 1;
      else assistant += 1;
    }
    return { user, assistant, total: user + assistant };
  }
}
