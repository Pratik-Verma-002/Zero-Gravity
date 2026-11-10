import type { Command } from "commander";
import { UnconfiguredBackend } from "../../chat/backends/unconfigured-backend";
import { runChat } from "../../chat/chat-loop";
import { ChatSession } from "../../chat/session";
import type { Config } from "../../config/schema";
import { VERSION } from "../../core/version";
import { describePlatform } from "../../platform/detect";
import { createStyle } from "../../ui/style";
import { isInteractive } from "../../ui/terminal";
import { ZgError } from "../../utils/errors";
import type { CliContext } from "../context";

/** Start the interactive chat. Shared by `zg` (no arguments) and `zg chat`. */
export async function launchChat(ctx: CliContext): Promise<void> {
  const notices: string[] = [];
  let provider: string | null = null;
  let model: string | null = null;
  let theme: Config["theme"] = "default";

  // A broken config file must not stop chat from opening; surface it and use defaults.
  try {
    const { config } = await ctx.manager.load();
    provider = config.defaultProvider;
    model = config.defaultModel;
    theme = config.theme;
  } catch (err) {
    const reason = err instanceof ZgError ? err.message : "the file could not be read";
    notices.push(`Configuration problem: ${reason}. Using defaults. Run \`zg doctor\` for details.`);
  }

  await runChat({
    input: ctx.io.input,
    output: ctx.io.output,
    interactive: isInteractive(ctx.io),
    style: createStyle(ctx.platform.terminal, theme),
    backend: new UnconfiguredBackend({ provider, model }),
    session: new ChatSession(),
    version: VERSION,
    terminal: ctx.platform.terminal,
    runtime: { node: ctx.platform.node.version, platform: `${describePlatform(ctx.platform)} (${ctx.platform.rawArch})` },
    notices,
  });
}

export function registerChat(program: Command, ctx: CliContext): void {
  program
    .command("chat")
    .description("Start the interactive chat (same as running `zg` with no arguments)")
    .action(() => launchChat(ctx));
}
