import type { Message } from "../chat/message";
import type { CommandInfo, NoticeLevel, OutputBlock, StatusInfo } from "../chat/output";
import { formatClock, formatDateTime, formatDuration, sanitizeForDisplay, truncate, wrapText } from "../utils/text";
import { providerLabel } from "./banner";
import type { Style } from "./style";
import { symbolsFor } from "./symbols";

/** Everything here returns strings; nothing writes to the terminal. */
export interface RenderEnv {
  style: Style;
  width: number;
}

const INDENT = "  ";
const BODY_INDENT = "    ";

export function renderPrompt(style: Style): string {
  return `${style.cyan(symbolsFor(style.unicode).prompt)} `;
}

export function renderNotice(env: RenderEnv, level: NoticeLevel, text: string): string {
  const { style } = env;
  const sym = symbolsFor(style.unicode);
  const [mark, paint] =
    level === "error"
      ? [sym.error, style.fail]
      : level === "warn"
        ? [sym.warn, style.gold]
        : [sym.info, style.cyan];
  const lines = wrapText(sanitizeForDisplay(text), env.width - 6);
  const [first = "", ...rest] = lines;
  return [`${INDENT}${paint(mark)} ${first}`, ...rest.map((l) => `${BODY_INDENT}${l}`)].join("\n");
}

export function renderAssistantMessage(env: RenderEnv, message: Message): string {
  const { style } = env;
  const sym = symbolsFor(style.unicode);
  const header = `${INDENT}${style.accent(sym.assistant)} ${style.brand("ZERO GRAVITY")}  ${style.dim(formatClock(message.timestamp))}`;
  const body = wrapText(sanitizeForDisplay(message.content), env.width - BODY_INDENT.length - 2).map(
    (l) => `${BODY_INDENT}${l}`,
  );
  return ["", header, ...body, ""].join("\n");
}

function renderHelp(env: RenderEnv, commands: readonly CommandInfo[]): string {
  const { style } = env;
  const nameWidth = Math.max(...commands.map((c) => c.name.length + 1)) + 2;
  const rows = commands.map((c) => {
    const alias = c.aliases.length > 0 ? style.dim(` (${c.aliases.map((a) => `/${a}`).join(", ")})`) : "";
    return `${BODY_INDENT}${style.gold(`/${c.name}`.padEnd(nameWidth))}${c.summary}${alias}`;
  });
  return [
    `${INDENT}${style.bold("Commands")}`,
    ...rows,
    "",
    `${INDENT}${style.dim("Anything else you type is a chat message. Commands are case-insensitive")}`,
    `${INDENT}${style.dim("and are never sent to an AI backend.")}`,
  ].join("\n");
}

function renderHistory(env: RenderEnv, messages: readonly Message[]): string {
  const { style } = env;
  if (messages.length === 0) {
    return `${INDENT}${style.dim("No messages in this session yet.")}`;
  }
  const noun = messages.length === 1 ? "message" : "messages";
  const numWidth = String(messages[messages.length - 1]?.seq ?? 0).length;
  const prefixWidth = INDENT.length + numWidth + 2 + 9 + 1 + 5 + 2;
  const room = Math.max(10, env.width - prefixWidth);
  const rows = messages.map((m) => {
    const who = m.role === "user" ? style.cyan("you".padEnd(9)) : style.accent("assistant");
    return `${INDENT}${style.dim(String(m.seq).padStart(numWidth))}  ${who} ${style.dim(formatClock(m.timestamp))}  ${truncate(sanitizeForDisplay(m.content), room)}`;
  });
  return [`${INDENT}${style.bold(`Session history (${messages.length} ${noun})`)}`, ...rows].join("\n");
}

function kv(style: Style, key: string, value: string): string {
  return `${BODY_INDENT}${style.dim(key.padEnd(10))}${value}`;
}

function renderStatus(env: RenderEnv, s: StatusInfo): string {
  const { style } = env;
  const b = s.backend;
  const term = s.terminal;
  const modeText = [
    term.interactive ? "interactive" : "non-interactive (piped)",
    term.colorLevel === 0 ? "no colour" : `colour level ${term.colorLevel}`,
    term.unicode ? "unicode" : "ASCII",
    `${term.columns} columns`,
  ].join(", ");
  return [
    `${INDENT}${style.bold("Session")}`,
    kv(style, "ID", s.sessionId),
    kv(style, "Started", `${formatDateTime(s.createdAt)} ${style.dim(`(${formatDuration(s.now.getTime() - s.createdAt.getTime())})`)}`),
    kv(style, "Messages", `${s.counts.total} (you ${s.counts.user}, assistant ${s.counts.assistant})`),
    kv(style, "Storage", style.dim("in memory only; lost when you exit")),
    "",
    `${INDENT}${style.bold("Backend")}`,
    kv(style, "Name", b.label),
    kv(style, "Provider", b.provider ?? style.dim("not configured")),
    kv(style, "Model", b.model ?? style.dim("not configured")),
    kv(style, "State", b.ready ? style.ok("ready") : style.gold("not ready")),
    kv(style, "Detail", b.detail),
    "",
    `${INDENT}${style.bold("Terminal")}`,
    kv(style, "Mode", modeText),
  ].join("\n");
}

function renderModel(env: RenderEnv, b: OutputBlock & { kind: "model" }): string {
  const { style } = env;
  const backend = b.backend;
  return [
    `${INDENT}${style.bold("Model")}`,
    kv(style, "Provider", backend.provider === null ? style.dim("not configured") : providerLabel(backend)),
    kv(style, "Model", backend.model ?? style.dim("not configured")),
    kv(style, "State", backend.ready ? style.ok("ready") : style.gold("not connected")),
    kv(style, "Detail", backend.detail),
  ].join("\n");
}

/** Turn any command output block into printable text. */
export function renderBlock(env: RenderEnv, block: OutputBlock): string {
  switch (block.kind) {
    case "notice":
      return renderNotice(env, block.level, block.text);
    case "help":
      return renderHelp(env, block.commands);
    case "history":
      return renderHistory(env, block.messages);
    case "status":
      return renderStatus(env, block.status);
    case "model":
      return renderModel(env, block);
    case "version":
      return [
        `${INDENT}${env.style.bold("ZERO GRAVITY")} ${block.version}`,
        kv(env.style, "Node.js", block.node),
        kv(env.style, "Platform", block.platform),
      ].join("\n");
  }
}

export function renderGoodbye(env: RenderEnv): string {
  return `${INDENT}${env.style.dim("Session ended. History was in memory only and has not been saved.")}`;
}
