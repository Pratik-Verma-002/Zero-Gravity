import type { ChatBackend } from "./chat-backend";
import type { CommandInfo, OutputBlock, TerminalSummary } from "./output";
import type { ChatSession } from "./session";

export interface ParsedSlash {
  /** Lower-cased command name without the slash. Empty for a bare "/". */
  name: string;
  /** Everything after the name, trimmed. */
  args: string;
}

export interface SlashContext {
  session: ChatSession;
  backend: ChatBackend;
  version: string;
  terminal: TerminalSummary;
  runtime: { node: string; platform: string };
  now: () => Date;
}

export type CommandEffect = "exit" | "clear-screen";

export interface CommandOutcome {
  blocks: OutputBlock[];
  /** Something the chat loop must do beyond printing. */
  effect?: CommandEffect;
}

export interface SlashCommand {
  name: string;
  aliases?: readonly string[];
  summary: string;
  run(args: string, ctx: SlashContext, catalog: readonly CommandInfo[]): CommandOutcome;
}

/** Returns null for ordinary messages. Case-insensitive on the command name. */
export function parseSlashInput(line: string): ParsedSlash | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = /^\/(\S*)\s*([\s\S]*)$/.exec(trimmed);
  return { name: (match?.[1] ?? "").toLowerCase(), args: (match?.[2] ?? "").trim() };
}

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });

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
    summary: "Show session and backend status",
    run: (_args, ctx) => ({
      blocks: [
        {
          kind: "status",
          status: {
            sessionId: ctx.session.id,
            createdAt: ctx.session.createdAt,
            now: ctx.now(),
            counts: ctx.session.counts(),
            backend: ctx.backend.status(),
            terminal: ctx.terminal,
          },
        },
      ],
    }),
  },
  {
    name: "model",
    summary: "Show the configured model status",
    run: (args, ctx) => ({
      blocks: [
        { kind: "model", backend: ctx.backend.status() },
        ...(args
          ? [notice("info", "Changing the model from chat is not available yet. Use `zg config set defaultModel <name>`.")]
          : []),
      ],
    }),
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

/** Run a parsed slash command. Never throws for unknown input and never touches the backend. */
export function executeSlashCommand(
  parsed: ParsedSlash,
  ctx: SlashContext,
  commands: readonly SlashCommand[] = defaultCommands,
): CommandOutcome {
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
  return command.run(parsed.args, ctx, catalogOf(commands));
}
