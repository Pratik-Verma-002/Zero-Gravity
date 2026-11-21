import { CommanderError } from "commander";
import { formatError } from "../utils/errors";
import { buildProgram } from "./program";

export async function run(argv: string[]): Promise<void> {
  const debug = argv.includes("--debug");
  try {
    await buildProgram().parseAsync(argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      // Commander already printed its message (help, version, usage errors).
      process.exitCode = err.exitCode;
      return;
    }
    const { text, exitCode } = formatError(err, debug);
    process.stderr.write(`${text}\n`);
    process.exitCode = exitCode;
  }
}
