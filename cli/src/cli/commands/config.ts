import type { Command } from "commander";
import { getConfigValue, setConfigValue, SETTABLE_KEYS } from "../../config/keys";
import { defaultConfig } from "../../config/schema";
import { ZgError } from "../../utils/errors";
import type { CliContext } from "../context";

export function registerConfig(program: Command, ctx: CliContext): void {
  const cmd = program
    .command("config")
    .description("View or change configuration (API keys are never kept in config; see `zg auth`)");

  const show = async (): Promise<void> => {
    const { config, exists, file } = await ctx.manager.load();
    ctx.stdout(JSON.stringify(config, null, 2));
    ctx.stdout(exists ? `# ${file}` : `# ${file} (not created yet; showing defaults. Run \`zg init\`.)`);
  };

  cmd.action(show);
  cmd.command("show").description("Print the current configuration").action(show);

  cmd
    .command("path")
    .description("Print the configuration file path")
    .action(() => ctx.stdout(ctx.manager.file));

  cmd
    .command("keys")
    .description("List settable keys")
    .action(() => ctx.stdout(SETTABLE_KEYS.join("\n")));

  cmd
    .command("get <key>")
    .description("Print one setting")
    .action(async (key: string) => {
      const { config } = await ctx.manager.load();
      ctx.stdout(JSON.stringify(getConfigValue(config, key)));
    });

  cmd
    .command("set <key> <value>")
    .description("Change one setting")
    .action(async (key: string, value: string) => {
      const { config } = await ctx.manager.load();
      const next = setConfigValue(config, key, value);
      await ctx.manager.save(next);
      ctx.stdout(`Set ${key} = ${JSON.stringify(getConfigValue(next, key))}`);
    });

  cmd
    .command("reset")
    .description("Reset configuration to defaults")
    .option("--yes", "confirm the reset")
    .action(async (opts: { yes?: boolean }) => {
      if (!opts.yes) {
        throw new ZgError("this overwrites your configuration with defaults", {
          hint: "re-run with --yes to confirm.",
        });
      }
      await ctx.manager.save(defaultConfig());
      ctx.stdout(`Reset ${ctx.manager.file} to defaults`);
    });
}
