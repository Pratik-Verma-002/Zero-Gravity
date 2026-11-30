import type { Command } from "commander";
import type { PluginInstallPlan, TrustStatement } from "../../extensions/plugins/plugin-manager";
import type { PluginView } from "../../extensions/plugins/plugin-types";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";
import { extGuard, openExtEnv, requireOn } from "../ext-context";
import { confirm } from "../memory-context";

const row = (v: PluginView): string => `${v.id.padEnd(24)} ${v.version.padEnd(8)} ${v.enabled ? "enabled " : "disabled"} ${v.state.padEnd(10)} ${v.description}${v.problems.length ? `  ! ${v.problems.join("; ")}` : ""}`;

export function installLines(p: PluginInstallPlan): string[] {
  return [
    `Plugin:       ${p.name} (${p.id}) ${p.version} by ${p.author}${p.publisher ? `, published by ${p.publisher}` : ""}`,
    `Source:       ${p.source}`,
    `Files:        ${p.files} (${p.bytes} bytes), fingerprint ${p.hash.slice(0, 16)}`,
    `Asks for:     ${p.permissions.join(", ") || "no special permissions"}`,
    `Adds:         commands ${p.commands.join(", ") || "none"}; tools ${p.tools.join(", ") || "none"}; ships ${p.ships.join(", ") || "nothing else"}`,
    ...(p.replaces ? [`Replaces:     version ${p.replaces}`] : []),
    ...p.warnings.map((w) => `Warning:      ${w}`),
    "Installing only copies the files. It is installed DISABLED and no code runs. No install scripts are ever run.",
  ];
}

export function trustLines(t: TrustStatement): string[] {
  return [
    `Enable ${t.id} ${t.version}${t.publisher ? ` (publisher: ${t.publisher})` : ""}`,
    "This is third-party code. It runs in a separate process, but zg does NOT vouch for it. Only enable code you have read or trust.",
    ...(t.permissions.length ? t.permissions.map((p) => `  permission ${p.name}: ${p.summary}\n    enforcement: ${p.enforcement}`) : ["  no special permissions requested"]),
    ...(t.newPermissions.length ? [`  NEW since you last trusted it: ${t.newPermissions.join(", ")}`] : []),
    `Isolation: ${t.isolation.level === "process-and-permission-model" ? "separate process + Node.js permission model" : "separate process only (this Node.js has no permission model)"}`,
    ...t.isolation.guarantees.map((g) => `  + ${g}`),
    ...t.isolation.limits.map((l) => `  - LIMIT: ${l}`),
  ];
}

export function registerPlugins(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const cmd = program.command("plugins").description("Plugins: third-party code that adds commands and tools (installed disabled; run in a separate process)");

  const list = async (): Promise<void> => {
    const env = await openExtEnv(ctx);
    if (!env.config.extensions.plugins.enabled) say("Plugins are off (turn on: zg config set extensions.plugins.enabled true). Installed plugins never run while this is off.");
    const l = await env.svc.plugins.list();
    say(l.length ? l.map(row).join("\n") : "No plugins installed. Install one from a local folder: zg plugins install <path>");
  };
  cmd.action(list);
  cmd.command("list").description("List installed plugins").action(list);

  cmd
    .command("install <source>")
    .description("Install a plugin from a local folder or archive. It is installed disabled; nothing is run.")
    .option("--update", "replace an installed plugin with the same id")
    .option("--yes", "do not ask")
    .action(async (source: string, o: { update?: boolean; yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      requireOn(env, "plugins");
      const plan = await extGuard(() =>
        env.svc.plugins.install(source, {
          update: o.update === true,
          approve: async (p) => {
            for (const l of installLines(p)) say(l);
            return confirm(ctx, "Install this plugin (disabled)?", o.yes === true);
          },
        }),
      );
      say(`Installed ${plan.id} ${plan.version} (disabled). Review it: zg plugins inspect ${plan.id}   Enable: zg plugins enable ${plan.id}`);
    });

  cmd
    .command("update <id>")
    .description("Re-install from the recorded source (shows the change and asks first)")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      const plan = await extGuard(() => env.svc.plugins.update(id, async (p) => { for (const l of installLines(p)) say(l); return confirm(ctx, "Apply this update?", o.yes === true); }));
      say(`Updated ${plan.id} to ${plan.version}. It stays disabled until you enable it again.`);
    });

  cmd
    .command("remove <id>")
    .description("Stop and delete a plugin")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      if (!(await confirm(ctx, `Remove plugin "${id}"?`, o.yes === true))) return say("Cancelled. Nothing was removed.");
      await extGuard(() => env.svc.plugins.remove(id));
      say(`Removed "${id}".`);
    });

  cmd
    .command("enable <id>")
    .description("Trust and enable a plugin (shows exactly what you are trusting and asks first)")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      requireOn(env, "plugins");
      try {
        const v = await extGuard(() =>
          env.svc.plugins.enable(id, async (t) => {
            for (const l of trustLines(t)) say(l);
            return confirm(ctx, "Trust and enable this plugin?", o.yes === true);
          }),
        );
        say(`Plugin "${v.id}" is enabled. It starts only when something uses it.`);
      } finally {
        await env.svc.shutdown();
      }
    });

  cmd
    .command("disable <id>")
    .description("Stop a plugin and switch it off")
    .action(async (id: string) => {
      const env = await openExtEnv(ctx);
      const v = await extGuard(() => env.svc.plugins.disable(id));
      say(`Plugin "${v.id}" is disabled and stopped.`);
    });

  cmd
    .command("inspect <id>")
    .description("Show a plugin's manifest, permissions, isolation limits and state")
    .action(async (id: string) => {
      const env = await openExtEnv(ctx);
      const r = await extGuard(() => env.svc.plugins.inspect(id));
      const v = r.view;
      say([`${v.name} (${v.id}) ${v.version} by ${v.author}`, v.description, `State: ${v.state}   ${v.enabled ? "enabled" : "disabled"}   ${v.trusted ? "trusted" : "not trusted yet"}`, `Asks for: ${v.requested.join(", ") || "nothing"}   Granted: ${v.granted.join(", ") || "nothing"}`, `Commands: ${v.commands.join(", ") || "none"}   Tools: ${v.tools.join(", ") || "none"}`, ...(v.lastError ? [`Last error: ${v.lastError}`] : []), ...v.problems.map((p) => `! ${p}`), `Isolation: ${r.isolation.level}`, ...r.isolation.limits.map((l) => `  - LIMIT: ${l}`)].join("\n"));
    });

  cmd
    .command("validate <path>")
    .description("Check a plugin folder or archive without installing or running it")
    .action(async (p: string) => {
      const env = await openExtEnv(ctx);
      const r = await extGuard(() => env.svc.plugins.validatePath(p));
      for (const e of r.errors) say(`[fail] ${e}`);
      for (const w of r.warnings) say(`[warn] ${w}`);
      say(r.ok ? `[ok]   valid: ${r.manifest?.name ?? "?"} ${r.manifest?.version ?? ""} (${r.files} files)` : "Not valid.");
      if (!r.ok) process.exitCode = 1;
    });

  cmd
    .command("doctor")
    .description("Check isolation support and that installed plugin files are intact")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const env = await openExtEnv(ctx);
      const r = await env.svc.plugins.doctor();
      say(o.json ? JSON.stringify(r, null, 2) : r.lines.join("\n"));
      if (!r.ok) process.exitCode = 1;
    });

  cmd
    .command("run <id> <command> [args...]")
    .description("Run one command that an enabled plugin provides")
    .action(async (id: string, name: string, args: string[]) => {
      const env = await openExtEnv(ctx);
      requireOn(env, "plugins");
      const ac = new AbortController();
      const onInt = (): void => ac.abort();
      process.once("SIGINT", onInt);
      try {
        say(await extGuard(() => env.svc.plugins.runCommand(id, name, args, ac.signal)));
      } finally {
        process.off("SIGINT", onInt);
        await env.svc.shutdown();
      }
    });

  cmd
    .command("restart <id>")
    .description("Stop a plugin's process so it starts fresh next time")
    .action(async (id: string) => {
      const env = await openExtEnv(ctx);
      await extGuard(() => env.svc.plugins.restart(id));
      say(`Plugin "${id}" was stopped.`);
    });

  cmd
    .command("config <id> <key> <value>")
    .description("Set one of a plugin's declared options (secrets are refused: use an environment variable name)")
    .action(async (id: string, key: string, value: string) => {
      const env = await openExtEnv(ctx);
      await extGuard(() => env.svc.plugins.setConfig(id, key, value));
      say(`${id}: ${key} set.`);
    });

}
