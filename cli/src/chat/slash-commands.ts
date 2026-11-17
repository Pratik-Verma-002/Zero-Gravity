import { validateModelId } from "../providers/endpoint";
import { ProviderFailure } from "../providers/errors";
import { UnknownProviderError } from "../providers/registry";
import type { ProviderError } from "../providers/types";
import type { CommandInfo, OutputBlock, TerminalSummary } from "./output";
import type { ChatRuntime } from "./runtime";
import type { ChatSession } from "./session";

export interface ParsedSlash {
  /** Lower-cased command name without the slash. Empty for a bare "/". */
  name: string;
  /** Everything after the name, trimmed. */
  args: string;
}

export interface SlashContext {
  session: ChatSession;
  chat: ChatRuntime;
  /** Aborted when the user presses Ctrl+C during a slow command such as /connect. */
  signal: AbortSignal;
  /** The `streaming` setting for this session. */
  streaming: boolean;
  version: string;
  terminal: TerminalSummary;
  runtime: { node: string; platform: string };
  now: () => Date;
}

export type CommandEffect = "exit" | "clear-screen" | "disconnect";

export interface CommandOutcome {
  blocks: OutputBlock[];
  /** Something the chat loop must do beyond printing. */
  effect?: CommandEffect;
}

export interface SlashCommand {
  name: string;
  aliases?: readonly string[];
  summary: string;
  run(args: string, ctx: SlashContext, catalog: readonly CommandInfo[]): CommandOutcome | Promise<CommandOutcome>;
}

/** Returns null for ordinary messages. Case-insensitive on the command name. */
export function parseSlashInput(line: string): ParsedSlash | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^\/(\S*)\s*([\s\S]*)$/.exec(trimmed);
  return { name: (match?.[1] ?? "").toLowerCase(), args: (match?.[2] ?? "").trim() };
}

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });

export function formatProviderError(error: ProviderError): string {
  const parts = [error.message];
  if (error.detail) parts.push(`Provider said: ${error.detail}`);
  if (error.hint) parts.push(error.hint);
  return parts.join(" ");
}

function describeFailure(err: unknown): string {
  if (err instanceof ProviderFailure) return formatProviderError(err.error);
  if (err instanceof UnknownProviderError) return err.message;
  return err instanceof Error ? err.message : "unexpected error";
}

export const defaultCommands: readonly SlashCommand[] = [
  {
    name: "help",
    summary: "Show available commands",
    run: (_args, _ctx, catalog) => ({ blocks: [{ kind: "help", commands: catalog }] }),
  },
  {
    name: "exit",
    summary: "Exit Zero Gravity",
    run: () => ({ blocks: [], effect: "exit" }),
  },
  {
    name: "quit",
    summary: "Exit Zero Gravity (same as /exit)",
    run: () => ({ blocks: [], effect: "exit" }),
  },
  {
    name: "clear",
    summary: "Clear the screen and reset this conversation",
    run: (_args, ctx) => {
      const removed = ctx.session.clear();
      return {
        effect: "clear-screen",
        blocks: [
          notice(
            "info",
            removed === 0
              ? "Screen cleared. The conversation was already empty."
              : `Screen cleared. Removed ${removed} ${removed === 1 ? "message" : "messages"} from this session.`,
          ),
        ],
      };
    },
  },
  {
    name: "history",
    summary: "Show this session's messages",
    run: (_args, ctx) => ({ blocks: [{ kind: "history", messages: ctx.session.messages }] }),
  },
  {
    name: "status",
    summary: "Show session, provider and connection status",
    run: (_args, ctx) => ({
      blocks: [
        {
          kind: "status",
          status: {
            sessionId: ctx.session.id,
            createdAt: ctx.session.createdAt,
            now: ctx.now(),
            counts: ctx.session.counts(),
            provider: ctx.chat.view,
            streaming: ctx.streaming,
            terminal: ctx.terminal,
          },
        },
      ],
    }),
  },
  {
    name: "provider",
    summary: "Show providers, or switch this session: /provider <id>",
    run: (args, ctx) => {
      const id = args.trim();
      if (id === "") return { blocks: [{ kind: "provider", view: ctx.chat.view, providers: ctx.chat.providerStatuses() }] };
      try {
        const previous = ctx.chat.view.providerId;
        const view = ctx.chat.select(id.toLowerCase());
        const blocks: OutputBlock[] = [notice("info", `Provider for this session: ${view.providerName}${view.model ? ` (${view.model})` : ""}. Saved settings were not changed; use \`zg provider use ${view.providerId}\` to make it the default.`)];
        if (view.model === null) blocks.push(notice("warn", "No model is selected yet. Use /models to see choices, then /model <id>."));
        if (ctx.session.counts().total > 0 && previous !== view.providerId) {
          blocks.push(notice("warn", `This conversation (${ctx.session.counts().total} messages) will be sent to ${view.providerName} with your next message. Use /clear first if you do not want that.`));
        }
        blocks.push({ kind: "model", view });
        return { blocks };
      } catch (err) {
        return { blocks: [notice("error", describeFailure(err))] };
      }
    },
  },
  {
    name: "model",
    summary: "Show the model, or change it for this session: /model <id>",
    run: (args, ctx) => {
      const id = args.trim();
      if (id === "") return { blocks: [{ kind: "model", view: ctx.chat.view }] };
      if (ctx.chat.backend === null) {
        return { blocks: [notice("warn", "No provider is selected, so there is no model to change. Use /provider first.")] };
      }
      const v = validateModelId(id);
      if (!v.ok) return { blocks: [notice("error", v.reason)] };
      try {
        const view = ctx.chat.setModel(v.value);
        return {
          blocks: [
            notice("info", `Model for this session: ${v.value}. It has not been verified; use /connect to check, or just send a message. Saved settings were not changed.`),
            { kind: "model", view },
          ],
        };
      } catch (err) {
        return { blocks: [notice("error", describeFailure(err))] };
      }
    },
  },
  {
    name: "models",
    summary: "List models for the current provider",
    run: async (args, ctx) => {
      const providerId = args.trim().toLowerCase() || undefined;
      try {
        const { descriptor } = providerId ? ctx.chat.known(providerId) : ctx.chat.known();
        const current = ctx.chat.view.providerId === descriptor.id ? ctx.chat.view.model : null;
        const blocks: OutputBlock[] = [];
        try {
          const { list } = await ctx.chat.listModels(descriptor.id, ctx.signal);
          blocks.push({ kind: "models", providerName: descriptor.displayName, current, list });
        } catch (err) {
          if (ctx.signal.aborted) return { blocks: [notice("warn", "Request cancelled.")] };
          blocks.push(notice("warn", `Could not fetch the live model list: ${describeFailure(err)}`));
          const { list } = ctx.chat.known(descriptor.id);
          if (list.models.length > 0) blocks.push({ kind: "models", providerName: descriptor.displayName, current, list });
        }
        return { blocks };
      } catch (err) {
        return { blocks: [notice("error", describeFailure(err))] };
      }
    },
  },
  {
    name: "connect",
    summary: "Check the connection to the current provider (real request)",
    run: async (_args, ctx) => {
      if (ctx.chat.backend === null) {
        return { blocks: [notice("warn", "No provider is selected. Use /provider <id> first.")] };
      }
      const result = await ctx.chat.connect(ctx.signal);
      if (ctx.signal.aborted) return { blocks: [notice("warn", "Request cancelled.")] };
      const blocks: OutputBlock[] = [];
      if (result.state === "connected") blocks.push(notice("info", `Connected. ${result.detail}${result.latencyMs !== undefined ? ` (${result.latencyMs} ms)` : ""}`));
      else if (result.state === "unverified") blocks.push(notice("warn", result.detail));
      else blocks.push(notice("error", `${result.error ? formatProviderError(result.error) : result.detail}`));
      if (result.modelVerified === false) blocks.push(notice("warn", "The selected model was not found in the provider's list. Use /models, then /model <id>."));
      blocks.push({ kind: "model", view: ctx.chat.view });
      return { blocks };
    },
  },
  {
    name: "disconnect",
    summary: "Return to the unconfigured state for this session",
    run: (_args, ctx) => {
      if (ctx.chat.backend === null) return { blocks: [notice("info", "Already disconnected.")] };
      ctx.chat.disconnect();
      return {
        effect: "disconnect",
        blocks: [notice("info", "Disconnected for this session. Your saved configuration and conversation history are unchanged. Use /provider <id> to connect again.")],
      };
    },
  },
  {
    name: "usage",
    summary: "Show token usage reported by the provider",
    run: (_args, ctx) => ({ blocks: [{ kind: "usage", usage: ctx.session.usageSummary(), view: ctx.chat.view }] }),
  },
  {
    name: "version",
    summary: "Show the Zero Gravity version",
    run: (_args, ctx) => ({
      blocks: [{ kind: "version", version: ctx.version, node: ctx.runtime.node, platform: ctx.runtime.platform }],
    }),
  },
];

function catalogOf(commands: readonly SlashCommand[]): CommandInfo[] {
  return commands.map((c) => ({ name: c.name, aliases: c.aliases ?? [], summary: c.summary }));
}

function findCommand(name: string, commands: readonly SlashCommand[]): SlashCommand | undefined {
  return commands.find((c) => c.name === name || c.aliases?.includes(name));
}

/** Edit distance, capped: used only to suggest a likely command for a typo. */
function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0] ?? 0;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = prev[j] ?? 0;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(above + 1, (prev[j - 1] ?? 0) + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return prev[b.length] ?? 0;
}

function suggest(name: string, commands: readonly SlashCommand[]): string | null {
  if (name === "") return null;
  let best: { name: string; score: number } | null = null;
  for (const c of commands) {
    const score = c.name.startsWith(name) ? 0 : distance(name, c.name);
    if (score <= 2 && (best === null || score < best.score)) best = { name: c.name, score };
  }
  return best?.name ?? null;
}

/** Run a parsed slash command. Never sends the text to an AI; only explicit commands (/connect, /models) contact a provider. */
export async function executeSlashCommand(
  parsed: ParsedSlash,
  ctx: SlashContext,
  commands: readonly SlashCommand[] = defaultCommands,
): Promise<CommandOutcome> {
  const command = findCommand(parsed.name, commands);
  if (!command) {
    const shown = parsed.name === "" ? "/" : `/${parsed.name}`;
    const guess = suggest(parsed.name, commands);
    return {
      blocks: [
        notice(
          "warn",
          `Unknown command ${shown}.${guess ? ` Did you mean /${guess}?` : ""} Type /help to see available commands. ` +
            "Lines starting with / are never sent as messages.",
        ),
      ],
    };
  }
  try {
    return await command.run(parsed.args, ctx, catalogOf(commands));
  } catch (err) {
    return { blocks: [notice("error", describeFailure(err))] };
  }
}
