import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { sessionRow, shortDate } from "../../chat/memory-commands";
import { redactSensitive } from "../../memory/memory-policy";
import { atomicWriteFile } from "../../utils/fs";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";
import { launchChat } from "./chat";
import { confirm, guard, openMemoryEnv } from "../memory-context";

export function registerSessions(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const cmd = program.command("sessions").description("Saved chat sessions: list, resume, search, export, delete");

  const list = async (o: { all?: boolean; json?: boolean }): Promise<void> => {
    const env = await openMemoryEnv(ctx);
    const { sessions, skipped } = await guard(() => env.sessions.list(o.all ? { all: true } : {}));
    if (o.json) return say(JSON.stringify(sessions, null, 2));
    if (sessions.length === 0) say(o.all ? "No saved sessions." : `No saved sessions for ${env.project ? env.project.path : "this folder"}. (zg sessions list --all shows every project.)`);
    for (const s of sessions) say(`${sessionRow(s, null)}${o.all ? `   ${s.projectPath}` : ""}`);
    if (skipped > 0) say(`(${skipped} damaged session folder(s) were skipped)`);
    if (sessions.length > 0) say(`Retention: ${env.config.sessions.retentionDays === 0 ? "kept until you delete them" : `${env.config.sessions.retentionDays} days (zg sessions cleanup)`}. Resume: zg sessions resume <id>`);
  };
  cmd.action(() => list({}));
  cmd.command("list").description("List saved sessions of this project").option("--all", "include sessions of every project").option("--json", "machine-readable output").action(list);

  cmd
    .command("show <id>")
    .description("Show a session's details and summary")
    .option("--json", "machine-readable output")
    .action(async (id: string, o: { json?: boolean }) => {
      const env = await openMemoryEnv(ctx);
      const l = await guard(() => env.sessions.load(id));
      if (o.json) return say(JSON.stringify({ ...l.meta, summary: l.summary, damagedLines: l.skippedLines }, null, 2));
      const m = l.meta;
      say(`Id: ${m.id}\nTitle: ${m.title}\nProject: ${m.projectPath}${env.project?.id === m.projectId ? "" : "   (not the current project)"}\nCreated: ${shortDate(m.createdAt)}\nLast activity: ${shortDate(m.lastActivityAt)}\nStatus: ${m.status}\nMessages: ${m.messageCount}${m.truncated ? " (saving stopped at the limit)" : ""}\nProvider / model: ${m.provider ?? "unknown"} / ${m.model ?? "unknown"}${l.skippedLines ? `\nDamaged lines skipped: ${l.skippedLines}` : ""}\n\n${l.summary ?? "No summary yet."}`);
    });

  cmd
    .command("resume <id>")
    .description("Open the chat with an earlier session of this project loaded")
    .action(async (id: string) => {
      const env = await openMemoryEnv(ctx);
      const meta = await guard(() => env.sessions.resolve(id));
      await guard(async () => env.sessions.assertResumable(meta));
      await launchChat(ctx, { resume: meta.id });
    });

  cmd
    .command("search <query>")
    .description("Search session titles, summaries and messages (case-insensitive)")
    .option("--all", "search every project")
    .option("--since <date>", "active on or after YYYY-MM-DD")
    .option("--until <date>", "active on or before YYYY-MM-DD")
    .option("--role <role>", "user or assistant")
    .option("--session <id>", "only inside one session")
    .option("--json", "machine-readable output")
    .action(async (query: string, o: { all?: boolean; since?: string; until?: string; role?: string; session?: string; json?: boolean }) => {
      const env = await openMemoryEnv(ctx);
      if (o.role && o.role !== "user" && o.role !== "assistant") throw new ZgError('--role must be "user" or "assistant".');
      const sid = o.session ? (await guard(() => env.sessions.resolve(o.session as string))).id : undefined;
      const hits = await guard(() => env.sessions.search(query, { ...(o.all ? { all: true } : {}), ...(o.since ? { since: o.since } : {}), ...(o.until ? { until: o.until } : {}), ...(o.role ? { role: o.role as "user" | "assistant" } : {}), ...(sid ? { sessionId: sid } : {}) }));
      if (o.json) return say(JSON.stringify(hits.map((h) => ({ id: h.session.id, title: h.session.title, where: h.where, seq: h.seq ?? null, snippet: h.snippet })), null, 2));
      if (hits.length === 0) return say(`Nothing matches "${query}".`);
      for (const h of hits) say(`${h.session.id.slice(0, 8)}  ${shortDate(h.session.lastActivityAt)}  ${h.where}${h.seq ? ` #${h.seq}` : ""}  ${h.snippet}`);
    });

  cmd
    .command("rename <id> <title...>")
    .description("Change a session's title")
    .action(async (id: string, title: string[]) => {
      const env = await openMemoryEnv(ctx);
      const m = await guard(() => env.sessions.rename(id, title.join(" ")));
      say(`Renamed ${m.id.slice(0, 8)} to "${m.title}".`);
    });

  cmd
    .command("export <id>")
    .description("Export a redacted copy as Markdown or JSON (to the screen, or --output <file>)")
    .option("--format <format>", "markdown or json", "markdown")
    .option("--output <file>", "write to a file instead of printing")
    .option("--force", "replace the file if it exists")
    .action(async (id: string, o: { format: string; output?: string; force?: boolean }) => {
      const f = o.format.toLowerCase();
      if (!["markdown", "md", "json"].includes(f)) throw new ZgError('--format must be "markdown" or "json".');
      const env = await openMemoryEnv(ctx);
      const text = await guard(() => env.sessions.exportSession(id, f === "json" ? "json" : "markdown"));
      if (!o.output) return ctx.stdout(text.replace(/\n$/, ""));
      const file = path.resolve(o.output);
      const exists = await readFile(file).then(() => true, () => false);
      if (exists && !o.force) throw new ZgError(`${file} already exists and was not changed.`, { hint: "Add --force to replace it." });
      await atomicWriteFile(file, text);
      say(`Exported to ${file}. Sensitive-looking text was redacted; read it before sharing.`);
    });

  cmd
    .command("import <file>")
    .description("Import a session exported with zg (validated first; never replaces a session without --force)")
    .option("--force", "replace an existing session with the same id")
    .action(async (file: string, o: { force?: boolean }) => {
      const env = await openMemoryEnv(ctx);
      let text: string;
      try {
        text = await readFile(path.resolve(file), "utf8");
      } catch {
        throw new ZgError(`${file} could not be read.`);
      }
      const m = await guard(() => env.sessions.importSession(text, { overwrite: o.force === true }));
      say(`Imported "${m.title}" (${m.id.slice(0, 8)}, ${m.messageCount} messages) for ${m.projectPath}. It can be resumed from that project.`);
    });

  cmd
    .command("delete <id>")
    .description("Delete one saved session (asks first)")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openMemoryEnv(ctx);
      const m = await guard(() => env.sessions.resolve(id));
      say(`${m.id.slice(0, 8)}  ${shortDate(m.lastActivityAt)}  ${m.messageCount} messages  ${redactSensitive(m.title)}`);
      const ask = env.config.sessions.confirmBeforeDelete;
      if (!(await confirm(ctx, "Delete this session for good?", o.yes === true || !ask))) return say("Cancelled. Nothing was deleted.");
      await guard(() => env.sessions.delete(m.id));
      say(`Deleted ${m.id.slice(0, 8)}.`);
    });

  cmd
    .command("cleanup")
    .description("Delete sessions older than sessions.retentionDays (lists them and asks first)")
    .option("--yes", "do not ask")
    .option("--dry-run", "only list what would be deleted")
    .action(async (o: { yes?: boolean; dryRun?: boolean }) => {
      const env = await openMemoryEnv(ctx);
      const { candidates, retentionDays } = await guard(() => env.sessions.cleanupCandidates());
      if (retentionDays === 0) return say("Retention is set to keep sessions until you delete them (sessions.retentionDays 0), so there is nothing to clean up.");
      if (candidates.length === 0) return say(`No saved session is older than ${retentionDays} days.`);
      say(`${candidates.length} session(s) not used for ${retentionDays}+ days (all projects):`);
      for (const s of candidates) say(`${sessionRow(s, null)}   ${s.projectPath}`);
      if (o.dryRun) return say("Dry run: nothing was deleted.");
      if (!(await confirm(ctx, `Delete these ${candidates.length} session(s) for good?`, o.yes === true))) return say("Cancelled. Nothing was deleted.");
      for (const s of candidates) await guard(() => env.sessions.delete(s.id));
      say(`Deleted ${candidates.length} session(s).`);
    });
}
