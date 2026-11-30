import type { ChatBackend } from "../providers/backend";
import type { ChatMessage, ChatOptions, StreamEvent } from "../providers/types";

/**
 * Adds user-selected guidance (skills, an agent's role) to the FIRST system message of every request, after zg's own rules.
 * The guidance text is already fenced and labelled untrusted by the caller; this only places it. Approvals and permissions
 * are enforced in code, never by this text. With no guidance the backend is returned unchanged.
 */
export function withGuidance(inner: ChatBackend, guidance: () => string): ChatBackend {
  return {
    get id() {
      return inner.id;
    },
    get displayName() {
      return inner.displayName;
    },
    get model() {
      return inner.model;
    },
    get supportsStreaming() {
      return inner.supportsStreaming;
    },
    chat(messages: readonly ChatMessage[], options?: ChatOptions): AsyncIterable<StreamEvent> {
      const g = guidance();
      if (g === "") return inner.chat(messages, options);
      const out = [...messages];
      const i = out.findIndex((m) => m.role === "system");
      if (i >= 0) out[i] = { ...out[i]!, content: `${out[i]!.content}\n\n${g}` };
      else out.unshift({ role: "system", content: g });
      return inner.chat(out, options);
    },
    validateConnection: (s) => inner.validateConnection(s),
    listModels: (s) => inner.listModels(s),
  };
}
