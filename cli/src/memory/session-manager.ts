import { readdir, readFile, rm, stat } from "node:fs/promises";
import type { SessionSettings } from "../config/schema";
import type { OsFamily } from "../platform/detect";
import { atomicWriteFile } from "../utils/fs";
import type { ProjectIdentity } from "./memory-manager";
import { migrateSessionMeta } from "./memory-migration";
import { cleanText, redactSensitive } from "./memory-policy";
import { matchMessage, matchSessionMeta, type SearchFilters, type SessionHit } from "./memory-search";
import { projectIdFor, type MemoryStore } from "./memory-store";
import { FORMAT_VERSION, MemoryError, SessionExportSchema, StoredMessageSchema, type SessionExport, type SessionMeta, type StoredMessage } from "./memory-types";

const MAX_MESSAGE_FILE_BYTES = 64 * 1024 * 1024;
const MAX_SUMMARY_BYTES = 100_000;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export interface SessionManagerDeps {
  store: MemoryStore;
  settings: () => SessionSettings;
  /** The project zg is working in (null: no project folder, so nothing can be saved or resumed). */
  project: ProjectIdentity | null;
  os: OsFamily;
  now?: () => Date;
}

export interface IncomingMessage {
  seq: number;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
}

export interface LoadedSession {
  meta: SessionMeta;
  messages: StoredMessage[];
  summary: string | null;
  /** Lines of messages.jsonl that could not be read and were skipped. */
  skippedLines: number;
}

export function titleFrom(text: string): string {
  const first = redactSensitive(cleanText(text)).split("\n").find((l) => l.trim() !== "") ?? "";
  const flat = first.replace(/\s+/g, " ").trim();
  if (flat === "") return "New session";
  return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat;
}

export class SessionManager {
  readonly #d: SessionManagerDeps;
  readonly #now: () => Date;

  constructor(deps: SessionManagerDeps) {
    this.#d = deps;
    this.#now = deps.now ?? (() => new Date());
  }

  get settings(): SessionSettings {
    return this.#d.settings();
  }

  get project(): ProjectIdentity | null {
    return this.#d.project;
  }

  #checkId(id: string): string {
    if (!ID_RE.test(id)) throw new MemoryError("invalid", `"${id.slice(0, 40)}" is not a session id.`, "Ids look like 3fa91c20-… (zg sessions list shows them; the first 8 characters are enough).");
    return id;
  }

  // ---- reading -------------------------------------------------------------------------------

  async #readMeta(id: string): Promise<SessionMeta | null> {
    const r = await this.#d.store.readJson(this.#d.store.layout.sessionFile(id, "metadata.json"));
    if (r.state !== "ok") return null;
    try {
      return migrateSessionMeta(r.value, (p) => p).value;
    } catch {
      return null;
    }
  }

  /** Every readable session (all projects). Damaged ones are counted, not shown, and never crash a listing. */
  async #all(): Promise<{ sessions: SessionMeta[]; skipped: number }> {
    let names: string[] = [];
    try {
      names = (await readdir(this.#d.store.layout.sessionsDir, { withFileTypes: true })).filter((e) => e.isDirectory() && ID_RE.test(e.name)).map((e) => e.name);
    } catch {
      return { sessions: [], skipped: 0 };
    }
    const sessions: SessionMeta[] = [];
    let skipped = 0;
    for (const n of names) {
      const m = await this.#readMeta(n);
      if (m && m.id === n) sessions.push(m);
      else skipped += 1;
    }
    sessions.sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1));
    return { sessions, skipped };
  }

  async list(opts: { all?: boolean } = {}): Promise<{ sessions: SessionMeta[]; skipped: number }> {
    const r = await this.#all();
    if (opts.all || !this.#d.project) return r;
    const pid = this.#d.project.id;
    return { sessions: r.sessions.filter((s) => s.projectId === pid), skipped: r.skipped };
  }

  /** Resolve a full id or a unique prefix (at least 4 characters) among all sessions. */
  async resolve(idOrPrefix: string): Promise<SessionMeta> {
    const p = idOrPrefix.trim();
    if (!/^[A-Za-z0-9-]{4,64}$/.test(p)) throw new MemoryError("invalid", `"${p.slice(0, 40)}" is not a session id.`, "zg sessions list shows the ids; the first 8 characters are enough.");
    const { sessions } = await this.#all();
    const lower = p.toLowerCase();
    const exact = sessions.find((s) => s.id.toLowerCase() === lower);
    if (exact) return exact;
    const hits = sessions.filter((s) => s.id.toLowerCase().startsWith(lower));
    if (hits.length === 0) throw new MemoryError("not-found", `No saved session starts with "${p}".`, "zg sessions list --all shows every saved session.");
    if (hits.length > 1) throw new MemoryError("ambiguous", `More than one session starts with "${p}": ${hits.slice(0, 5).map((h) => h.id.slice(0, 12)).join(", ")}.`, "Use more characters.");
    return hits[0] as SessionMeta;
  }

  async readMessages(id: string): Promise<{ messages: StoredMessage[]; skipped: number }> {
    const file = this.#d.store.layout.sessionFile(this.#checkId(id), "messages.jsonl");
    let text: string;
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_MESSAGE_FILE_BYTES) return { messages: [], skipped: 1 };
      text = await readFile(file, "utf8");
    } catch {
      return { messages: [], skipped: 0 };
    }
    const messages: StoredMessage[] = [];
    let skipped = 0;
    let lastSeq = 0;
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        const p = StoredMessageSchema.safeParse(JSON.parse(line));
        if (p.success && p.data.seq > lastSeq) {
          messages.push(p.data);
          lastSeq = p.data.seq;
        } else skipped += 1;
      } catch {
        skipped += 1;
      }
    }
    return { messages, skipped };
  }

  async readSummary(id: string): Promise<string | null> {
    try {
      const file = this.#d.store.layout.sessionFile(this.#checkId(id), "summary.md");
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_SUMMARY_BYTES) return null;
      const t = await readFile(file, "utf8");
      return t.trim() === "" ? null : t;
    } catch {
      return null;
    }
  }

  async load(idOrPrefix: string): Promise<LoadedSession> {
    const meta = await this.resolve(idOrPrefix);
    const { messages, skipped } = await this.readMessages(meta.id);
    return { meta, messages, summary: await this.readSummary(meta.id), skippedLines: skipped };
  }

  // ---- writing -------------------------------------------------------------------------------

  async #writeMeta(meta: SessionMeta): Promise<void> {
    await this.#d.store.writeJson(this.#d.store.layout.sessionFile(meta.id, "metadata.json"), meta);
  }

  /**
   * Save messages of a running session. The session is created on its first message (empty sessions are never
   * written). Text is redacted before it touches the disk. Returns the updated metadata.
   */
  async append(id: string, messages: readonly IncomingMessage[], info: { provider: string | null; model: string | null }): Promise<SessionMeta> {
    this.#checkId(id);
    const project = this.#d.project;
    if (!project) throw new MemoryError("invalid", "There is no project folder, so the session was not saved.");
    const layout = this.#d.store.layout;
    let meta = await this.#readMeta(id);
    if (meta && meta.projectId !== project.id) throw new MemoryError("wrong-project", "That session belongs to a different project and was not changed.");
    if (!meta) {
      const { sessions } = await this.#all();
      if (sessions.length >= this.settings.maxSessions) throw new MemoryError("limit", `Saved sessions are at the limit (${this.settings.maxSessions}, sessions.maxSessions), so this session was not saved.`, "Delete old sessions: zg sessions cleanup");
      await this.#d.store.ensure(layout.sessionDir(id));
      const first = messages.find((m) => m.role === "user");
      const now = this.#now().toISOString();
      meta = { version: FORMAT_VERSION, id, title: first ? titleFrom(first.content) : "New session", titleSource: "auto", projectId: project.id, projectPath: project.path, createdAt: now, lastActivityAt: now, status: "active", provider: info.provider, model: info.model, messageCount: 0, truncated: false, summaryAt: null, contextRefs: [], origin: "chat" };
    }
    const room = Math.max(0, this.settings.maxMessages - meta.messageCount);
    const take = messages.slice(0, room);
    const lines = take.map((m) => JSON.stringify({ seq: m.seq, role: m.role, content: redactSensitive(cleanText(m.content)) || "[empty]", at: m.timestamp.toISOString() })).join("\n");
    if (lines !== "") await this.#d.store.appendLines(layout.sessionFile(id, "messages.jsonl"), `${lines}\n`);
    const next: SessionMeta = { ...meta, status: "active", lastActivityAt: this.#now().toISOString(), messageCount: meta.messageCount + take.length, provider: info.provider ?? meta.provider, model: info.model ?? meta.model, truncated: meta.truncated || take.length < messages.length };
    await this.#writeMeta(next);
    return next;
  }

  async markEnded(id: string, status: "ended" | "summarized" = "ended"): Promise<void> {
    const meta = await this.#readMeta(this.#checkId(id));
    if (!meta) return;
    await this.#writeMeta({ ...meta, status, lastActivityAt: meta.lastActivityAt });
  }

  async setSummary(id: string, text: string): Promise<void> {
    const meta = await this.#readMeta(this.#checkId(id));
    if (!meta) throw new MemoryError("not-found", "That session is not saved.");
    await atomicWriteFile(this.#d.store.layout.sessionFile(id, "summary.md"), `${redactSensitive(text).trim()}\n`);
    await this.#writeMeta({ ...meta, status: "summarized", summaryAt: this.#now().toISOString() });
  }

  async rename(idOrPrefix: string, title: string): Promise<SessionMeta> {
    const t = cleanText(title).replace(/\s+/g, " ");
    if (t === "" || t.length > 200) throw new MemoryError("invalid", "A title must be 1 to 200 characters.");
    const meta = await this.resolve(idOrPrefix);
    const next: SessionMeta = { ...meta, title: redactSensitive(t), titleSource: "user" };
    await this.#writeMeta(next);
    return next;
  }

  /** Delete one saved session and everything stored for it. The caller must already have confirmed. */
  async delete(idOrPrefix: string): Promise<SessionMeta> {
    const meta = await this.resolve(idOrPrefix);
    await rm(this.#d.store.layout.sessionDir(meta.id), { recursive: true, force: true });
    return meta;
  }

  // ---- retention -----------------------------------------------------------------------------

  /** Sessions older than the retention period (never the one in use). Deletes nothing: the caller confirms and calls delete(). */
  async cleanupCandidates(keepId?: string): Promise<{ candidates: SessionMeta[]; retentionDays: number }> {
    const days = this.settings.retentionDays;
    if (days === 0) return { candidates: [], retentionDays: 0 };
    const cutoff = new Date(this.#now().getTime() - days * 86_400_000).toISOString();
    const { sessions } = await this.#all();
    return { candidates: sessions.filter((s) => s.lastActivityAt < cutoff && s.id !== keepId), retentionDays: days };
  }

  // ---- resume --------------------------------------------------------------------------------

  /** A session may only be resumed in the project it belongs to. */
  assertResumable(meta: SessionMeta): void {
    const project = this.#d.project;
    if (!project) throw new MemoryError("wrong-project", "There is no project folder here, so a session cannot be resumed.", "Start zg inside the project the session belongs to.");
    if (meta.projectId !== project.id) throw new MemoryError("wrong-project", `That session belongs to a different project (${meta.projectPath}) and was not loaded.`, `Start zg in that folder, or use zg sessions show ${meta.id.slice(0, 8)} to read it.`);
  }

  // ---- search --------------------------------------------------------------------------------

  async search(query: string, filters: SearchFilters & { all?: boolean } = {}): Promise<SessionHit[]> {
    const q = query.trim();
    if (q === "") return [];
    const { sessions } = await this.list(filters.all ? { all: true } : {});
    const limit = filters.limit ?? 50;
    const hits: SessionHit[] = [];
    for (const s of sessions) {
      if (hits.length >= limit) break;
      const summary = await this.readSummary(s.id);
      const head = matchSessionMeta(s, summary, q, filters);
      hits.push(...head);
      if (filters.sessionId && s.id !== filters.sessionId) continue;
      const { messages } = await this.readMessages(s.id);
      let n = 0;
      for (const m of messages) {
        if (n >= 3 || hits.length >= limit) break;
        if (filters.since && m.at < filters.since) continue;
        const h = matchMessage(s, m, q, filters);
        if (h) {
          hits.push(h);
          n += 1;
        }
      }
    }
    return hits;
  }

  // ---- export / import -----------------------------------------------------------------------

  async exportSession(idOrPrefix: string, format: "json" | "markdown"): Promise<string> {
    const { meta, messages, summary } = await this.load(idOrPrefix);
    const clean = messages.map((m) => ({ ...m, content: redactSensitive(m.content) || "[empty]" }));
    const safeMeta: SessionMeta = { ...meta, title: redactSensitive(meta.title) };
    const sum = summary === null ? null : redactSensitive(summary);
    if (format === "json") {
      const doc: SessionExport = { format: "zg-session-export", version: FORMAT_VERSION, exportedAt: this.#now().toISOString(), redacted: true, session: safeMeta, summary: sum, messages: clean };
      return `${JSON.stringify(doc, null, 2)}\n`;
    }
    const out = [`# ${safeMeta.title}`, "", `- Session: ${meta.id}`, `- Project: ${meta.projectPath}`, `- Created: ${meta.createdAt}`, `- Last activity: ${meta.lastActivityAt}`, `- Provider / model: ${meta.provider ?? "unknown"} / ${meta.model ?? "unknown"}`, `- Messages: ${clean.length}`, "- Sensitive-looking text was redacted. This is not a guarantee: read it before sharing.", ""];
    if (sum) out.push("## Summary", "", sum.trim(), "");
    out.push("## Conversation", "");
    for (const m of clean) out.push(`### ${m.seq}. ${m.role === "user" ? "You" : "Assistant"} (${m.at})`, "", m.content, "");
    return `${out.join("\n")}\n`;
  }

  /** Validate an export and save it as a session. An existing session with the same id is kept unless `overwrite` is set. */
  async importSession(text: string, opts: { overwrite?: boolean } = {}): Promise<SessionMeta> {
    if (text.length > 16 * 1024 * 1024) throw new MemoryError("invalid", "That file is too large to import (16 MB limit).");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new MemoryError("invalid", "That file is not valid JSON, so nothing was imported.");
    }
    const p = SessionExportSchema.safeParse(raw);
    if (!p.success) throw new MemoryError("invalid", `That file is not a ZERO GRAVITY session export (${p.error.issues[0]?.path.join(".") || "root"}: ${p.error.issues[0]?.message ?? "invalid"}). Nothing was imported.`);
    const doc = p.data;
    let last = 0;
    for (const m of doc.messages) {
      if (m.seq <= last) throw new MemoryError("invalid", "The messages are not in order, so nothing was imported.");
      last = m.seq;
    }
    if (doc.messages.length > this.settings.maxMessages) throw new MemoryError("limit", `The export has more messages than sessions.maxMessages (${this.settings.maxMessages}).`);
    const existing = await this.#readMeta(doc.session.id);
    if (existing && !opts.overwrite) throw new MemoryError("exists", `A session with id ${doc.session.id.slice(0, 8)} already exists. It was not changed.`, "Add --force to replace it.");
    const id = projectIdFor(doc.session.projectPath, this.#d.os);
    const proj = await id;
    const meta: SessionMeta = { ...doc.session, title: redactSensitive(doc.session.title), projectId: proj.id, projectPath: proj.path, messageCount: doc.messages.length, status: "ended", origin: "import" };
    const layout = this.#d.store.layout;
    await this.#d.store.ensure(layout.sessionDir(meta.id));
    const lines = doc.messages.map((m) => JSON.stringify({ ...m, content: redactSensitive(cleanText(m.content)) || "[empty]" })).join("\n");
    await atomicWriteFile(layout.sessionFile(meta.id, "messages.jsonl"), lines === "" ? "" : `${lines}\n`);
    if (doc.summary) await atomicWriteFile(layout.sessionFile(meta.id, "summary.md"), `${redactSensitive(doc.summary).trim()}\n`);
    else await rm(layout.sessionFile(meta.id, "summary.md"), { force: true });
    await this.#writeMeta(meta);
    return meta;
  }
}
