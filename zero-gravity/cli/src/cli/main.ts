import { CommanderError } from "commander";
import { formatError } from "../utils/errors";
import { buildProgramLazy } from "./lazy-program";

export async function run(argv: string[]): Promise<void> {
  const debug = argv.includes("--debug");
  try {
    await (await buildProgramLazy(argv)).parseAsync(argv);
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
