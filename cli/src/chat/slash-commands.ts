import { AiSummaryCompactor, ExcerptCompactor, planCompaction } from "../context/compaction";
import { ContextError } from "../context/context-errors";
import type { ContextManager } from "../context/context-manager";
import { policyFromSettings } from "../context/context-policy";
import type { AgentController } from "../agent/agent-controller";
import type { Workspace } from "../filesystem/workspace";
import type { AgentSettings, ApprovalMode, ContextSettings, ExecutionSettings, FilesystemSettings, GitSettings, NetworkSettings } from "../config/schema";
import { fsCommands } from "./fs-commands";
import { execCommands } from "./exec-commands";
import type { ExecController } from "./exec-session";
import type { GitController } from "./git-session";
import type { MemoryController } from "./memory-session";
import { memoryCommands } from "./memory-commands";
import { mcpCommands } from "./mcp-commands";
import { extCommands } from "./ext-commands";
import { advCommands } from "./adv-commands";
import { secCommands } from "./sec-commands";
import type { ReportEnv } from "../security/report";
import type { AdvancedService } from "../workflows/service";
import type { ExtensionService } from "../extensions/service";
import type { McpService } from "../mcp/service";
import { gitCommands } from "./git-commands";
import type { Style } from "../ui/style";
import { agentCommands } from "./agent-commands";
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
  context: ContextManager;
  agent: AgentController;
  /** The project workspace for file access, or null when file access is not set up. */
  workspace: Workspace | null;
  /** Command execution (preview, approval, run), or null when there is no project folder. */
  exec: ExecController | null;
  /** Git inspection and approved changes, or null when there is no project folder. */
  git: GitController | null;
  memory: MemoryController | null;
  /** MCP servers and integrations (Phase 10), or absent when not set up. */
  mcp?: McpService | null;
  /** Skills, plugins and custom agents (Phase 11). */
  ext?: ExtensionService | null;
  /** Code intelligence, review, refactoring, tests and docs (Phase 12). */
  adv?: AdvancedService | null;
  /** The security engine and what it reports (Phase 13). */
  sec?: ReportEnv | null;
  /** Prints a line immediately (live command output). Absent in tests that only inspect returned blocks. */
  live?: { write: (text: string) => void; style: Style; width: () => number };
  settings: { context: ContextSettings; network: NetworkSettings; approvalMode: ApprovalMode; agent: AgentSettings; filesystem: FilesystemSettings; execution: ExecutionSettings; git: GitSettings };
  /** Standing instructions from config, if any. */
  systemPrompt: string | null;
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
  if (err instanceof ContextError) return err.hint ? `${err.message} ${err.hint}` : err.message;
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
    name: "settings",
    summary: "Show the main settings (read-only; change them with zg config)",
    run: (_args, ctx) => {
      const c = ctx.settings;
      const v = ctx.chat.view;
      const on = (b: boolean): string => (b ? "on" : "off");
      return {
        blocks: [
          {
            kind: "fs-view",
            title: "SETTINGS",
            lines: [
              `Provider:         ${v.providerId === null ? "not set" : v.providerName}${v.model ? ` (${v.model})` : ""}`,
              `Streaming:        ${on(ctx.streaming)}`,
              `Approval mode:    ${c.approvalMode}`,
              `Context window:   ${c.context.windowSize} tokens`,
              `Agent:            ${on(c.agent.enabled)}`,
              `File backups:     ${on(c.filesystem.backups)}`,
              `Run commands:     ${c.execution.permission}`,
              `Git changes:      ${c.git.permission}`,
            ],
            diff: false,
            footer: "Change settings with `zg config`. API keys are never stored in settings.",
          },
        ],
      };
    },
  },
  {
    name: "links",
    summary: "Show where to find the documentation and the project",
    run: () => ({
      blocks: [
        {
          kind: "fs-view",
          title: "DOCS AND LINKS",
          lines: [
            "Documentation: https://github.com/Pratik-Verma-002/Zero-Gravity/tree/main/docs",
            "Source code:   https://github.com/Pratik-Verma-002/Zero-Gravity",
            "npm package:   https://www.npmjs.com/package/@zero-gravity/zero-gravity",
            "In this terminal: /help lists commands; zg --help lists the zg subcommands.",
          ],
          diff: false,
          footer: "These are plain links. zg does not open a browser or contact them.",
        },
      ],
    }),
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
    aliases: ["new"],
    summary: "Clear the screen and start a new conversation (and reset its tasks)",
    run: (_args, ctx) => {
      const removed = ctx.session.clear();
      ctx.context.resetWarnings();
      ctx.agent.reset();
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
    summary: "Show this session's messages (/history archive: messages removed by /compact)",
    run: (args, ctx) => {
      if (args.trim().toLowerCase() === "archive") {
        const archived = ctx.session.archive;
        if (archived.length === 0) return { blocks: [notice("info", "Nothing has been archived. /compact moves older messages here; they are not sent to the provider.")] };
        return { blocks: [notice("info", `Messages removed from the active conversation by /compact (${archived.length}). They are not sent to the provider.`), { kind: "history", messages: archived }] };
      }
      return { blocks: [{ kind: "history", messages: ctx.session.messages }] };
    },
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
    name: "context",
    summary: "Show context size, limits and compaction status",
    run: (_args, ctx) => {
      const view = ctx.chat.view;
      const status = ctx.context.status(view.providerId ?? "none", view.model, ctx.systemPrompt);
      return {
        blocks: [{ kind: "context", status, policy: policyFromSettings(ctx.settings.context), compaction: ctx.session.compaction, usage: ctx.session.usageSummary(), view, hasSystemPrompt: ctx.systemPrompt !== null }],
      };
    },
  },
  {
    name: "compact",
    summary: "Free context space: /compact (preview), /compact ai, /compact excerpt",
    run: async (args, ctx) => {
      const policy = policyFromSettings(ctx.settings.context);
      const mode = args.trim().toLowerCase();
      if (!policy.compactionEnabled) return { blocks: [notice("warn", "Compaction is turned off. Turn it on with: zg config set context.compaction.enabled true")] };
      if (mode === "") {
        const plan = planCompaction(ctx.session.messages, policy.keepRecentMessages);
        if (!plan) return { blocks: [notice("info", `Nothing to compact yet: the most recent ${policy.keepRecentMessages} messages are always kept, and there are not enough older ones.`)] };
        return { blocks: [{ kind: "compact-plan", plan, policy, view: ctx.chat.view, compaction: ctx.session.compaction }] };
      }
      if (mode !== "ai" && mode !== "excerpt") return { blocks: [notice("warn", "Usage: /compact (preview), /compact ai, or /compact excerpt.")] };
      try {
        let compactor;
        if (mode === "ai") {
          const backend = ctx.chat.backend;
          if (backend === null) return { blocks: [notice("warn", "No provider is connected, so there is no AI model to write a summary. Nothing was changed. Use /provider first, or /compact excerpt (no AI needed).")] };
          compactor = new AiSummaryCompactor(backend, ctx.settings.network.requestTimeoutSeconds * 1000);
        } else {
          compactor = new ExcerptCompactor();
        }
        const done = await ctx.context.compact(compactor, ctx.signal);
        const how = done.method === "ai-summary" ? "Summarised by the AI model (the summary may omit or distort details)" : "Kept your own earlier messages as excerpts (not a summary; assistant replies are no longer sent)";
        return {
          blocks: [
            notice("info", `Compacted ${done.compacted} older messages. ${how}. The most recent ${done.kept} messages are unchanged, and the originals are kept in this session's archive (see /history archive).`),
          ],
        };
      } catch (err) {
        if (ctx.signal.aborted) return { blocks: [notice("warn", "Compaction cancelled. Nothing was changed.")] };
        return { blocks: [notice(err instanceof ContextError && err.code === "nothing-to-compact" ? "info" : "error", describeFailure(err))] };
      }
    },
  },
  ...agentCommands,
  ...fsCommands,
  ...execCommands,
  ...gitCommands,
  ...memoryCommands,
  ...mcpCommands,
  ...extCommands,
  ...advCommands,
  ...secCommands,
  {
    name: "usage",
    summary: "Show token usage (provider-reported, and zg's estimates separately)",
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

/** The commands the chat offers, for the composer's suggestion panel. */
export function defaultCatalog(): CommandInfo[] {
  return catalogOf(defaultCommands);
}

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
