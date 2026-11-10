import { randomUUID } from "node:crypto";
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
