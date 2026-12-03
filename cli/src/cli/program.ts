import { Command } from "commander";
import { BIN_NAME, VERSION } from "../core/version";
import { createContext, type CliContext } from "./context";
import { launchChat, registerChat } from "./commands/chat";
import { registerConfig } from "./commands/config";
import { registerDoctor } from "./commands/doctor";
import { registerInit } from "./commands/init";
import { registerProviders } from "./commands/providers";
import { registerMemory } from "./commands/memory";
import { registerSessions } from "./commands/sessions";
import { registerMcp } from "./commands/mcp";
import { registerIntegrations } from "./commands/integrations";
import { registerSkills } from "./commands/skills";
import { registerPlugins } from "./commands/plugins";
import { registerAgents } from "./commands/agents";
import { registerAdvanced } from "./commands/advanced";
import { registerSecurity } from "./commands/security";

export function buildProgram(ctx: CliContext = createContext()): Command {
  const program = new Command();
  program
    .name(BIN_NAME)
    .description("ZERO GRAVITY: an independent AI coding terminal. Run `zg` to start chatting.")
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
  registerChat(program, ctx);
  registerProviders(program, ctx);
  registerMemory(program, ctx);
  registerSessions(program, ctx);
  registerMcp(program, ctx);
  registerIntegrations(program, ctx);
  registerSkills(program, ctx);
  registerPlugins(program, ctx);
  registerAgents(program, ctx);
  registerAdvanced(program, ctx);
  registerSecurity(program, ctx);

  // `zg` with no arguments launches the same interactive chat as `zg chat`.
  program.action(async () => {
    const [unknown] = program.args;
    if (unknown !== undefined) program.error(`unknown command '${unknown}'`);
    await launchChat(ctx);
  });

  return program;
}
