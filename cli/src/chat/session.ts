import { randomUUID } from "node:crypto";
import type { TokenUsage } from "../providers/types";
import type { CompactionMethod } from "../context/compaction";
import type { Message, MessageRole } from "./message";

/** What replaced older messages after /compact. The removed messages stay in `archive`. */
export interface CompactionState {
  /** Labelled text sent as part of the system message in place of the compacted messages. */
  note: string;
  methods: readonly CompactionMethod[];
  compactions: number;
  compactedMessages: number;
  lastAt: Date;
}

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
  /** zg's own pre-request ESTIMATE of prompt size. Never mixed into the provider-reported numbers above. */
  estimatedInput: { requests: number; last: number | null; total: number };
}

/**
 * In-memory conversation state for one `zg` run.
 * Nothing is persisted: persistence and resume belong to a later phase.
 */
export class ChatSession {
  #id: string;
  readonly createdAt: Date;
  readonly #now: () => Date;
  #messages: Message[] = [];
  #seq = 0;
  #requests = 0;
  #reported = 0;
  #last: TokenUsage | null = null;
  #totals = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  #estimated = { requests: 0, last: null as number | null, total: 0 };
  #listeners: ((m: Message) => void)[] = [];
  #archive: Message[] = [];
  #compaction: CompactionState | null = null;

  constructor(options: SessionOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#id = options.id ?? randomUUID();
    this.createdAt = this.#now();
  }

  get id(): string {
    return this.#id;
  }

  /** Called after every message added with add(). Used to save the session; a listener's failure never breaks the chat. */
  onMessage(listener: (m: Message) => void): void {
    this.#listeners.push(listener);
  }

  /**
   * Replace this conversation with an earlier one (resume) or an empty one (new session). Listeners are NOT
   * called for restored messages: they are already saved. `compaction` puts the oldest `count` restored messages
   * into the archive behind a note, exactly like /compact does.
   */
  restore(input: { id: string; messages: readonly { seq: number; role: MessageRole; content: string; timestamp: Date }[]; compaction?: { count: number; note: string; method: CompactionMethod } }): void {
    this.#id = input.id;
    this.#messages = input.messages.map((m) => Object.freeze({ seq: m.seq, role: m.role, content: m.content, timestamp: m.timestamp }));
    this.#seq = input.messages.reduce((n, m) => Math.max(n, m.seq), 0);
    this.#archive = [];
    this.#compaction = null;
    const c = input.compaction;
    if (c && c.count >= 2 && c.count % 2 === 0 && c.count <= this.#messages.length - 2) this.applyCompaction(c.count, { method: c.method, note: c.note });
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
    for (const l of this.#listeners) {
      try {
        l(message);
      } catch {
        /* saving must never break the conversation */
      }
    }
    return message;
  }

  /** Messages removed from the active conversation by compaction. Kept so nothing is silently lost. */
  get archive(): readonly Message[] {
    return [...this.#archive];
  }

  get compaction(): CompactionState | null {
    return this.#compaction ? { ...this.#compaction, methods: [...this.#compaction.methods] } : null;
  }

  /**
   * Replace the oldest `count` messages with a compaction note. The removed messages move to the
   * archive (they stop being sent, but are not deleted). `count` must be a whole number of turns.
   */
  applyCompaction(count: number, result: { method: CompactionMethod; note: string }): void {
    if (!Number.isInteger(count) || count < 2 || count % 2 !== 0 || count > this.#messages.length - 2) {
      throw new Error("invalid compaction range");
    }
    this.#archive.push(...this.#messages.splice(0, count));
    const prev = this.#compaction;
    this.#compaction = {
      note: result.note,
      methods: prev?.methods.includes(result.method) ? prev.methods : [...(prev?.methods ?? []), result.method],
      compactions: (prev?.compactions ?? 0) + 1,
      compactedMessages: (prev?.compactedMessages ?? 0) + count,
      lastAt: this.#now(),
    };
  }

  /** Remove all messages, the compaction note and the archive. The id and creation time are kept. Returns how many active messages were removed. */
  clear(): number {
    const removed = this.#messages.length;
    this.#messages = [];
    this.#archive = [];
    this.#compaction = null;
    return removed;
  }

  /**
   * Record a completed request. `usage` is exactly what the provider reported (or undefined);
   * `estimatedInput` is zg's own estimate of the prompt and is stored separately.
   */
  recordRequest(usage?: TokenUsage, estimatedInput?: number): void {
    this.#requests += 1;
    if (estimatedInput !== undefined) {
      this.#estimated.requests += 1;
      this.#estimated.last = estimatedInput;
      this.#estimated.total += estimatedInput;
    }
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
    return { requests: this.#requests, reportedRequests: this.#reported, last: this.#last ? { ...this.#last } : null, totals: { ...this.#totals }, estimatedInput: { ...this.#estimated } };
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
