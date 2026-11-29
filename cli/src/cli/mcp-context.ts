import os from "node:os";
import readline from "node:readline";
import { defaultConfig, type Config } from "../config/schema";
import { McpError } from "../mcp/errors";
import { McpService } from "../mcp/service";
import { isInteractive } from "../ui/terminal";
import { ZgError } from "../utils/errors";
import type { CliContext } from "./context";
import { currentProjectRoot } from "./memory-context";

export interface McpEnv {
  svc: McpService;
  config: Config;
  projectRoot: string | null;
}

export async function openMcpEnv(ctx: CliContext, cwd = process.cwd()): Promise<McpEnv> {
  let config: Config = defaultConfig();
  try {
    config = (await ctx.manager.load()).config;
  } catch {
    /* a broken config must not block diagnostics; defaults apply */
  }
  let current = config.mcp;
  const projectRoot = await currentProjectRoot(config, cwd, os.homedir());
  const svc = new McpService({
    settings: () => current,
    update: async (next) => {
      const { config: fresh } = await ctx.manager.load();
      await ctx.manager.save({ ...fresh, mcp: next });
      current = next;
    },
    configDir: ctx.configDir,
    env: ctx.env,
    windows: ctx.platform.os === "windows",
    termux: ctx.platform.isTermux,
    projectRoot: () => projectRoot,
  });
  return { svc, config, projectRoot };
}

/** MCP errors become the CLI's normal error (message plus hint). */
export async function mcpGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof McpError) throw new ZgError(err.message, err.hint ? { hint: err.hint } : {});
    throw err;
  }
}

/** Reads one line, or resolves null when the signal aborts (so a pending prompt never keeps the process alive). */
export function lineOrAbort(ctx: CliContext, question: string, signal?: AbortSignal): Promise<string | null> {
  if (!isInteractive(ctx.io)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: ctx.io.input, output: ctx.io.output, terminal: false });
    const done = (v: string | null): void => {
      signal?.removeEventListener("abort", onAbort);
      rl.close();
      resolve(v);
    };
    const onAbort = (): void => done(null);
    signal?.addEventListener("abort", onAbort, { once: true });
    ctx.io.output.write(question);
    rl.once("line", (l) => done(l.trim()));
    rl.once("close", () => done(null));
  });
}

export async function requireMcpOn(env: McpEnv): Promise<void> {
  if (!env.svc.settings.enabled) throw new ZgError("MCP is turned off.", { hint: "Turn it on with: zg config set mcp.enabled true" });
}
