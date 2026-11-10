export type MessageRole = "user" | "assistant";

export interface Message {
  /** 1-based, strictly increasing within a session. Never reused, even after /clear. */
  readonly seq: number;
  readonly role: MessageRole;
  readonly content: string;
  readonly timestamp: Date;
}
