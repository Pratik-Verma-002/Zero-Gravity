import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { defaultConfig, type Config } from "../config/schema";
import { findProjectRoot } from "../filesystem/project-scanner";
import { MemoryManager } from "../memory/memory-manager";
import { Layout, MemoryStore, projectIdFor } from "../memory/memory-store";
import { MemoryError } from "../memory/memory-types";
import { SessionManager } from "../memory/session-manager";
import { isInteractive } from "../ui/terminal";
import { ZgError } from "../utils/errors";
import type { CliContext } from "./context";

export interface MemoryEnv {
  config: Config;
  memory: MemoryManager;
  sessions: SessionManager;
  store: MemoryStore;
  project: { id: string; path: string } | null;
}

/** The project zg would work in from the current folder (same rule as the chat: never the home folder or the filesystem root). */
export async function currentProjectRoot(config: Config, cwd: string, home: string): Promise<string | null> {
  const configured = config.filesystem.projectRoot;
  const root = configured !== null ? path.resolve(cwd, configured) : (await findProjectRoot(cwd, home)).root;
  if (configured === null && (path.parse(root).root === root || path.resolve(home) === root)) return null;
  return root;
}

export async function openMemoryEnv(ctx: CliContext, cwd = process.cwd()): Promise<MemoryEnv> {
  let config: Config = defaultConfig();
  try {
    config = (await ctx.manager.load()).config;
  } catch {
    /* a broken config must not block looking at stored data; defaults apply */
  }
  const root = await currentProjectRoot(config, cwd, os.homedir());
  const project = root ? await projectIdFor(root, ctx.platform.os) : null;
  const store = new MemoryStore(new Layout(ctx.configDir, ctx.platform.os));
  return {
    config,
    store,
    project,
    memory: new MemoryManager({ store, settings: () => config.memory, project }),
    sessions: new SessionManager({ store, settings: () => config.sessions, project, os: ctx.platform.os }),
  };
}

/** Turn memory errors into the CLI's normal error type (message plus hint). */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof MemoryError) throw new ZgError(err.message, err.hint ? { hint: err.hint } : {});
    throw err;
  }
}

async function ask(ctx: CliContext, question: string): Promise<string> {
  const rl = readline.createInterface({ input: ctx.io.input, output: ctx.io.output, terminal: false });
  try {
    return await new Promise<string>((resolve) => {
      ctx.io.output.write(question);
      rl.once("line", resolve);
      rl.once("close", () => resolve(""));
    });
  } finally {
    rl.close();
  }
}

/**
 * Ask before something is destroyed. Without a terminal there is nobody to ask, so `--yes` is required:
 * nothing is ever deleted silently.
 */
export async function confirm(ctx: CliContext, question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!isInteractive(ctx.io)) throw new ZgError("This deletes data and needs your confirmation, but there is no terminal to ask in.", { hint: "Re-run with --yes if you are sure." });
  const a = (await ask(ctx, `${question} [y/N] `)).trim().toLowerCase();
  return a === "y" || a === "yes";
}

/** Prompt for one line of text (the text-only replacement for an editor, which Termux may not have). */
export async function promptLine(ctx: CliContext, question: string): Promise<string | null> {
  if (!isInteractive(ctx.io)) return null;
  return (await ask(ctx, question)).trim();
}
