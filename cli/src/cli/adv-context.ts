import os from "node:os";
import { defaultConfig, type Config } from "../config/schema";
import { CommandEngine, type PlatformFacts } from "../execution/command-engine";
import { openWorkspace } from "../filesystem/workspace";
import { GitManager } from "../git/git-manager";
import { GitRunner } from "../git/git-runner";
import { ZgError } from "../utils/errors";
import { AdvancedError, type AdvancedService } from "../workflows/service";
import { createAdvancedService } from "../workflows/factory";
import { backendFactory } from "./ext-context";
import type { CliContext } from "./context";
import { openSecurity } from "../security/factory";

export interface AdvEnv {
  svc: AdvancedService;
  config: Config;
  root: string;
}

/** Opens the current project for the advanced commands. Refuses (with a hint) outside a project, like the chat does. */
export async function openAdvanced(ctx: CliContext, cwd = process.cwd()): Promise<AdvEnv> {
  let config: Config = defaultConfig();
  try {
    config = (await ctx.manager.load()).config;
  } catch {
    /* a broken config must not block read-only analysis; defaults apply */
  }
  const ws = await openWorkspace({ cwd, homedir: os.homedir(), dataDir: ctx.configDir }, () => config.filesystem, () => config.approvalMode);
  if (!ws.manager) throw new ZgError(ws.problem ?? "No project folder was found.", { hint: "Run this inside a project folder (one with .git, package.json, etc.)." });
  const fsm = ws.manager;
  const secEngine = (await openSecurity({ configDir: ctx.configDir, projectRoot: fsm.root, settings: () => config.security })).engine;
  fsm.setSecurity(secEngine);
  const platform: PlatformFacts = { os: ctx.platform.os, isTermux: ctx.platform.isTermux };
  let git: GitManager | null = null;
  const gitFor = (): GitManager => {
    if (!git) {
      const engine = new CommandEngine({ validator: fsm.validator, settings: () => config.execution, approvalMode: () => config.approvalMode, platform, env: ctx.env });
      engine.setSecurity(secEngine);
      git = new GitManager({ runner: new GitRunner({ engine, settings: () => config.git, windows: platform.os === "windows" }), settings: () => config.git, approvalMode: () => config.approvalMode, projectRoot: fsm.root, readFile: async (p) => (await fsm.readForModel(p)).content, fileHash: async (p) => (await fsm.readForModel(p).catch(() => null))?.hash ?? null });
    }
    return git;
  };
  let backend: Awaited<ReturnType<ReturnType<typeof backendFactory>>> = null;
  if (config.defaultProvider) backend = await backendFactory(ctx, config)(config.defaultProvider, config.defaultModel);
  const svc = await createAdvancedService({ fs: fsm, dataDir: ctx.configDir, os: ctx.platform.os, env: ctx.env, config: () => config, backend: () => backend, git: gitFor, width: () => (ctx.io.output as { columns?: number }).columns ?? 80 });
  return { svc, config, root: fsm.root };
}

/** Advanced errors become the CLI's normal error (message plus hint). */
export async function advGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AdvancedError) throw new ZgError(err.message, err.hint ? { hint: err.hint } : {});
    throw err;
  }
}
