import type { Message } from "../chat/message";
import type { CommandInfo, NoticeLevel, OutputBlock, StatusInfo } from "../chat/output";
import { formatClock, formatDateTime, formatDuration, sanitizeForDisplay, truncate, wrapText } from "../utils/text";
import { connectionLabel } from "./banner";
import type { ProviderView } from "../chat/view";
import type { ProviderStatus } from "../providers/registry";
import type { ModelList, TokenUsage } from "../providers/types";
import type { UsageSummary } from "../chat/session";
import type { Style } from "./style";
import { renderPlan, renderProgress, renderTaskList, renderTaskSummary } from "./agent-renderer";
import { renderCommandPreview } from "./exec-renderer";
import { renderFsView } from "./fs-renderer";
import { renderGitOperation, renderGitResult, renderGitView } from "./git-renderer";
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
    `${INDENT}${style.dim("and are never sent to an AI provider.")}`,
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

function kv(style: Style, key: string, value: string, width = 10): string {
  return `${BODY_INDENT}${style.dim(key.padEnd(width))}${value}`;
}

function renderStatus(env: RenderEnv, s: StatusInfo): string {
  const { style } = env;
  const v = s.provider;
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
    `${INDENT}${style.bold("Provider")}`,
    kv(style, "Name", v.providerId === null ? style.dim("not configured") : v.providerName),
    kv(style, "Model", v.model ?? style.dim("none")),
    kv(style, "State", connectionLabel(style, v)),
    kv(style, "Streaming", v.providerId === null ? style.dim("n/a") : s.streaming && v.supportsStreaming ? "on" : "off"),
    kv(style, "Detail", v.detail),
    "",
    `${INDENT}${style.bold("Terminal")}`,
    kv(style, "Mode", modeText),
  ].join("\n");
}

function renderModel(env: RenderEnv, view: ProviderView): string {
  const { style } = env;
  return [
    `${INDENT}${style.bold("Model")}`,
    kv(style, "Provider", view.providerId === null ? style.dim("not configured") : view.providerName),
    kv(style, "Model", view.model ?? style.dim("none selected")),
    kv(style, "State", connectionLabel(style, view)),
    kv(style, "Detail", view.detail),
  ].join("\n");
}

const READINESS_TEXT: Record<ProviderStatus["readiness"], string> = {
  ready: "ready",
  "missing-credentials": "key missing",
  "invalid-credentials-format": "key malformed",
  "needs-config": "needs setup",
};

function renderProvider(env: RenderEnv, view: ProviderView, providers: readonly ProviderStatus[]): string {
  const { style } = env;
  const idWidth = Math.max(...providers.map((p) => p.id.length)) + 2;
  const rows = providers.map((p) => {
    const active = p.id === view.providerId;
    const mark = active ? style.cyan(symbolsFor(style.unicode).prompt) : " ";
    const ready = p.readiness === "ready" ? style.ok(READINESS_TEXT[p.readiness]) : style.gold(READINESS_TEXT[p.readiness]);
    return `${INDENT}${mark} ${style.gold(p.id.padEnd(idWidth))}${p.displayName}  ${style.dim("-")} ${ready}`;
  });
  return [
    `${INDENT}${style.bold("Providers")}  ${style.dim("(session selection; status is local, no network used)")}`,
    ...rows,
    "",
    renderModel(env, view),
    "",
    `${INDENT}${style.dim("Switch for this session: /provider <id>. Make it the default: zg provider use <id>.")}`,
  ].join("\n");
}

const SOURCE_TITLE: Record<ModelList["source"], string> = {
  known: "Known identifiers (static list bundled with zg, not verified for your account)",
  live: "Live list from the provider's API",
  local: "Installed locally",
};

function renderModels(env: RenderEnv, providerName: string, current: string | null, list: ModelList): string {
  const { style } = env;
  const rows = list.models.length === 0 ? [`${BODY_INDENT}${style.dim("(none)")}`] : list.models.map((m) => `${BODY_INDENT}${m.id === current ? style.cyan(`${symbolsFor(style.unicode).prompt} ${m.id}`) : `  ${m.id}`}`);
  return [`${INDENT}${style.bold(`${providerName}: ${SOURCE_TITLE[list.source]}`)}`, ...rows, `${INDENT}${style.dim(list.note)}`].join("\n");
}

function fmt(n: number | undefined): string {
  return n === undefined ? "n/a" : n.toLocaleString("en-US");
}

export function formatUsageLine(usage: TokenUsage | undefined, unicode = true): string {
  if (!usage) return "token usage not reported";
  const dot = unicode ? " · " : " | ";
  const parts: string[] = [];
  if (usage.inputTokens !== undefined) parts.push(`${fmt(usage.inputTokens)} in`);
  if (usage.outputTokens !== undefined) parts.push(`${fmt(usage.outputTokens)} out`);
  if (usage.totalTokens !== undefined) parts.push(`${fmt(usage.totalTokens)} total`);
  return parts.length ? `tokens: ${parts.join(dot)}` : "token usage not reported";
}

function renderUsage(env: RenderEnv, usage: UsageSummary, view: ProviderView): string {
  const { style } = env;
  const dot = style.unicode ? " · " : " | ";
  const lines = [`${INDENT}${style.bold("Token usage")}  ${style.dim("(as reported by the provider; may be approximate)")}`];
  if (usage.requests === 0) return [...lines, `${BODY_INDENT}${style.dim("No completed requests yet in this session.")}`].join("\n");
  lines.push(kv(style, "Provider", view.providerId === null ? style.dim("not configured") : `${view.providerName}${view.model ? `${dot}${view.model}` : ""}`));
  lines.push(kv(style, "Requests", `${usage.requests} completed (${usage.reportedRequests} reported usage)`));
  lines.push(kv(style, "Last", usage.last ? formatUsageLine(usage.last, style.unicode).replace(/^tokens: /, "") : style.dim("not reported")));
  if (usage.reportedRequests > 0) {
    lines.push(kv(style, "Session", `${fmt(usage.totals.inputTokens)} in${dot}${fmt(usage.totals.outputTokens)} out${dot}${fmt(usage.totals.totalTokens)} total`));
  }
  if (usage.reportedRequests < usage.requests) lines.push(`${BODY_INDENT}${style.dim("Some requests did not report usage; totals cover only those that did.")}`);
  if (usage.estimatedInput.requests > 0) {
    lines.push(kv(style, "Estimated", `${fmt(usage.estimatedInput.total)} prompt tokens over ${usage.estimatedInput.requests} request${usage.estimatedInput.requests === 1 ? "" : "s"}${dot}zg's own estimate, not provider-reported`));
  }
  return lines.join("\n");
}

function bar(style: Style, percent: number, width = 24): string {
  const filled = Math.max(0, Math.min(width, Math.round((Math.min(percent, 100) / 100) * width)));
  const [on, off] = style.unicode ? ["█", "░"] : ["#", "-"];
  const paint = percent >= 100 ? style.fail : percent >= 85 ? style.gold : style.cyan;
  return `${paint(on.repeat(filled))}${style.dim(off.repeat(width - filled))}`;
}

const KIND_LABEL = { estimate: "estimated", calibrated: "estimated, adjusted by the provider's earlier reports", reported: "reported by the provider" } as const;

const kv14 = (style: Style, key: string, value: string): string => kv(style, key, value, 14);

function renderContext(env: RenderEnv, b: Extract<OutputBlock, { kind: "context" }>): string {
  const { style } = env;
  const dot = style.unicode ? " · " : " | ";
  const { status, policy, compaction, usage } = b;
  const budget = status.budget;
  const lines = [`${INDENT}${style.bold("Context")}  ${style.dim("(sizes are token counts; the next request is estimated, not exact)")}`];
  lines.push(kv14(style, "Provider", b.view.providerId === null ? style.dim("not configured") : `${b.view.providerName}${b.view.model ? `${dot}${b.view.model}` : ""}`));
  lines.push(kv14(style, "Window", `${fmt(budget.windowSize)} tokens${dot}${fmt(budget.replyReserve)} reserved for the reply`));
  lines.push(kv14(style, "In use", `${bar(style, budget.percent)} ${budget.percent.toFixed(budget.percent < 10 ? 1 : 0)}%  about ${fmt(budget.used)} of ${fmt(budget.usable)}`));
  lines.push(kv14(style, "Basis", style.dim(KIND_LABEL[budget.kind])));
  const levelText =
    budget.level === "ok"
      ? style.ok("within limits")
      : budget.level === "warn"
        ? style.gold(`above the ${policy.warnAtPercent}% warning threshold`)
        : budget.level === "compact"
          ? style.gold(`above the ${policy.compactAtPercent}% compaction threshold`)
          : style.fail("over the limit: new messages will not be sent");
  lines.push(kv14(style, "Status", levelText));
  lines.push(kv14(style, "Messages", `${status.messages} active${status.archived > 0 ? `${dot}${status.archived} archived by compaction (not sent)` : ""}${b.hasSystemPrompt ? `${dot}system prompt set` : ""}`));
  if (status.calibrationRatio !== null) lines.push(kv14(style, "Calibration", style.dim(`estimates scaled x${status.calibrationRatio.toFixed(2)} from ${status.calibrationSamples} reported request${status.calibrationSamples === 1 ? "" : "s"}`)));
  lines.push(
    kv14(
      style,
      "Reported",
      usage.last?.inputTokens !== undefined ? `last request used ${fmt(usage.last.inputTokens)} input tokens (provider-reported)` : style.dim("no provider-reported usage yet"),
    ),
  );
  if (compaction) {
    lines.push(kv14(style, "Compaction", `${compaction.compactions}x${dot}${compaction.compactedMessages} messages${dot}${compaction.methods.map((m) => (m === "ai-summary" ? "AI summary" : "excerpts only")).join(" + ")}${dot}note about ${fmt(status.compactionNoteTokens)} tokens`));
  } else {
    lines.push(kv14(style, "Compaction", policy.compactionEnabled ? style.dim("not used in this session") : style.dim("turned off (context.compaction.enabled)")));
  }
  if (policy.compactionEnabled && status.plan) lines.push(`${BODY_INDENT}${style.dim(`/compact would target ${status.plan.count} older messages (about ${fmt(status.plan.estimatedTokens)} tokens). Nothing is changed until you run it.`)}`);
  return lines.join("\n");
}

function renderCompactPlan(env: RenderEnv, b: Extract<OutputBlock, { kind: "compact-plan" }>): string {
  const { style } = env;
  const dot = style.unicode ? " · " : " | ";
  const lines = [`${INDENT}${style.bold("Compaction preview")}  ${style.dim("(nothing has been changed)")}`];
  lines.push(kv14(style, "Would compact", `${b.plan.count} oldest messages (about ${fmt(b.plan.estimatedTokens)} tokens, estimated)`));
  lines.push(kv14(style, "Kept as is", `the most recent ${b.plan.keep} messages, including your latest request`));
  lines.push(kv14(style, "Original text", "moved to the session archive, not deleted; it is just no longer sent"));
  lines.push("");
  lines.push(`${BODY_INDENT}${style.gold("/compact ai")}       ask ${b.view.providerId === null ? "the connected provider's model" : `${b.view.providerName}${b.view.model ? ` (${b.view.model})` : ""}`} to summarise them`);
  lines.push(`${BODY_INDENT}${style.dim(`${dot}sends those ${b.plan.count} messages to the provider; the summary is AI-written and may omit details`)}`);
  lines.push(`${BODY_INDENT}${style.gold("/compact excerpt")}  keep only your own earlier messages (shortened if long), no AI involved`);
  lines.push(`${BODY_INDENT}${style.dim(`${dot}not a summary: the assistant's earlier replies are dropped from what is sent`)}`);
  return lines.join("\n");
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
      return renderModel(env, block.view);
    case "provider":
      return renderProvider(env, block.view, block.providers);
    case "models":
      return renderModels(env, block.providerName, block.current, block.list);
    case "usage":
      return renderUsage(env, block.usage, block.view);
    case "context":
      return renderContext(env, block);
    case "compact-plan":
      return renderCompactPlan(env, block);
    case "task-plan":
      return renderPlan(env, block.task, block.unavailable, block.approvalMode);
    case "task-status":
      return renderProgress(env, block.progress);
    case "tasks":
      return renderTaskList(env, block.tasks, block.activeId);
    case "raw":
      return block.text;
    case "command-preview":
      return renderCommandPreview(env, block.preview, block.needsConfirm, { manual: block.manual });
    case "git-view":
      return renderGitView(env, block.view);
    case "git-operation":
      return renderGitOperation(env, block.preview, { manual: block.manual });
    case "git-result":
      return renderGitResult(env, block.title, block.lines);
    case "fs-view":
      return renderFsView(env, block.title, block.lines, { diff: block.diff, ...(block.footer ? { footer: block.footer } : {}) });
    case "task-summary":
      return renderTaskSummary(env, block.summary);
    case "version":
      return [
        `${INDENT}${env.style.bold("ZERO GRAVITY")} ${block.version}`,
        kv(env.style, "Node.js", block.node),
        kv(env.style, "Platform", block.platform),
      ].join("\n");
  }
}

export function renderGoodbye(env: RenderEnv, saved: string | null = null): string {
  return `${INDENT}${env.style.dim(saved ? `Session ended. ${saved}` : "Session ended. History was in memory only and has not been saved.")}`;
}
