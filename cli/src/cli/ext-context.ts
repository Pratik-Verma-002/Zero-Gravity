import os from "node:os";
import { defaultConfig, type Config } from "../config/schema";
import { VERSION } from "../core/version";
import { describeExtensionError, ExtensionError } from "../extensions/errors";
import { ExtensionService } from "../extensions/service";
import type { ChatBackend } from "../providers/backend";
import { describeProviderStatus, getProvider } from "../providers/registry";
import { ZgError } from "../utils/errors";
import type { CliContext } from "./context";
import { currentProjectRoot } from "./memory-context";

export interface ExtEnv {
  svc: ExtensionService;
  config: Config;
  projectRoot: string | null;
  backend: ChatBackend | null;
}

/**
 * Builds a backend for a named provider, or null when it is unknown or not ready (no key, incomplete endpoint).
 * It never reads or prints a credential: readiness comes from the provider's own local status check.
 */
export function backendFactory(ctx: CliContext, config: Config): (provider: string, model: string | null) => Promise<ChatBackend | null> {
  return (provider, model) => {
    const desc = getProvider(provider);
    if (!desc) return Promise.resolve(null);
    const status = describeProviderStatus(desc, config, ctx.credentialEnv);
    if (status.readiness !== "ready") return Promise.resolve(null);
    try {
      return Promise.resolve(desc.createBackend({ config, env: ctx.credentialEnv, fetch: ctx.fetch, model, timeoutMs: config.network.requestTimeoutSeconds * 1000 }));
    } catch {
      return Promise.resolve(null);
    }
  };
}

export async function openExtEnv(ctx: CliContext, cwd = process.cwd()): Promise<ExtEnv> {
  let config: Config = defaultConfig();
  try {
    config = (await ctx.manager.load()).config;
  } catch {
    /* a broken config must not block looking at extensions; defaults apply */
  }
  const projectRoot = await currentProjectRoot(config, cwd, os.homedir());
  const make = backendFactory(ctx, config);
  const backend = config.defaultProvider ? await make(config.defaultProvider, config.defaultModel) : null;
  const svc = new ExtensionService({
    dataDir: ctx.configDir,
    os: ctx.platform.os,
    termux: ctx.platform.isTermux,
    env: ctx.env,
    projectRoot,
    zgVersion: VERSION,
    settings: () => config.extensions,
    config: () => config,
    currentBackend: () => backend,
    backendFor: make,
  });
  await svc.refresh();
  return { svc, config, projectRoot, backend };
}

/** Extension errors become the CLI's normal error (message plus hint). */
export async function extGuard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ExtensionError) throw new ZgError(err.message, err.hint ? { hint: err.hint } : {});
    throw err;
  }
}

export { describeExtensionError };

export function requireOn(env: ExtEnv, kind: "skills" | "plugins" | "agents"): void {
  if (!env.config.extensions[kind].enabled) {
    throw new ZgError(`${kind[0]!.toUpperCase()}${kind.slice(1)} are turned off.`, { hint: `Turn them on with: zg config set extensions.${kind}.enabled true` });
  }
}
