import type { Command } from "commander";
import type { SkillView } from "../../extensions/skills/skill-types";
import type { InstallPlan } from "../../extensions/skills/skill-manager";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";
import { extGuard, openExtEnv, requireOn } from "../ext-context";
import { confirm } from "../memory-context";

export const skillRow = (v: SkillView): string => `${v.id.padEnd(24)} ${v.scope.padEnd(9)} ${v.version.padEnd(8)} ${!v.enabled ? "disabled" : v.compatible ? "ready   " : "blocked "} ${v.description}`;

export function planLines(p: InstallPlan): string[] {
  return [
    `Skill:        ${p.id} ${p.version} by ${p.author}`,
    `Scope:        ${p.scope}`,
    `Source:       ${p.source}`,
    `Files:        ${p.files} (${p.bytes} bytes). Nothing in it is ever run: skills are text.`,
    `Needs:        capabilities ${p.capabilities.join(", ") || "none"}; tools ${p.tools.join(", ") || "none"}`,
    `Depends on:   ${p.dependencies.join(", ") || "nothing"}`,
    ...(p.replaces ? [`Replaces:     version ${p.replaces.version}${p.replaces.same ? " (same version)" : ""}`] : []),
    ...(p.shadowsBuiltin ? ["Note:         it replaces a built-in skill with the same id."] : []),
    ...p.warnings.map((w) => `Warning:      ${w}`),
    "It is guidance for the AI. It cannot grant permissions or skip approvals.",
  ];
}

export function registerSkills(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const cmd = program.command("skills").description("Skills: reusable guidance for the AI (built in, yours, or installed from a local folder or archive)");

  const list = async (): Promise<void> => {
    const env = await openExtEnv(ctx);
    if (!env.config.extensions.skills.enabled) say("Skills are off (turn on: zg config set extensions.skills.enabled true)");
    for (const v of await env.svc.skills.list()) say(skillRow(v));
    for (const b of await env.svc.skills.broken()) say(`! ${b.id ?? "?"} (${b.scope}): ${b.issues.map((i) => i.message).join("; ")}`);
    say("\nSkills are activated per chat: /skills activate <id>. None is ever activated automatically.");
  };
  cmd.action(list);
  cmd.command("list").description("List every skill and whether it is usable").action(list);

  cmd
    .command("search <words...>")
    .description("Find skills by name, description or trigger words")
    .action(async (words: string[]) => {
      const env = await openExtEnv(ctx);
      const found = await env.svc.skills.search(words.join(" "));
      say(found.length ? found.map(skillRow).join("\n") : "No skill matches.");
    });

  cmd
    .command("show <id>")
    .description("Show a skill's details and instructions")
    .action(async (id: string) => {
      const env = await openExtEnv(ctx);
      const { view: v, record } = await extGuard(() => env.svc.skills.show(id));
      say([`${v.title} (${v.id}) ${v.version} by ${v.author}`, `Scope: ${v.scope}   ${!v.enabled ? "disabled" : v.compatible ? "ready" : "blocked"}`, v.description, `Platforms: ${v.platforms.join(", ")}`, `Needs capabilities: ${v.capabilities.join(", ") || "none"}`, `Depends on: ${v.dependencies.join(", ") || "none"}`, ...v.problems.map((p) => `! Cannot be used: ${p}`), ...v.warnings.map((w) => `! ${w}`), "", record.instructions].join("\n"));
    });

  cmd
    .command("install <source>")
    .description("Install a skill from a local folder or .zip/.tar/.tar.gz archive (shows what it contains and asks first)")
    .option("--project", "install for the current project only")
    .option("--update", "replace an installed skill with the same id")
    .option("--yes", "do not ask")
    .action(async (source: string, o: { project?: boolean; update?: boolean; yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      requireOn(env, "skills");
      const plan = await extGuard(() =>
        env.svc.skills.install(source, {
          scope: o.project ? "project" : "user",
          update: o.update === true,
          approve: async (p) => {
            for (const l of planLines(p)) say(l);
            return confirm(ctx, "Install this skill?", o.yes === true);
          },
        }),
      );
      say(`Installed ${plan.id} ${plan.version} (${plan.scope}). It is ${plan.scope === "project" ? "disabled until you enable it for this project: zg skills enable " + plan.id : "available now"}; activate it in chat with /skills activate ${plan.id}.`);
    });

  cmd
    .command("update <id>")
    .description("Re-install a skill from the folder or archive it came from (shows the change and asks first)")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      const plan = await extGuard(() => env.svc.skills.update(id, async (p) => { for (const l of planLines(p)) say(l); return confirm(ctx, "Apply this update?", o.yes === true); }));
      say(`Updated ${plan.id} to ${plan.version}.`);
    });

  cmd
    .command("remove <id>")
    .description("Remove an installed skill (a backup is kept)")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      await extGuard(() => env.svc.skills.show(id));
      if (!(await confirm(ctx, `Remove skill "${id}"?`, o.yes === true))) return say("Cancelled. Nothing was removed.");
      await extGuard(() => env.svc.skills.remove(id));
      say(`Removed "${id}". A backup is in the extension-state folder.`);
    });

  for (const on of [true, false]) {
    cmd
      .command(`${on ? "enable" : "disable"} <id>`)
      .description(on ? "Allow a skill to be activated (project skills start disabled)" : "Stop a skill from being activated")
      .action(async (id: string) => {
        const env = await openExtEnv(ctx);
        const v = await extGuard(() => env.svc.skills.setEnabled(id, on));
        say(`Skill "${v.id}" is ${v.enabled ? "enabled" : "disabled"}.`);
      });
  }

  cmd
    .command("validate <path>")
    .description("Check a skill folder or archive without installing it")
    .action(async (p: string) => {
      const env = await openExtEnv(ctx);
      const r = await extGuard(() => env.svc.skills.validatePath(p));
      for (const e of r.errors) say(`[fail] ${e}`);
      for (const w of r.warnings) say(`[warn] ${w}`);
      say(r.ok ? `[ok]   valid: ${r.manifest?.name ?? "?"} ${r.manifest?.version ?? ""} (${r.files} files)` : "Not valid.");
      if (!r.ok) process.exitCode = 1;
    });

  cmd
    .command("customize <id>")
    .description("Copy a built-in skill into your own skills so you can edit it")
    .action(async (id: string) => {
      const env = await openExtEnv(ctx);
      const dir = await extGuard(() => env.svc.skills.customize(id));
      say(`Copied to ${dir}. Edit SKILL.md there; your copy now takes precedence over the built-in.`);
    });

}
