import path from "node:path";
import type { Command } from "commander";
import { CATEGORIES, type Category } from "../../mcp/catalog/types";
import { entryDetail, entryRow, statusDetail, statusLine, toolLine } from "../../mcp/format";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";
import { confirm, promptLine as ask } from "../memory-context";
import { lineOrAbort, mcpGuard, openMcpEnv, requireMcpOn } from "../mcp-context";
import type { CheckStatus } from "../../core/diagnostics";

const MARK: Record<CheckStatus, string> = { pass: "[ok]  ", warn: "[warn]", fail: "[fail]", info: "[info]" };

interface ConnectOpts {
  name?: string;
  projectRef?: string;
  thisProject?: boolean;
  readOnly?: boolean;
  yes?: boolean;
}

export function registerIntegrations(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const cmd = program.command("integrations").description("Connect GitHub, Supabase, Firebase and other services through their MCP servers (catalog with verification status)");

  const rows = async (filter: (e: ReturnType<Awaited<ReturnType<typeof openMcpEnv>>["svc"]["catalog"]["all"]>[number]) => boolean = () => true): Promise<void> => {
    const env = await openMcpEnv(ctx);
    const all = env.svc.catalog.all().filter(filter);
    if (all.length === 0) return say("Nothing matches.");
    say(`${"id".padEnd(13)} ${"name".padEnd(12)} ${"category".padEnd(19)} ${"publisher".padEnd(11)} ${"status".padEnd(18)} connection`);
    for (const e of all) say(entryRow(e, env.svc.catalog.connectedAs(env.svc.settings, e.id)));
    say("\nstatus: verified = docs read and usable by zg; restricted = the service may refuse zg; details-unverified / community-only = zg ships no config (see inspect).");
  };
  cmd.action(() => rows());
  cmd.command("list").alias("browse").description("Browse the catalog").action(() => rows());

  cmd
    .command("search <words...>")
    .description("Search the catalog by name, category or description")
    .option("--category <name>", `one of ${CATEGORIES.join(", ")}`)
    .action(async (words: string[], o: { category?: string }) => {
      const env = await openMcpEnv(ctx);
      if (o.category && !(CATEGORIES as readonly string[]).includes(o.category)) throw new ZgError(`unknown category "${o.category.slice(0, 30)}"`, { hint: `Categories: ${CATEGORIES.join(", ")}` });
      const hits = env.svc.catalog.search(words.join(" "), o.category as Category | undefined);
      if (hits.length === 0) return say(`Nothing in the catalog matches "${words.join(" ")}".`);
      for (const e of hits) say(entryRow(e, env.svc.catalog.connectedAs(env.svc.settings, e.id)));
    });

  cmd
    .command("categories")
    .description("List categories")
    .action(async () => {
      const env = await openMcpEnv(ctx);
      for (const c of env.svc.catalog.categories()) say(`${c.category.padEnd(20)} ${c.count}`);
    });

  cmd
    .command("inspect <id>")
    .description("Everything known about an entry, including what was NOT verified")
    .action(async (id: string) => {
      const env = await openMcpEnv(ctx);
      say((await mcpGuard(async () => entryDetail(env.svc.catalog.get(id)))).join("\n"));
    });

  cmd
    .command("connect <id>")
    .description("Guided connection: shows what it accesses, asks for approval, signs in, connects, discovers tools")
    .option("--name <name>", "name for this connection")
    .option("--project-ref <id>", "(Supabase) limit to one project")
    .option("--this-project", "use this connection only in the current project")
    .option("--read-only", "afterwards deny every tool that is not read-only")
    .option("--yes", "approve without asking (the access summary is still printed)")
    .action(async (id: string, o: ConnectOpts) => {
      const env = await openMcpEnv(ctx);
      await requireMcpOn(env);
      const entry = await mcpGuard(async () => env.svc.catalog.get(id));
      let projectRef = o.projectRef;
      if (!projectRef && entry.prompts?.some((p) => p.name === "project_ref")) {
        const typed = await ask(ctx, `${entry.prompts[0]?.description ?? "Project reference"} (empty = all projects): `);
        if (typed) projectRef = typed;
      }
      let name = o.name;
      if (!name && o.thisProject && env.projectRoot) name = `${entry.id}-${path.basename(env.projectRoot).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20) || "project"}`;
      if (o.thisProject && !env.projectRoot) throw new ZgError("There is no project folder here to bind the connection to.");
      const plan = await mcpGuard(async () => env.svc.catalog.plan(id, { settings: env.svc.settings, ...(name ? { name } : {}), ...(projectRef ? { projectRef } : {}), ...(o.thisProject && env.projectRoot ? { projectPath: env.projectRoot } : {}) }));
      say(plan.summary.join("\n"));
      if (plan.server.projectPath) say(`\nThis connection works only in: ${plan.server.projectPath}`);
      say(`\nIt will be saved as "${plan.name}". Credentials are never stored in zg's settings.`);
      if (!(await confirmApprove(ctx, `Approve connecting ${entry.name}?`, o.yes === true))) return say("Cancelled. Nothing was added or connected.");
      try {
        const ac = new AbortController();
        const st = await mcpGuard(() =>
          env.svc.connectPlan(plan, {
            signal: ac.signal,
            onUrl: (u) => say(`\nSign in: open this address in a browser (copy it if needed):\n${u}\n\nIf the browser is on ANOTHER device, paste the address it ends on here. Waiting (up to 5 minutes)...`),
            manualInput: (sig) => lineOrAbort(ctx, "Pasted address (or wait for the browser): ", sig),
          }),
        );
        say(`\nConnected (initialized and tools discovered).`);
        for (const l of statusDetail(st)) say(l);
        const tools = env.svc.manager.tools({ includeDenied: true }).filter((t) => t.server === plan.name);
        say("\nTools offered:");
        for (const t of tools) say(`  ${toolLine(t, "ask")}`);
        for (const s of env.svc.manager.skipped(plan.name)) say(`  skipped ${s.name}: ${s.reason}`);
        const writes = tools.filter((t) => t.sensitivity !== "read");
        if (writes.length > 0 && (o.readOnly || (await confirm0(ctx, `Disable the ${writes.length} tool(s) that may change things (keep read-only tools)?`)))) {
          for (const t of writes) await env.svc.setPolicy(plan.name, t.name, "deny");
          say(`Denied ${writes.length} tool(s). Re-enable one with: zg mcp policy ${plan.name} <tool> ask`);
        }
        say(`\nEvery remaining tool call still shows a preview and asks first. Use it in chat: zg, then /mcp connect ${plan.name}`);
      } catch (err) {
        say(`"${plan.name}" was added to your settings but is NOT connected.`);
        say(`Remove it with: zg integrations remove ${plan.name}   Retry: zg mcp connect ${plan.name}`);
        throw err;
      } finally {
        await env.svc.manager.shutdown();
      }
    });

  const connected = async (): Promise<void> => {
    const env = await openMcpEnv(ctx);
    const sts = env.svc.manager.statuses().filter((s) => s.integration);
    if (sts.length === 0) return say("No integration is configured. Browse: zg integrations list");
    for (const s of sts) say(statusLine(s));
    say("\nConnections last only while a chat or command is running.");
  };
  cmd.command("connected").description("Integrations you have set up").action(connected);
  cmd.command("status").description("Same as connected").action(connected);

  cmd
    .command("disconnect <name>")
    .description("Delete the stored sign-in for an integration")
    .option("--yes", "do not ask")
    .action(async (name: string, o: { yes?: boolean }) => {
      const env = await openMcpEnv(ctx);
      if (!(await confirm(ctx, `Delete the stored sign-in for "${name}"?`, o.yes === true))) return say("Cancelled.");
      const had = await mcpGuard(() => env.svc.signOut(name));
      say(had ? "Stored sign-in deleted." : "There was no stored sign-in.");
    });

  cmd
    .command("remove <name>")
    .description("Remove an integration's connection and its stored sign-in")
    .option("--yes", "do not ask")
    .action(async (name: string, o: { yes?: boolean }) => {
      const env = await openMcpEnv(ctx);
      if (!(await confirm(ctx, `Remove "${name}" and its stored sign-in?`, o.yes === true))) return say("Cancelled. Nothing was removed.");
      const r = await mcpGuard(() => env.svc.remove(name));
      say(`Removed "${name}".${r.hadCredentials ? " Its sign-in on this computer was deleted; revoke access at the service as well to end it fully." : ""}`);
    });

  cmd
    .command("refresh <name>")
    .description("Reconnect an integration and re-read its tool list")
    .action(async (name: string) => {
      const env = await openMcpEnv(ctx);
      await requireMcpOn(env);
      try {
        const st = await mcpGuard(async () => {
          await env.svc.manager.connect(name);
          return env.svc.manager.refresh(name);
        });
        for (const l of statusDetail(st)) say(l);
      } finally {
        await env.svc.manager.shutdown();
      }
    });

  cmd
    .command("doctor")
    .description("Check the catalog itself and the integrations you set up (no network, no credentials shown)")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const env = await openMcpEnv(ctx);
      const mine = Object.entries(env.svc.settings.servers).filter(([, s]) => s.integration).map(([n]) => n);
      const checks = [...env.svc.catalogDoctor()];
      for (const n of mine) checks.push(...(await env.svc.doctor({ server: n })));
      if (o.json) return say(JSON.stringify(checks, null, 2));
      for (const c of checks) say(`${MARK[c.status]} ${c.label.padEnd(18)} ${c.detail}${c.hint ? `\n       hint: ${c.hint}` : ""}`);
      if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
    });
}

async function confirmApprove(ctx: CliContext, q: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  const a = await ask(ctx, `${q} [y/N] `);
  if (a === null) throw new ZgError("This needs your approval, but there is no terminal to ask in.", { hint: "Re-run with --yes after reading the access summary above." });
  return a.toLowerCase() === "y" || a.toLowerCase() === "yes";
}

async function confirm0(ctx: CliContext, q: string): Promise<boolean> {
  const a = await ask(ctx, `${q} [y/N] `);
  return a !== null && (a.toLowerCase() === "y" || a.toLowerCase() === "yes");
}
