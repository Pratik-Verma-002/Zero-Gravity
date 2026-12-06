import path from "node:path";
import { MemoryError, MEMORY_KINDS, type MemoryEntry, type SessionMeta } from "../memory/memory-types";
import { parseKind } from "../memory/memory-policy";
import { atomicWriteFile } from "../utils/fs";
import { formatDateTime } from "../utils/text";
import { splitArgs } from "./git-commands";
import type { MemoryController } from "./memory-session";
import type { OutputBlock } from "./output";
import type { CommandOutcome, SlashCommand, SlashContext } from "./slash-commands";

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });
const view = (title: string, lines: string[], footer?: string): OutputBlock => ({ kind: "fs-view", title, lines, diff: false, ...(footer ? { footer } : {}) });

export const shortDate = (iso: string): string => formatDateTime(new Date(iso)).slice(0, 16);

export function sessionRow(s: SessionMeta, current: string | null): string {
  return `${s.id === current ? "*" : " "} ${s.id.slice(0, 8)}  ${shortDate(s.lastActivityAt)}  ${String(s.messageCount).padStart(4)} msg  ${s.title}`;
}

export function entryRow(e: MemoryEntry): string {
  return `${e.id}  [${e.kind}]  ${e.text.replace(/\s+/g, " ").slice(0, 90)}${e.text.length > 90 ? "…" : ""}`;
}

function need(ctx: SlashContext): MemoryController | OutputBlock {
  return ctx.memory ?? notice("warn", "Memory and saved sessions are not set up in this session (no zg data folder or project folder).");
}

function fail(err: unknown): CommandOutcome {
  if (err instanceof MemoryError) return { blocks: [notice(err.code === "disabled" || err.code === "wrong-project" ? "warn" : "error", err.hint ? `${err.message} ${err.hint}` : err.message)] };
  return { blocks: [notice("error", "That did not work and nothing was changed.")] };
}

const MEMORY_HELP = [
  "/memory                  Status: is memory on, what is saved, which session is this",
  "/memory list [--global]  Saved notes for this project (or your global preferences)",
  "/memory search <text>    Search saved notes (case-insensitive)",
  "/memory show <id>        Show one note in full",
  "/memory add [--global] [--kind <kind>] <text>   Save a note (secrets are refused)",
  "/memory delete <id> confirm   Remove one note for good",
  "/memory enable | disable Turn persistent memory on or off (saved in your settings)",
  `Kinds: ${MEMORY_KINDS.join(", ")}.  Edit or clear notes with: zg memory edit | zg memory clear`,
];

async function memoryStatus(c: MemoryController): Promise<OutputBlock> {
  const st = await c.memory.status();
  const s = c.memorySettings;
  const lines = [`Persistent memory: ${s.enabled ? "ON" : "off"}${s.enabled ? "" : "  (turn on with /memory enable; nothing is remembered between sessions while off)"}`, `Project memory: ${s.projectMemory ? "allowed" : "off"}   Global preferences: ${s.globalPreferences ? "allowed" : "off"}`];
  for (const x of st) lines.push(x.target === "project" ? `This project: ${x.available ? `${x.count} note(s)` : "no project folder"}` : `Global preferences: ${x.available ? `${x.count} note(s)` : "unavailable"}`);
  for (const x of st) for (const n of x.notes) lines.push(`Note: ${n}`);
  lines.push(`Session: ${c.sessionId.slice(0, 8)}  ${c.saving ? `saved locally (kept ${c.sessionSettings.retentionDays === 0 ? "until you delete it" : `${c.sessionSettings.retentionDays} days`})` : "not being saved"}`);
  return view("MEMORY", lines, "Secrets and credentials are never stored. Details: docs/MEMORY.md");
}

async function memoryCommand(args: string, ctx: SlashContext): Promise<CommandOutcome> {
  const c = need(ctx);
  if (!("memory" in c)) return { blocks: [c] };
  const tokens = splitArgs(args);
  const name = (tokens[0] ?? "status").toLowerCase();
  const rest = tokens.slice(1);
  const global = rest.includes("--global");
  const words = rest.filter((t) => t !== "--global");
  try {
    switch (name) {
      case "status":
        return { blocks: [await memoryStatus(c)] };
      case "help":
        return { blocks: [view("MEMORY COMMANDS", MEMORY_HELP)] };
      case "list": {
        const entries = await c.memory.list(global ? "global" : "project");
        return { blocks: [view(global ? "GLOBAL PREFERENCES" : "PROJECT MEMORY", entries.length === 0 ? ["Nothing is saved here yet."] : entries.map(entryRow), "/memory show <id> shows a note in full")] };
      }
      case "search": {
        const q = words.join(" ");
        if (q === "") return { blocks: [notice("warn", "What should I search for? /memory search <text>")] };
        const hits = await c.memory.search(q);
        return { blocks: [view("MEMORY SEARCH", hits.length === 0 ? [`No saved note contains "${q}".`] : hits.map((h) => `${h.entry.id}  ${h.scope === "global" ? "global " : "project"}  [${h.entry.kind}]  ${h.snippet}`))] };
      }
      case "show": {
        if (!words[0]) return { blocks: [notice("warn", "Which note? /memory show <id>")] };
        const { entry, target } = await c.memory.find(words[0]);
        return { blocks: [view("MEMORY ENTRY", [`Id: ${entry.id}`, `Scope: ${target}`, `Kind: ${entry.kind}`, `Source: ${entry.source}${entry.sessionId ? ` (session ${entry.sessionId.slice(0, 8)})` : ""}`, `Created: ${shortDate(entry.createdAt)}   Updated: ${shortDate(entry.updatedAt)}`, ...(entry.tags.length ? [`Tags: ${entry.tags.join(", ")}`] : []), "", ...entry.text.split("\n")])] };
      }
      case "add": {
        let kind: string | undefined;
        const text: string[] = [];
        for (let i = 0; i < words.length; i++) {
          if (words[i] === "--kind") kind = words[++i];
          else text.push(words[i] as string);
        }
        if (text.length === 0) return { blocks: [notice("warn", "What should be saved? /memory add [--global] [--kind <kind>] <text>")] };
        const e = await c.memory.add(global ? "global" : "project", { text: text.join(" "), kind: parseKind(kind) });
        c.invalidate();
        return { blocks: [notice("info", `Saved ${e.id} (${e.kind}, ${global ? "global" : "this project"}). It will be part of the context from your next message.`)] };
      }
      case "delete": {
        if (!words[0]) return { blocks: [notice("warn", "Which note? /memory delete <id> confirm")] };
        const { entry, target } = await c.memory.find(words[0]);
        if (words[1]?.toLowerCase() !== "confirm") return { blocks: [notice("warn", `This removes note ${entry.id} (${entry.text.slice(0, 60)}) for good. To go ahead: /memory delete ${entry.id} confirm`)] };
        await c.memory.remove(target, entry.id);
        c.invalidate();
        return { blocks: [notice("info", `Removed ${entry.id}.`)] };
      }
      case "enable":
      case "disable": {
        const on = name === "enable";
        const r = await c.setEnabled(on);
        return { blocks: [notice("info", on ? `Persistent memory is ON${r.persisted ? " and saved in your settings" : " for this run only"}. Notes you add are kept on this computer and sent to your AI provider as context. Secrets are never stored.` : `Persistent memory is off${r.persisted ? " and saved in your settings" : " for this run only"}. Existing notes stay on disk (zg memory clear removes them) but are no longer used.`)] };
      }
      default:
        return { blocks: [notice("warn", `Unknown /memory option "${name}". /memory help lists them.`)] };
    }
  } catch (err) {
    return fail(err);
  }
}

const SESSION_HELP = [
  "/session                       This session: id, saving, memory",
  "/sessions | /session list [--all]   Saved sessions (this project, or all)",
  "/session show <id>            Details and summary of a saved session",
  "/session new                  Finish this session and start a fresh one",
  "/session resume <id>          Load an earlier session of this project",
  "/session rename <id> <title>  Change a title",
  "/session summarize            Write a summary of this session now",
  "/session export [id] [json|md]  Save a redacted copy in zg's exports folder",
  "/session delete <id> confirm  Delete a saved session for good",
  "Search: zg sessions search \"text\"   Cleanup: zg sessions cleanup",
];

function busy(ctx: SlashContext): string | null {
  return ctx.agent.activeTask() ? "A task is still open. Finish it (/task status) or cancel it (/task cancel) first, so it is not interrupted." : null;
}

async function sessionCommand(args: string, ctx: SlashContext): Promise<CommandOutcome> {
  const c = need(ctx);
  if (!("memory" in c)) return { blocks: [c] };
  const tokens = splitArgs(args);
  const name = (tokens[0] ?? "").toLowerCase();
  const rest = tokens.slice(1);
  try {
    switch (name) {
      case "":
      case "status":
        return { blocks: [view("SESSION", [`Session: ${c.sessionId}`, `Messages this run: ${ctx.session.counts().total}`, `Saving: ${c.saving ? `on (${c.sessionSettings.retentionDays === 0 ? "kept until you delete it" : `kept ${c.sessionSettings.retentionDays} days`})` : "off (sessions.autoSave) or no project folder"}`, ...(c.resumedFrom ? [`Resumed from: ${c.resumedFrom.slice(0, 8)}`] : []), `Persistent memory: ${c.memorySettings.enabled ? "ON" : "off"}`], "/session help lists the commands")] };
      case "help":
        return { blocks: [view("SESSION COMMANDS", SESSION_HELP)] };
      case "list": {
        const all = rest.includes("--all");
        const { sessions, skipped } = await c.sessions.list(all ? { all: true } : {});
        const lines = sessions.length === 0 ? ["No saved sessions yet."] : sessions.slice(0, 30).map((s) => sessionRow(s, c.sessionId));
        if (skipped > 0) lines.push(`(${skipped} damaged session folder(s) were skipped)`);
        return { blocks: [view(all ? "ALL SAVED SESSIONS" : "SAVED SESSIONS", lines, "/session resume <id> continues one (the first 8 characters are enough)")] };
      }
      case "show": {
        if (!rest[0]) return { blocks: [notice("warn", "Which session? /session show <id>")] };
        const l = await c.sessions.load(rest[0]);
        const m = l.meta;
        return { blocks: [view("SESSION DETAILS", [`Id: ${m.id}`, `Title: ${m.title}`, `Project: ${m.projectPath}`, `Created: ${shortDate(m.createdAt)}   Last activity: ${shortDate(m.lastActivityAt)}`, `Status: ${m.status}   Messages: ${m.messageCount}${m.truncated ? " (saving stopped at the limit)" : ""}`, `Provider / model: ${m.provider ?? "unknown"} / ${m.model ?? "unknown"}`, ...(l.skippedLines ? [`${l.skippedLines} damaged line(s) skipped`] : []), "", ...(l.summary ? ["Summary:", ...l.summary.split("\n")] : ["No summary yet."])])] };
      }
      case "new": {
        const b = busy(ctx);
        if (b) return { blocks: [notice("warn", b)] };
        const r = await c.startNew(ctx.signal);
        return { blocks: [notice("info", `Started a new session ${c.sessionId.slice(0, 8)}. ${r.finalized.summary ? `The previous session ${r.oldId.slice(0, 8)} was saved with a ${r.finalized.summary === "ai" ? "summary" : "plain summary"}.` : "The previous session had nothing to save."} The context is empty again.`)] };
      }
      case "resume": {
        const b = busy(ctx);
        if (b) return { blocks: [notice("warn", b)] };
        if (!rest[0]) return { blocks: [notice("warn", "Which session? /session list shows them; then /session resume <id>")] };
        const r = await c.resume(rest[0], ctx.signal);
        const out: OutputBlock[] = [notice("info", `Resumed "${r.meta.title}" (${r.meta.id.slice(0, 8)}): ${r.restored} message(s) restored${r.archived > 0 ? `, the oldest ${r.archived} are represented by the saved summary` : ""}. Project memory ${c.memorySettings.enabled ? "is applied" : "is off, so none was applied"}. Nothing is sent to your provider until you write a message.`), notice("info", r.providerNote)];
        if (r.skippedLines > 0) out.push(notice("warn", `${r.skippedLines} damaged line(s) in the saved file were skipped, so some messages are missing.`));
        if (r.truncated) out.push(notice("warn", "Saving stopped at the message limit for this session, so the end of the conversation may be missing."));
        out.push(notice("info", "Running tasks and their approvals are not saved, so no task state was restored."));
        if (r.summary) out.push(view("SESSION SUMMARY", r.summary.split("\n")));
        return { blocks: out };
      }
      case "rename": {
        if (rest.length < 2) return { blocks: [notice("warn", 'Usage: /session rename <id> <new title>')] };
        const m = await c.sessions.rename(rest[0] as string, rest.slice(1).join(" "));
        return { blocks: [notice("info", `Renamed ${m.id.slice(0, 8)} to "${m.title}".`)] };
      }
      case "summarize": {
        await c.flush();
        const { messages } = await c.sessions.readMessages(c.sessionId);
        if (messages.length === 0) return { blocks: [notice("info", "Nothing is saved for this session yet, so there is nothing to summarise.")] };
        const { summarise } = await import("../memory/memory-summary");
        const { createSummaryGenerator } = await import("./memory-session");
        const s = await summarise(messages, { generator: ctx.chat.backend ? createSummaryGenerator(() => ctx.chat.backend, ctx.settings.network.requestTimeoutSeconds * 1000) : null, previousSummary: await c.sessions.readSummary(c.sessionId), signal: ctx.signal });
        await c.sessions.setSummary(c.sessionId, s.text);
        return { blocks: [notice("info", s.method === "ai" ? "Summary written by your AI provider and saved." : `A plain summary was saved (${s.reason ?? "no AI"}).`), view("SESSION SUMMARY", s.text.split("\n"))] };
      }
      case "export": {
        let id = rest[0];
        let fmt = rest[1];
        if (id && ["json", "md", "markdown"].includes(id.toLowerCase())) {
          fmt = id;
          id = undefined;
        }
        await c.flush();
        const format = (fmt ?? "md").toLowerCase() === "json" ? "json" : "markdown";
        const target = id ?? c.sessionId;
        const text = await c.sessions.exportSession(target, format);
        const meta = await c.sessions.resolve(target);
        const file = path.join(c.memory.store.layout.exportsDir, `${meta.id.slice(0, 8)}-${new Date().toISOString().replace(/[:.]/g, "-")}.${format === "json" ? "json" : "md"}`);
        await atomicWriteFile(file, text);
        return { blocks: [notice("info", `Exported ${meta.id.slice(0, 8)} as ${format === "json" ? "JSON" : "Markdown"} to ${file}. Sensitive-looking text was redacted; read it before sharing. For another location use: zg sessions export ${meta.id.slice(0, 8)} --output <file>`)] };
      }
      case "delete": {
        if (!rest[0]) return { blocks: [notice("warn", "Which session? /session delete <id> confirm")] };
        const meta = await c.sessions.resolve(rest[0]);
        if (meta.id === c.sessionId) return { blocks: [notice("warn", "That is the session you are in. Start a new one first: /session new")] };
        if (c.sessionSettings.confirmBeforeDelete && rest[1]?.toLowerCase() !== "confirm") return { blocks: [notice("warn", `This deletes "${meta.title}" (${meta.messageCount} messages) for good. To go ahead: /session delete ${meta.id.slice(0, 8)} confirm`)] };
        await c.sessions.delete(meta.id);
        return { blocks: [notice("info", `Deleted session ${meta.id.slice(0, 8)}.`)] };
      }
      default:
        return { blocks: [notice("warn", `Unknown /session option "${name}". /session help lists them.`)] };
    }
  } catch (err) {
    return fail(err);
  }
}

export const memoryCommands: SlashCommand[] = [
  { name: "memory", summary: "Persistent memory: status, list, search, add, enable, disable (/memory help)", run: (args, ctx) => memoryCommand(args, ctx) },
  { name: "sessions", summary: "List saved sessions", run: (args, ctx) => sessionCommand(`list ${args}`, ctx) },
  { name: "session", summary: "This session, or new/resume/rename/export/delete a saved one (/session help)", run: (args, ctx) => sessionCommand(args, ctx) },
];
