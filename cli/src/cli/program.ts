import { Command } from "commander";
import { BIN_NAME, VERSION } from "../core/version";
import { renderBanner } from "../ui/banner";
import { createStyle } from "../ui/style";
import { createContext, type CliContext } from "./context";
import { registerConfig } from "./commands/config";
import { registerDoctor } from "./commands/doctor";
import { registerInit } from "./commands/init";

export function buildProgram(ctx: CliContext = createContext()): Command {
  const program = new Command();
  program
    .name(BIN_NAME)
    .description("ZERO GRAVITY: an independent AI coding terminal (Phase 1 foundation)")
    .version(VERSION, "-v, --version", "print the version")
    .option("--debug", "print stack traces for unexpected errors")
    .allowExcessArguments(true)
    .showHelpAfterError("(run `zg --help` for usage)")
    .configureOutput({
      writeOut: (s) => process.stdout.write(s),
      writeErr: (s) => process.stderr.write(s),
    })
    .exitOverride();

  registerDoctor(program, ctx);
  registerInit(program, ctx);
  registerConfig(program, ctx);

  // `zg` with no arguments: banner plus help.
  program.action(() => {
    const [unknown] = program.args;
    if (unknown !== undefined) program.error(`unknown command '${unknown}'`);
    ctx.stdout(renderBanner(createStyle(ctx.platform.terminal)));
    program.outputHelp();
  });

  return program;
}
