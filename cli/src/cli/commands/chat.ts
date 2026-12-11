import path from "node:path";
import { Prompter } from "../prompter";
import { runProviderSetup } from "../setup";
import os from "node:os";
import type { Command } from "commander";
import { runChat } from "../../chat/chat-loop";
import { ChatRuntime } from "../../chat/runtime";
import { defaultConfig } from "../../config/schema";
import { setConfigValue } from "../../config/keys";
import { ProviderFailure } from "../../providers/errors";
import { UnknownProviderError } from "../../providers/registry";
import { formatProviderError } from "../../chat/slash-commands";
import { ChatSession } from "../../chat/session";
import type { Config } from "../../config/schema";
import { VERSION } from "../../core/version";
import { describePlatform } from "../../platform/detect";
import { createStyle } from "../../ui/style";
import { isInteractive } from "../../ui/terminal";
import { ZgError } from "../../utils/errors";
import type { CliContext } from "../context";
import { backendFactory } from "../ext-context";
import { currentProjectRoot } from "../memory-context";

/** Start the interactive chat. Shared by `zg` (no arguments) and `zg chat`. */
export async function launchChat(ctx: CliContext, opts: { resume?: string } = {}): Promise<void> {
  const notices: string[] = [];
  let config: Config = defaultConfig();

  // A broken config file must not stop chat from opening; surface it and use defaults.
  try {
    const loaded = await ctx.manager.load();
    config = loaded.config;
    if (loaded.migratedFrom !== undefined) {
      notices.push(`Your config file is version ${loaded.migratedFrom}; it was read as the current version in memory and not rewritten.`);
    }
  } catch (err) {
    const reason = err instanceof ZgError ? err.message : "the file could not be read";
    notices.push(`Configuration problem: ${reason}. Using defaults. Run \`zg doctor\` for details.`);
  }

  if (config.defaultProvider === null && isInteractive(ctx.io) && ctx.env["ZG_NO_SETUP"] !== "1") {
    const p = new Prompter(ctx.io);
    let go = false;
    try {
      go = ["", "y", "yes"].includes((await p.ask("No AI provider is set up yet. Set one up now? [Y/n] ")).toLowerCase());
    } catch {
      go = false;
    } finally {
      p.close();
    }
    if (go) {
      const r = await runProviderSetup(ctx, { firstRun: true });
      if (r.configured) config = (await ctx.manager.load()).config;
    }
  }

  const chat = new ChatRuntime({ config, env: ctx.credentialEnv, fetch: ctx.fetch, timeoutMs: config.network.requestTimeoutSeconds * 1000 });
  if (config.defaultProvider !== null) {
    try {
      chat.select(config.defaultProvider, config.defaultModel);
    } catch (err) {
      // Selecting the saved provider failed (unknown id, incomplete custom endpoint, ...). Stay unconfigured; never guess.
      const why =
        err instanceof ProviderFailure ? formatProviderError(err.error) : err instanceof UnknownProviderError ? err.message : err instanceof Error ? err.message : "unknown problem";
      notices.push(`Could not use the saved provider "${config.defaultProvider}": ${why}`);
    }
  }

  await runChat({
    input: ctx.io.input,
    output: ctx.io.output,
    interactive: isInteractive(ctx.io),
    style: createStyle(ctx.platform.terminal, config.theme),
    chat,
    streaming: config.streaming,
    config,
    session: new ChatSession(),
    version: VERSION,
    terminal: ctx.platform.terminal,
    runtime: { node: ctx.platform.node.version, platform: `${describePlatform(ctx.platform)} (${ctx.platform.rawArch})` },
    notices,
    customCommands: { globalDir: path.join(ctx.configDir, "commands") },
    workspace: { cwd: process.cwd(), homedir: os.homedir(), dataDir: ctx.configDir },
    memory: {
      dataDir: ctx.configDir,
      os: ctx.platform.os,
      resume: opts.resume ?? null,
      saveSetting: async (key, value) => {
        const { config: current } = await ctx.manager.load();
        await ctx.manager.save(setConfigValue(current, key, String(value)));
      },
    },
    advanced: { dataDir: ctx.configDir, os: ctx.platform.os, env: ctx.env },
    security: { dataDir: ctx.configDir, os: ctx.platform.os, env: ctx.env },
    mcp: {
      dataDir: ctx.configDir,
      os: ctx.platform.os,
      isTermux: ctx.platform.isTermux,
      env: ctx.env,
      save: async (next) => {
        const { config: current } = await ctx.manager.load();
        await ctx.manager.save({ ...current, mcp: next });
      },
    },
    extensions: { dataDir: ctx.configDir, os: ctx.platform.os, termux: ctx.platform.isTermux, env: ctx.env, projectRoot: await currentProjectRoot(config, process.cwd(), os.homedir()), backendFor: backendFactory(ctx, config) },
    exec: { platform: { os: ctx.platform.os, isTermux: ctx.platform.isTermux }, env: ctx.env, customEnvVar: config.customEndpoint?.envVar ?? null },
  });
}

export function registerChat(program: Command, ctx: CliContext): void {
  program
    .command("chat")
    .description("Start the interactive chat (same as running `zg` with no arguments)")
    .action(() => launchChat(ctx));
}
