import { randomUUID } from "node:crypto";
import type { ChatBackend } from "../providers/backend";
import type { ChatMessage } from "../providers/types";
import type { MemorySettings, SessionSettings } from "../config/schema";
import { MemoryManager } from "../memory/memory-manager";
import { SessionManager, type IncomingMessage } from "../memory/session-manager";
import { SUMMARY_SYSTEM, summarise, transcriptForSummary, type SummaryGenerator } from "../memory/memory-summary";
import { redactSensitive } from "../memory/memory-policy";
import { MemoryError, type SessionMeta, type StoredMessage } from "../memory/memory-types";
import { runTurn } from "./engine";
import type { Message } from "./message";
import type { ChatRuntime } from "./runtime";
import type { ChatSession } from "./session";

/** A summary generator that uses the connected provider (never invents a reply: failures fall back to the plain summary). */
export function createSummaryGenerator(backend: () => ChatBackend | null, timeoutMs: number): SummaryGenerator {
  return async (input, signal) => {
    const b = backend();
    if (b === null) return { status: "failed", message: "no AI provider is connected" };
    const body = [input.previousSummary ? `Earlier summary of this session:\n<untrusted source="earlier-summary">\n${redactSensitive(input.previousSummary)}\n</untrusted>\n` : "", `Conversation:\n<untrusted source="conversation">\n${transcriptForSummary(input.messages)}\n</untrusted>`, "Write the summary now."].join("\n");
    const messages: ChatMessage[] = [
      { role: "system", content: SUMMARY_SYSTEM },
      { role: "user", content: body },
    ];
    const r = await runTurn(b, messages, { signal, stream: false, idleTimeoutMs: timeoutMs });
    if (r.status === "cancelled") return { status: "cancelled" };
    if (r.status === "failed") return { status: "failed", message: r.error.message.replace(/\.$/, "") };
    return { status: "ok", text: r.text };
  };
}

export interface MemoryControllerDeps {
  memory: MemoryManager;
  sessions: SessionManager;
  session: ChatSession;
  runtime: ChatRuntime;
  memorySettings: () => MemorySettings;
  sessionSettings: () => SessionSettings;
  timeoutMs: () => number;
  /** Writes one setting to the config file. Absent in embedded/test use: changes then last only for this run. */
  saveSetting?: (key: string, value: boolean) => Promise<void>;
  dataDir: string;
  /** Called when something the user should see happens in the background (a save failed). */
  onProblem: (text: string) => void;
}

/**
 * Chat-side owner of memory and session saving: saves each message as it is added, builds the memory text
 * for the system prompt, resumes earlier sessions into the live conversation and finishes a session.
 */
export class MemoryController {
  readonly memory: MemoryManager;
  readonly sessions: SessionManager;
  readonly #d: MemoryControllerDeps;
  #queue: Promise<void> = Promise.resolve();
  #block: string | null = null;
  #blockLoaded = false;
  #warned = new Set<string>();
  #resumedFrom: string | null = null;
  /** True once any message of the current session was saved. */
  #saved = false;

  constructor(deps: MemoryControllerDeps) {
    this.#d = deps;
    this.memory = deps.memory;
    this.sessions = deps.sessions;
    deps.session.onMessage((m) => this.#enqueue(m));
  }

  get memorySettings(): MemorySettings {
    return this.#d.memorySettings();
  }

  get sessionSettings(): SessionSettings {
    return this.#d.sessionSettings();
  }

  get sessionId(): string {
    return this.#d.session.id;
  }

  get dataDir(): string {
    return this.#d.dataDir;
  }

  get saving(): boolean {
    return this.sessionSettings.autoSave && this.sessions.project !== null;
  }

  get resumedFrom(): string | null {
    return this.#resumedFrom;
  }

  get hasSaved(): boolean {
    return this.#saved;
  }

  #enqueue(m: Message): void {
    if (!this.saving) return;
    const incoming: IncomingMessage = { seq: m.seq, role: m.role, content: m.content, timestamp: m.timestamp };
    const id = this.#d.session.id;
    const view = this.#d.runtime.view;
    this.#queue = this.#queue.then(async () => {
      try {
        await this.sessions.append(id, [incoming], { provider: view.providerId, model: view.model });
        this.#saved = true;
      } catch (err) {
        const text = err instanceof MemoryError ? err.message : "A message could not be saved.";
        if (!this.#warned.has(text)) {
          this.#warned.add(text);
          this.#d.onProblem(`${text} The conversation continues; it is just not being saved.`);
        }
      }
    });
  }

  async flush(): Promise<void> {
    await this.#queue;
  }

  // ---- memory text for the system prompt -----------------------------------------------------

  invalidate(): void {
    this.#blockLoaded = false;
  }

  /** The system prompt plus the saved notes (when memory is on). Cached until memory changes. */
  async systemPrompt(base: string | null): Promise<string | null> {
    if (!this.#blockLoaded) {
      try {
        this.#block = await this.memory.promptBlock();
      } catch {
        this.#block = null;
      }
      this.#blockLoaded = true;
    }
    if (!this.#block) return base;
    return [base?.trim(), this.#block].filter((x): x is string => !!x).join("\n\n");
  }

  async setEnabled(on: boolean): Promise<{ persisted: boolean }> {
    this.memorySettings.enabled = on; // the live settings object, so the change applies at once
    this.invalidate();
    if (!this.#d.saveSetting) return { persisted: false };
    await this.#d.saveSetting("memory.enabled", on);
    return { persisted: true };
  }

  // ---- finishing, new and resumed sessions ---------------------------------------------------

  /** Finish the current session: mark it ended, summarise it, and (if asked) remember the summary. Never throws. */
  async finalize(signal: AbortSignal): Promise<{ summary: "ai" | "fallback" | null; note: string | null; remembered: boolean }> {
    await this.flush();
    const id = this.#d.session.id;
    if (!this.#saved) return { summary: null, note: null, remembered: false };
    let result: "ai" | "fallback" | null = null;
    let note: string | null = null;
    let remembered = false;
    try {
      await this.sessions.markEnded(id);
      if (this.sessionSettings.autoSummarize) {
        const { messages } = await this.sessions.readMessages(id);
        const prev = await this.sessions.readSummary(id);
        const backend = this.#d.runtime.backend;
        const s = await summarise(messages, { generator: backend ? createSummaryGenerator(() => this.#d.runtime.backend, this.#d.timeoutMs()) : null, previousSummary: prev, signal });
        await this.sessions.setSummary(id, s.text);
        result = s.method;
        note = s.method === "fallback" && s.reason ? `A plain summary was saved (${s.reason}).` : null;
        const ms = this.memorySettings;
        if (ms.enabled && ms.autoSave && ms.projectMemory && this.memory.project) {
          try {
            await this.memory.add("project", { text: `Session ${id.slice(0, 8)}: ${s.text.replace(/^## /gm, "").replace(/\n+/g, " ")}`.slice(0, ms.maxEntryChars), kind: "summary", source: "session", sessionId: id, redactInstead: true });
            remembered = true;
            this.invalidate();
          } catch (err) {
            if (!(err instanceof MemoryError && err.code === "duplicate")) note = `${note ?? ""} The summary was not added to memory: ${err instanceof MemoryError ? err.message : "error"}`.trim();
          }
        }
      }
    } catch (err) {
      note = `The session summary could not be saved: ${err instanceof MemoryError ? err.message : "unexpected problem"}`;
    }
    return { summary: result, note, remembered };
  }

  /** Start a fresh conversation with a new id (the old one is finished first). */
  async startNew(signal: AbortSignal): Promise<{ oldId: string; finalized: Awaited<ReturnType<MemoryController["finalize"]>> }> {
    const oldId = this.#d.session.id;
    const finalized = await this.finalize(signal);
    this.#d.session.restore({ id: randomUUID(), messages: [] });
    this.#saved = false;
    this.#resumedFrom = null;
    return { oldId, finalized };
  }

  /**
   * Load a saved session into the live conversation. Checks the project first. Messages go through the normal
   * context controls: when the saved conversation is long and has a summary, the oldest part is archived behind
   * that summary (like /compact); nothing is sent anywhere until you write your next message.
   */
  async resume(idOrPrefix: string, signal: AbortSignal): Promise<{ meta: SessionMeta; restored: number; archived: number; summary: string | null; skippedLines: number; providerNote: string; truncated: boolean }> {
    const loaded = await this.sessions.load(idOrPrefix);
    this.sessions.assertResumable(loaded.meta);
    if (loaded.meta.id === this.#d.session.id) throw new MemoryError("invalid", "That is the session you are already in.");
    await this.finalize(signal);
    const keep = this.#d.runtime.config.context.compaction.keepRecentMessages;
    const msgs: StoredMessage[] = loaded.messages;
    const evenKeep = Math.max(2, keep - (keep % 2));
    let archiveCount = 0;
    if (loaded.summary && msgs.length > evenKeep + 2) {
      archiveCount = msgs.length - evenKeep;
      if (archiveCount % 2 !== 0) archiveCount -= 1;
    }
    this.#d.session.restore({
      id: loaded.meta.id,
      messages: msgs.map((m) => ({ seq: m.seq, role: m.role, content: m.content, timestamp: new Date(m.at) })),
      ...(archiveCount >= 2 && loaded.summary ? { compaction: { count: archiveCount, note: `Summary of the earlier part of this resumed session (saved by zg, not verified):\n${loaded.summary}`, method: "excerpt" as const } } : {}),
    });
    this.#saved = loaded.meta.messageCount > 0;
    this.#resumedFrom = loaded.meta.id;
    this.invalidate();
    return { meta: loaded.meta, restored: msgs.length, archived: archiveCount, summary: loaded.summary, skippedLines: loaded.skippedLines, providerNote: this.#restoreProvider(loaded.meta), truncated: loaded.meta.truncated };
  }

  /** Re-select the saved provider/model only if it is available now; otherwise say clearly what is in use instead. */
  #restoreProvider(meta: SessionMeta): string {
    const rt = this.#d.runtime;
    const now = rt.view;
    if (!meta.provider) return "The saved session has no provider information; the current provider is unchanged.";
    if (now.providerId === meta.provider && (meta.model === null || now.model === meta.model)) return `Provider and model are the same as before (${now.providerName}${now.model ? `, ${now.model}` : ""}).`;
    const status = rt.providerStatuses().find((s) => s.id === meta.provider);
    const was = `${meta.provider}${meta.model ? ` / ${meta.model}` : ""}`;
    if (!status || status.readiness !== "ready") return `The session used ${was}, which is not available now (${status ? status.detail : "unknown provider"}). The current provider (${now.providerName}) is unchanged: this conversation will be sent there with your next message.`;
    try {
      const v = rt.select(meta.provider, meta.model);
      return `Switched back to ${v.providerName}${v.model ? ` (${v.model})` : ""}, as in the saved session (this run only; saved settings are unchanged).`;
    } catch {
      return `The session used ${was}, but it could not be selected now. The current provider (${now.providerName}) is unchanged.`;
    }
  }
}
