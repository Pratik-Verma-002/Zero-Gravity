import type { Command } from "commander";
import { setConfigValue } from "../../config/keys";
import { describeServerLines } from "../../mcp/config";
import { discover } from "../../mcp/discovery";
import { statusDetail, statusLine, toolLine, resourceLine, promptLine } from "../../mcp/format";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";
import { confirm, promptLine as ask } from "../memory-context";
import { lineOrAbort, mcpGuard, openMcpEnv, requireMcpOn } from "../mcp-context";
import type { CheckStatus } from "../../core/diagnostics";

const collect = (v: string, prev: string[] = []): string[] => [...prev, v];

interface AddOpts {
  transport?: string;
  command?: string;
  arg?: string[];
  url?: string;
  env?: string[];
  auth?: string;
  credentialEnv?: string;
  thisProject?: boolean;
  disabled?: boolean;
}

export function parseEnvPairs(pairs: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const i = p.indexOf("=");
    const child = i === -1 ? p : p.slice(0, i);
    const host = i === -1 ? p : p.slice(i + 1);
    if (i !== -1 && host === "") throw new ZgError(`--env ${p}: name the variable in YOUR environment after '='.`, { hint: "Example: --env GITHUB_TOKEN=MY_GITHUB_TOKEN  (zg stores only the names, never values)" });
    out[child] = host;
  }
  return out;
}

const MARK: Record<CheckStatus, string> = { pass: "[ok]  ", warn: "[warn]", fail: "[fail]", info: "[info]" };

export function registerMcp(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const cmd = program.command("mcp").description("MCP servers: tools, resources and prompts from other programs and services (off until you enable it)");

  /** Runs `fn` with a temporary connection to `name` and always stops what it started. */
  async function withConnection<T>(name: string, fn: (env: Awaited<ReturnType<typeof openMcpEnv>>) => Promise<T>): Promise<T> {
    const env = await openMcpEnv(ctx);
    await requireMcpOn(env);
    try {
      await mcpGuard(() => env.svc.manager.connect(name));
      return await mcpGuard(() => fn(env));
    } finally {
      await env.svc.manager.shutdown();
    }
  }

  const list = async (name?: string): Promise<void> => {
    const env = await openMcpEnv(ctx);
    say(`MCP: ${env.svc.settings.enabled ? "ON" : "off (turn on: zg config set mcp.enabled true)"}`);
    const names = Object.keys(env.svc.settings.servers).sort();
    if (name) return say(["", ...describeServerLines(name, await mcpGuard(async () => (await import("../../mcp/config")).getServer(env.svc.settings, name))), `  state: ${env.svc.manager.status(name).state} (a connection lasts only while a zg command or chat is running)`].join("\n"));
    if (names.length === 0) return say("No servers yet. Add one: zg mcp add <name>   or browse: zg integrations list");
    for (const n of names) say(statusLine(env.svc.manager.status(n)));
    say("\nConnections last only while a chat or command is running. In chat: /mcp connect <server>");
  };
  cmd.action(() => list());
  cmd.command("list [server]").alias("status").description("Show configured servers (or one in detail)").action(list);

  cmd
    .command("add <name>")
    .description("Add a server. Give options, or you are asked. Credentials are never stored: only environment variable NAMES.")
    .option("--transport <stdio|http>", "how to reach it")
    .option("--command <program>", "stdio: the program (no spaces; arguments go in --arg)")
    .option("--arg <value>", "stdio: one argument (repeat for several)", collect)
    .option("--url <https-url>", "http: the Streamable HTTP endpoint")
    .option("--env <CHILD=HOSTVAR>", "pass the variable HOSTVAR from your environment to the server as CHILD (repeatable)", collect)
    .option("--auth <none|env|oauth>", "http: how it authenticates")
    .option("--credential-env <NAME>", "with --auth env: the NAME of the variable holding the bearer token")
    .option("--this-project", "only usable from the current project")
    .option("--disabled", "add it switched off")
    .action(async (name: string, o: AddOpts) => {
      const env = await openMcpEnv(ctx);
      let transport = o.transport;
      if (!transport) {
        const t = await ask(ctx, "Transport (stdio = local program, http = remote URL): ");
        if (t === null) throw new ZgError("No transport given and there is no terminal to ask in.", { hint: "Use --transport stdio|http with --command or --url." });
        transport = t;
      }
      if (transport !== "stdio" && transport !== "http") throw new ZgError(`transport must be stdio or http, not "${transport.slice(0, 20)}"`);
      const server: Record<string, unknown> = { transport, enabled: o.disabled !== true, env: parseEnvPairs(o.env) };
      if (transport === "stdio") {
        const command = o.command ?? (await ask(ctx, "Program to run (for example npx): "));
        if (!command) throw new ZgError("A stdio server needs --command.");
        server["command"] = command;
        server["args"] = o.arg ?? [];
      } else {
        const url = o.url ?? (await ask(ctx, "Server URL (https://...): "));
        if (!url) throw new ZgError("An http server needs --url.");
        server["url"] = url;
        server["authMethod"] = o.auth ?? "none";
        if (o.credentialEnv) server["credentialEnv"] = o.credentialEnv;
      }
      if (o.thisProject) {
        if (!env.projectRoot) throw new ZgError("There is no project folder here to bind the server to.");
        server["projectPath"] = env.projectRoot;
      }
      await mcpGuard(() => env.svc.add(name, server));
      say(`Added "${name}". Nothing was started or connected yet.`);
      if (!env.svc.settings.enabled) say("MCP itself is off. Turn it on: zg config set mcp.enabled true");
      say(env.svc.manager.status(name).authMethod === "oauth" ? `Next: zg mcp connect ${name}   (signs you in)` : `Next: zg mcp inspect ${name}   (connects once and shows what it offers)`);
    });

  cmd
    .command("remove <name>")
    .description("Remove a server and any credentials zg stored for it (asks first)")
    .option("--yes", "do not ask")
    .action(async (name: string, o: { yes?: boolean }) => {
      const env = await openMcpEnv(ctx);
      await mcpGuard(async () => (await import("../../mcp/config")).getServer(env.svc.settings, name));
      if (!(await confirm(ctx, `Remove server "${name}" and its stored sign-in?`, o.yes === true))) return say("Cancelled. Nothing was removed.");
      const r = await mcpGuard(() => env.svc.remove(name));
      say(`Removed "${name}".${r.hadCredentials ? " Its stored sign-in on this computer was deleted. To revoke access at the service itself, use that service's settings." : ""}`);
    });

  const toggle = (on: boolean) => async (server?: string): Promise<void> => {
    const env = await openMcpEnv(ctx);
    if (!server) {
      const { config } = await ctx.manager.load();
      await ctx.manager.save(setConfigValue(config, "mcp.enabled", String(on)));
      return say(on ? "MCP is ON. Servers still connect only when you ask (zg mcp inspect / chat /mcp connect), and every tool call asks first." : "MCP is off. Configured servers stay on disk.");
    }
    await mcpGuard(() => env.svc.setServerEnabled(server, on));
    say(`Server "${server}" is ${on ? "enabled" : "disabled"}.`);
  };
  cmd.command("enable [server]").description("Turn MCP on, or enable one server").action(toggle(true));
  cmd.command("disable [server]").description("Turn MCP off, or disable one server").action(toggle(false));

  cmd
    .command("inspect <server>")
    .description("Connect once and show what the server offers (then stop it)")
    .action(async (name: string) => {
      await withConnection(name, async ({ svc }) => {
        const d = await discover(svc.manager, name);
        for (const l of statusDetail(svc.manager.status(name))) say(l);
        say(`Tools: ${d.tools.length}   Resources: ${d.resources ?? "not offered"}   Prompts: ${d.prompts ?? "not offered"}`);
        for (const s of d.skipped) say(`  skipped tool ${s.name}: ${s.reason}`);
        say("Stopped again (a connection lasts only while a command or chat runs).");
      });
    });

  cmd
    .command("connect <server>")
    .description("Sign in (OAuth servers) and verify the connection works, then stop it")
    .action(async (name: string) => {
      const env = await openMcpEnv(ctx);
      await requireMcpOn(env);
      const s = await mcpGuard(async () => (await import("../../mcp/config")).getServer(env.svc.settings, name));
      try {
        if (s.authMethod === "oauth") {
          const ac = new AbortController();
          say("Sign-in needs a browser. zg shows a link; it never opens one itself.");
          await mcpGuard(() => env.svc.signIn(name, { onUrl: (u) => say(`\nOpen this address in a browser (copy it if needed):\n${u}\n\nIf the browser is on ANOTHER device, after approving copy the address it ends on and paste it here.\nWaiting (up to 5 minutes)...`), manualInput: (sig) => lineOrAbort(ctx, "Pasted address (or wait for the browser): ", sig), signal: ac.signal }));
          say("Signed in. Credentials are stored on this computer only, in an owner-only file.");
        }
        const st = await mcpGuard(() => env.svc.manager.connect(name));
        for (const l of statusDetail(st)) say(l);
        say("Verified. (A connection lasts only while a command or chat runs; in chat use /mcp connect.)");
      } finally {
        await env.svc.manager.shutdown();
      }
    });

  cmd
    .command("disconnect <server>")
    .description("Delete the stored sign-in for a server (connections do not persist between commands)")
    .option("--yes", "do not ask")
    .action(async (name: string, o: { yes?: boolean }) => {
      const env = await openMcpEnv(ctx);
      if (!(await confirm(ctx, `Delete the stored sign-in for "${name}"?`, o.yes === true))) return say("Cancelled.");
      const had = await mcpGuard(() => env.svc.signOut(name));
      say(had ? `Stored sign-in for "${name}" deleted. Revoke access at the service too if you want it fully ended.` : `There was no stored sign-in for "${name}".`);
    });

  cmd
    .command("tools <server>")
    .description("List the tools a server offers, with zg's risk label and your decision")
    .action(async (name: string) => {
      await withConnection(name, async ({ svc }) => {
        for (const t of svc.manager.tools({ includeDenied: true })) say(toolLine(t, svc.settings.servers[name]?.toolPolicy[t.name] ?? "ask"));
        say("\nColumns: id, risk (zg decides from the tool name; a server's own hints cannot lower it), your decision. Change: zg mcp policy " + name + " <tool> allow|ask|deny|reset");
      });
    });

  cmd
    .command("policy <server> <tool> <decision>")
    .description("allow (read-only tools skip the question), ask (default), deny (hidden and blocked), reset")
    .action(async (server: string, tool: string, decision: string) => {
      const env = await openMcpEnv(ctx);
      if (!["allow", "ask", "deny", "reset"].includes(decision)) throw new ZgError("decision must be allow, ask, deny or reset");
      await mcpGuard(() => env.svc.setPolicy(server, tool, decision === "reset" ? null : (decision as "allow" | "ask" | "deny")));
      say(`${server}.${tool}: ${decision}.${decision === "allow" ? " (Only tools zg classifies as read-only can skip the question; others still ask.)" : ""}`);
    });

  cmd
    .command("resources <server>")
    .description("List a server's resources, or show one with --read <uri> (shown only, never saved or sent to the AI)")
    .option("--read <uri>", "show one resource")
    .action(async (name: string, o: { read?: string }) => {
      await withConnection(name, async ({ svc }) => {
        if (o.read) {
          for (const it of await svc.resources.read(name, o.read)) say(it.kind === "binary" ? `[binary ${it.mimeType ?? "data"}, ${it.bytes} bytes: not shown and not saved]` : `${it.uri}${it.truncated ? " (cut to the size limit)" : ""}\n${it.text}`);
          return;
        }
        const r = await svc.resources.list(name);
        say(r.length ? r.map(resourceLine).join("\n") : "(none)");
      });
    });

  cmd
    .command("prompts <server>")
    .description("List a server's prompt templates, or show one with --show <name>")
    .option("--show <name>", "show one prompt's arguments")
    .action(async (name: string, o: { show?: string }) => {
      await withConnection(name, async ({ svc }) => {
        if (o.show) {
          const p = await svc.prompts.show(name, o.show);
          return say([promptLine(p), ...p.arguments.map((a) => `  ${a.required ? "required" : "optional"} ${a.name}: ${a.description}`)].join("\n"));
        }
        const l = await svc.prompts.list(name);
        say(l.length ? l.map(promptLine).join("\n") : "(none)");
      });
    });

  cmd
    .command("doctor [server]")
    .description("Check MCP configuration, programs, variable NAMES and sign-in state (no credentials shown)")
    .option("--json", "machine-readable output")
    .action(async (server: string | undefined, o: { json?: boolean }) => {
      const env = await openMcpEnv(ctx);
      const checks = await env.svc.doctor(server ? { server } : {});
      if (o.json) return say(JSON.stringify(checks, null, 2));
      for (const c of checks) say(`${MARK[c.status]} ${c.label.padEnd(18)} ${c.detail}${c.hint ? `\n       hint: ${c.hint}` : ""}`);
      if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
    });
}
