import { Command } from "commander";
import { BIN_NAME, VERSION } from "../core/version";
import { createContext, type CliContext } from "./context";
import { hydrateCredentials } from "./credentials";

/** The program without any commands: name, global options, error handling and the bare `zg` action (start the chat). */
export function createBaseProgram(ctx: CliContext = createContext()): Command {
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
    .exitOverride()
    // Keys saved with `zg auth set` are added to the credential environment just before a command runs.
    .hook("preAction", async () => hydrateCredentials(ctx));

  // `zg` with no arguments launches the same interactive chat as `zg chat`.
  program.action(async () => {
    const [unknown] = program.args;
    if (unknown !== undefined) program.error(`unknown command '${unknown}'`);
    const { launchChat } = await import("./commands/chat");
    await launchChat(ctx);
  });
  return program;
}
