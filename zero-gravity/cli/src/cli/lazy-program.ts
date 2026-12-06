import type { Command } from "commander";
import { COMMAND_MODULES } from "./command-table";
import { createContext, type CliContext } from "./context";
import { createBaseProgram } from "./program-base";

/** The command the user typed (the first argument that is not an option), or null for bare `zg`, help and version. */
export function requestedCommand(argv: readonly string[]): string | null {
  for (const a of argv.slice(2)) {
    if (a === "--debug") continue;
    if (a.startsWith("-")) return null; // -h, --help, -v, --version and anything unexpected: build the full program
    return a;
  }
  return null;
}

/** Builds the program with only the command module that is needed (or all of them for help, bare `zg` and unknown commands). */
export async function buildProgramLazy(argv: readonly string[], ctx: CliContext = createContext()): Promise<Command> {
  const program = createBaseProgram(ctx);
  const wanted = requestedCommand(argv);
  const one = wanted === null ? null : COMMAND_MODULES.find((m) => m.names.includes(wanted));
  const mods = one ? [one] : COMMAND_MODULES;
  for (const m of mods) (await m.load())(program, ctx);
  return program;
}
