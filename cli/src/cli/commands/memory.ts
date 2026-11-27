import type { Command } from "commander";
import { setConfigValue } from "../../config/keys";
import { entryRow, shortDate } from "../../chat/memory-commands";
import { parseKind } from "../../memory/memory-policy";
import { MEMORY_KINDS } from "../../memory/memory-types";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";
import { confirm, guard, openMemoryEnv, promptLine } from "../memory-context";

interface ScopeOpts {
  global?: boolean;
  json?: boolean;
  kind?: string;
  since?: string;
  until?: string;
  all?: boolean;
}

export function registerMemory(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const cmd = program.command("memory").description("Persistent memory: notes zg keeps between sessions (off until you enable it)");

  const status = async (): Promise<void> => {
    const env = await openMemoryEnv(ctx);
    const s = env.config.memory;
    const st = await guard(() => env.memory.status());
    say(`Persistent memory: ${s.enabled ? "ON" : "off"}`);
    say(`  project memory: ${s.projectMemory ? "allowed" : "off"}   global preferences: ${s.globalPreferences ? "allowed" : "off"}   auto-save summaries: ${s.autoSave ? "on" : "off"}`);
    say(`  project: ${env.project ? env.project.path : "none here (start zg inside a project)"}`);
    for (const x of st) say(`  ${x.target === "project" ? "project notes" : "global preferences"}: ${x.available ? x.count : "unavailable"}${x.file ? `   ${x.file}` : ""}`);
    for (const x of st) for (const n of x.notes) say(`  note: ${n}`);
    say(`  data folder: ${ctx.configDir}`);
    say(s.enabled ? "  Turn off: zg memory disable   Remove notes: zg memory clear" : "  Turn on: zg memory enable   (nothing is remembered between sessions while it is off)");
  };
  cmd.action(status);
  cmd.command("status").description("Show whether memory is on and what is stored").action(status);

  cmd
    .command("list")
    .description("List saved notes for this project (or --global preferences)")
    .option("--global", "list global preferences instead")
    .option("--kind <kind>", `only one kind (${MEMORY_KINDS.join(", ")})`)
    .option("--since <date>", "updated on or after YYYY-MM-DD")
    .option("--until <date>", "updated on or before YYYY-MM-DD")
    .option("--json", "machine-readable output")
    .action(async (o: ScopeOpts) => {
      const env = await openMemoryEnv(ctx);
      const entries = await guard(() => env.memory.list(o.global ? "global" : "project", { ...(o.kind ? { kind: parseKind(o.kind) } : {}), ...(o.since ? { since: o.since } : {}), ...(o.until ? { until: o.until } : {}) }));
      if (o.json) return say(JSON.stringify(entries, null, 2));
      if (entries.length === 0) return say(`Nothing is saved ${o.global ? "in global preferences" : "for this project"} yet.`);
      for (const e of entries) say(entryRow(e));
    });

  cmd
    .command("search <query>")
    .description("Search saved notes (case-insensitive, exact text)")
    .option("--global", "global preferences only")
    .option("--kind <kind>", "only one kind")
    .option("--since <date>", "updated on or after YYYY-MM-DD")
    .option("--until <date>", "updated on or before YYYY-MM-DD")
    .option("--json", "machine-readable output")
    .action(async (query: string, o: ScopeOpts) => {
      const env = await openMemoryEnv(ctx);
      const hits = await guard(() => env.memory.search(query, { targets: o.global ? ["global"] : ["project", "global"], filters: { ...(o.kind ? { kind: parseKind(o.kind) } : {}), ...(o.since ? { since: o.since } : {}), ...(o.until ? { until: o.until } : {}) } }));
      if (o.json) return say(JSON.stringify(hits.map((h) => ({ scope: h.scope, ...h.entry })), null, 2));
      if (hits.length === 0) return say(`No saved note contains "${query}".`);
      for (const h of hits) say(`${h.entry.id}  ${h.scope.padEnd(7)}  [${h.entry.kind}]  ${h.snippet}`);
    });

  cmd
    .command("show <id>")
    .description("Show one note in full")
    .action(async (id: string) => {
      const env = await openMemoryEnv(ctx);
      const { entry, target } = await guard(() => env.memory.find(id));
      say(`Id: ${entry.id}\nScope: ${target}\nKind: ${entry.kind}\nSource: ${entry.source}${entry.sessionId ? ` (session ${entry.sessionId.slice(0, 8)})` : ""}\nCreated: ${shortDate(entry.createdAt)}\nUpdated: ${shortDate(entry.updatedAt)}${entry.tags.length ? `\nTags: ${entry.tags.join(", ")}` : ""}\n\n${entry.text}`);
    });

  cmd
    .command("add <text...>")
    .description("Save a note (passwords, keys and tokens are refused)")
    .option("--global", "save as a global preference instead of a project note")
    .option("--kind <kind>", `one of ${MEMORY_KINDS.join(", ")} (default context)`)
    .action(async (text: string[], o: ScopeOpts) => {
      const env = await openMemoryEnv(ctx);
      const e = await guard(() => env.memory.add(o.global ? "global" : "project", { text: text.join(" "), kind: parseKind(o.kind) }));
      say(`Saved ${e.id} (${e.kind}, ${o.global ? "global" : "this project"}).`);
    });

  cmd
    .command("edit <id> [text...]")
    .description("Change a note's text: give the new text, or you are asked for it")
    .option("--kind <kind>", "also change the kind")
    .action(async (id: string, text: string[], o: ScopeOpts) => {
      const env = await openMemoryEnv(ctx);
      const { entry, target } = await guard(() => env.memory.find(id));
      let next = text.join(" ").trim();
      if (next === "" && !o.kind) {
        say(`Current text of ${entry.id}:\n${entry.text}`);
        const typed = await promptLine(ctx, "New text (empty to cancel): ");
        if (typed === null) throw new ZgError("No new text was given.", { hint: `Pass it on the command line: zg memory edit ${entry.id} "new text"` });
        if (typed === "") return say("Cancelled. Nothing was changed.");
        next = typed;
      }
      const e = await guard(() => env.memory.edit(target, entry.id, { ...(next !== "" ? { text: next } : {}), ...(o.kind ? { kind: parseKind(o.kind) } : {}) }));
      say(`Updated ${e.id}.`);
    });

  cmd
    .command("delete <id>")
    .description("Remove one note (asks first)")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openMemoryEnv(ctx);
      const { entry, target } = await guard(() => env.memory.find(id));
      say(`${entry.id} (${target}, ${entry.kind}): ${entry.text.slice(0, 120)}`);
      if (!(await confirm(ctx, "Remove this note for good?", o.yes === true))) return say("Cancelled. Nothing was deleted.");
      await guard(() => env.memory.remove(target, entry.id));
      say(`Removed ${entry.id}.`);
    });

  cmd
    .command("clear")
    .description("Delete ALL notes of this project (or --global preferences), with their index and backups")
    .option("--global", "clear global preferences instead")
    .option("--yes", "do not ask")
    .action(async (o: ScopeOpts & { yes?: boolean }) => {
      const env = await openMemoryEnv(ctx);
      const target = o.global ? "global" : "project";
      const n = (await guard(() => env.memory.list(target))).length;
      if (n === 0) return say("Nothing is saved there, so nothing was deleted.");
      if (!(await confirm(ctx, `Delete all ${n} ${target === "global" ? "global preference" : "project"} note(s), their index and backups for good?`, (o as { yes?: boolean }).yes === true))) return say("Cancelled. Nothing was deleted.");
      await guard(() => env.memory.clear(target));
      say(`Deleted ${n} note(s).`);
    });

  const toggle = (on: boolean) => async (): Promise<void> => {
    const { config } = await ctx.manager.load();
    await ctx.manager.save(setConfigValue(config, "memory.enabled", String(on)));
    say(on ? "Persistent memory is ON. Notes you save are kept on this computer and sent to your AI provider as context in this project's chats. Passwords, keys and tokens are never stored (detection is pattern-based, not perfect). Add a note: zg memory add \"...\"" : "Persistent memory is off. Saved notes stay on disk but are no longer used; zg memory clear removes them.");
  };
  cmd.command("enable").description("Turn persistent memory on").action(toggle(true));
  cmd.command("disable").description("Turn persistent memory off (stored notes stay until you clear them)").action(toggle(false));
}
