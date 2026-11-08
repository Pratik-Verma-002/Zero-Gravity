import type { Command } from "commander";
import { createStyle } from "../../ui/style";
import type { CliContext } from "../context";

export function registerInit(program: Command, ctx: CliContext): void {
  program
    .command("init")
    .description("Create the default configuration file")
    .option("--force", "overwrite an existing configuration with defaults")
    .action(async (opts: { force?: boolean }) => {
      const style = createStyle(ctx.platform.terminal);
      const created = await ctx.manager.init(Boolean(opts.force));
      if (created) {
        ctx.stdout(`${style.ok("Created")} ${ctx.manager.file}`);
        ctx.stdout(style.dim("Next: `zg doctor` to check your setup, `zg config` to view settings."));
      } else {
        ctx.stdout(`Already initialised: ${ctx.manager.file}`);
        ctx.stdout(style.dim("Use `zg init --force` to reset it to defaults."));
      }
    });
}
