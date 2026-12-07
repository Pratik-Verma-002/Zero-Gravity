import { CONNECTION_LABEL, type ProviderView } from "../../chat/view";
import type { Style } from "../style";
import { symbolsFor } from "../symbols";
import { BIG_TITLE_WIDTH, bigTitle, logo } from "./art";
import { box, clip, padTo, sideBySide, visibleWidth } from "./panel";

/** A "button" on the welcome screen. `command` is the slash command it stands for (null = just type below). */
export interface WelcomeAction {
  label: string;
  command: string | null;
  hint: string;
}

/** Every button maps to something that really exists. Tests check these against the command catalog. */
export const WELCOME_ACTIONS: readonly WelcomeAction[] = [
  { label: "Ask AI", command: null, hint: "type a question" },
  { label: "Manage Project", command: "/project", hint: "/project" },
  { label: "Run Command", command: "/exec", hint: "/exec" },
  { label: "Explore Features", command: "/help", hint: "/help" },
  { label: "View Docs", command: "/links", hint: "/links" },
];

/** Quick Tips: real commands only. */
export const WELCOME_TIPS: readonly { command: string; text: string }[] = [
  { command: "/help", text: "All commands" },
  { command: "/provider", text: "Pick provider" },
  { command: "/project", text: "Project folder" },
  { command: "/links", text: "Docs & links" },
];

/** Columns the whole layout is indented by (the sidebar, in the full layout). */
export function welcomeIndent(tier: WelcomeTier): number {
  return tier === "full" ? 5 : tier === "medium" ? 1 : 0;
}

export const PLACEHOLDER = "What would you like to do?";

export interface WelcomeInfo {
  version: string;
  sessionId: string;
  view: ProviderView;
  width: number;
  /** Terminal height, or null when unknown. */
  rows: number | null;
}

export type WelcomeTier = "full" | "medium" | "compact";

/** Pick a layout for the terminal size. Compact means: use the plain startup screen. */
export function welcomeTier(width: number, rows: number | null): WelcomeTier {
  const h = rows ?? 40;
  if (width >= 76 && h >= 26) return "full";
  if (width >= 40 && h >= 20) return "medium";
  return "compact";
}

export interface WelcomeScreen {
  tier: WelcomeTier;
  /** The input box's top border (already indented like the rest). */
  inputTop: string;
  /** Everything above the input box. */
  top: string[];
  /** Rows shown under the input line: bottom border, buttons, status. */
  below: string[];
}

/** The text of the status row, tied to the real connection state. */
export function statusText(view: ProviderView): { text: string; level: "ok" | "warn" | "fail" } {
  switch (view.connection) {
    case "connected":
      return { text: "Ready to assist you...", level: "ok" };
    case "failed":
      return { text: `${CONNECTION_LABEL.failed}. Use /connect to retry.`, level: "fail" };
    case "unverified":
      return { text: "Provider set. Not checked yet: use /connect.", level: "warn" };
    case "missing-credentials":
      return { text: view.credentialEnv ? `Set ${view.credentialEnv} to connect a provider.` : "Credentials are missing.", level: "warn" };
    case "unconfigured":
      return { text: "No provider yet: run /provider to choose one.", level: "warn" };
  }
}

const FEATURES_LEFT = ["Multi-Provider AI Support", "MCP Integrations", "Smart Agents & Tools", "Advanced Code Assistant"];
const FEATURES_RIGHT = ["Task Planning & Execution", "Secure & Private", "Extensible with Plugins", "And much more..."];

export function renderWelcome(style: Style, info: WelcomeInfo): WelcomeScreen {
  const tier = welcomeTier(info.width, info.rows);
  const u = style.unicode;
  const sym = symbolsFor(u);
  const full = tier === "full";
  const sidebarW = full ? 5 : 0;
  const cw = Math.max(36, Math.min(info.width - sidebarW - 2, 104));
  const lead = full ? "" : " ";

  const glyph = u
    ? { star: "✦", dot: "●", feat: ["◈", "⬡", "≣", "❯", "➤", "◆", "⌁", "★"], tip: "✧", h: "━", tl: "┏", bl: "┗", bar: "┃", chip: ["✦", "▢", "▷", "▦", "▭"] }
    : { star: "*", dot: "*", feat: [">", ">", ">", ">", ">", ">", ">", ">"], tip: "*", h: "=", tl: "+", bl: "+", bar: "|", chip: ["*", "+", ">", "#", "="] };

  // ---- header ----
  const header: string[] = [];
  const title = style.bold("ZERO ") + style.brand("GRAVITY");
  const tagline = style.dim("Your AI Coding Terminal. Without Limits.");
  if (full && u && info.width >= 4 + 9 + 5 + BIG_TITLE_WIDTH + 1) {
    const art = logo(style);
    const big = bigTitle(style);
    const sep = style.dim("│");
    header.push(`${art[0]}  ${sep}  ${big[0]}`, `${art[1]}  ${sep}  ${big[1]}`, `${art[2]}  ${sep}  ${big[2]}`, `${art[3]}  ${sep}  ${tagline}`);
  } else if (tier !== "compact") {
    const mark = u ? `${style.gold("━")}${style.cyan("◉")}${style.accent("━")}` : "-O-";
    header.push(`${mark} ${title}`, `    ${style.dim(clip("Your AI Coding Terminal. Without Limits.", Math.max(10, info.width - 7), u))}`);
  }

  // ---- gold to blue rule ----
  const gold = Math.max(4, Math.round(cw * 0.12));
  const rule = style.gold(sym.rule.repeat(gold)) + style.accent(sym.rule.repeat(Math.max(0, cw - gold)));

  // ---- welcome panel ----
  const badge = `${style.ok(glyph.dot)} ${style.cyan(`v${info.version}`)}`;
  const welcomeInner = cw - 4;
  const heading = `${style.gold(glyph.star)} ${style.bold("Welcome to ")}${style.brand("Zero Gravity")}${style.bold("!")}`;
  const sub = clip("An intelligent CLI powered by AI to help you code, build and innovate.", welcomeInner - 2, u);
  const welcomeLines: string[] = [];
  if (visibleWidth(heading) + visibleWidth(badge) + 3 <= welcomeInner) {
    welcomeLines.push(padTo(heading, welcomeInner - visibleWidth(badge)) + badge, `  ${style.dim(sub)}`);
  } else {
    welcomeLines.push(heading, `  ${style.dim(sub)}`, `  ${badge}`);
  }
  const welcome = box(style, welcomeLines, cw, style.cyan);

  // ---- features and tips ----
  const featureRow = (text: string, i: number): string => `${style.cyan(glyph.feat[i]!)} ${text}`;
  const sideLayout = cw >= 84;
  const tipW = 30;
  const featW = sideLayout ? cw - tipW - 1 : cw;
  const colW = Math.max(...FEATURES_LEFT.map((f) => f.length)) + 4; // icon, space, text, two spaces
  const featLines: string[] = [];
  if (featW - 4 >= colW + 2 + Math.max(...FEATURES_RIGHT.map((f) => f.length))) {
    for (let i = 0; i < 4; i++) featLines.push(padTo(featureRow(FEATURES_LEFT[i]!, i), colW) + featureRow(FEATURES_RIGHT[i]!, i + 4));
  } else if (tier === "full" || (info.rows ?? 40) >= 34) {
    [...FEATURES_LEFT, ...FEATURES_RIGHT].forEach((f, i) => featLines.push(featureRow(clip(f, featW - 8, u), i)));
  }
  if (featLines.length === 0) {
    const short = ["Providers", "MCP", "Agents", "Code", "Tasks", "Secure", "Plugins"].map((f, i) => `${style.cyan(glyph.feat[i]!)} ${f}`);
    const row = short.join("  ");
    let n = short.length;
    while (n > 1 && visibleWidth(short.slice(0, n).join("  ")) > featW - 4) n--;
    featLines.push(visibleWidth(row) <= featW - 4 ? row : short.slice(0, n).join("  "));
  }
  const tipLines = [`${style.gold(glyph.tip)} ${style.gold(style.bold("Quick Tips"))}`];
  const cmdW = Math.max(...WELCOME_TIPS.map((t) => t.command.length));
  for (const t of WELCOME_TIPS) tipLines.push(`${style.cyan(t.command.padEnd(cmdW))} ${style.dim(sym.rule)} ${style.dim(clip(t.text, Math.max(8, (sideLayout ? tipW : cw) - cmdW - 7), u))}`);
  const tips = box(style, tipLines, sideLayout ? tipW : cw, style.gold);
  if (sideLayout && featLines.length > 0) while (featLines.length < tipLines.length) featLines.push("");
  const features = featLines.length > 0 ? box(style, featLines, featW, style.accent) : [];
  const panels = sideLayout ? sideBySide(features.length ? features : [], featW, tips) : [...features, ...tips];

  // ---- input top border ----
  const inputTop = style.cyan(glyph.tl + glyph.h.repeat(Math.max(4, cw - 1)));

  const top: string[] = ["", ...header, rule, ...welcome, ...panels];
  const finalTop = top.map((l, i) => (full ? `${sidebarCell(style, i, u)}${l}` : `${lead}${l}`));

  // ---- below the input ----
  const bar = style.cyan(glyph.bl + glyph.h.repeat(Math.max(4, cw - 1)));
  const below: string[] = [bar];
  below.push(...renderChips(style, glyph.chip, cw, full));
  const st = statusText(info.view);
  const paint = st.level === "ok" ? style.ok : st.level === "warn" ? style.gold : style.fail;
  const stText = clip(st.text, Math.max(8, cw - 3), u);
  const where = info.view.providerId === null ? "" : `  ${style.dim(sym.info)} ${style.dim(clip(`${info.view.providerName}${info.view.model ? ` ${u ? "·" : "-"} ${info.view.model}` : ""}`, Math.max(8, cw - stText.length - 6), u))}`;
  below.push(`${paint(glyph.dot)} ${paint(stText)}${stText.length + 6 < cw ? where : ""}`);
  const finalBelow = below.map((l) => (full ? "     " : lead) + l);
  return { tier, top: finalTop, inputTop: (full ? "     " : lead) + inputTop, below: finalBelow };
}

/** The slim left bar with three outline icons, like the reference sidebar. */
function sidebarCell(style: Style, row: number, unicode: boolean): string {
  const icons = unicode ? ["⬡", "◇", "▣"] : ["o", "o", "o"];
  const at = [1, 4, 7];
  const idx = at.indexOf(row);
  const edge = style.dim(unicode ? "│" : "|");
  return idx >= 0 ? ` ${style.accent(icons[idx]!)} ${edge} ` : `   ${edge} `;
}

function renderChips(style: Style, icons: string[], cw: number, aligned: boolean): string[] {
  const pills = WELCOME_ACTIONS.map((a, i) => {
    const label = `${icons[i]!} ${a.label}`;
    const text = aligned || a.command === null ? label : `${label} ${a.hint}`;
    return { a, text };
  });
  const rendered = (p: { a: WelcomeAction; text: string }, first: boolean): string => {
    const body = `[ ${p.text} ]`;
    return first ? style.cyan(style.bold(body)) : style.dim(body);
  };
  if (aligned) {
    const total = pills.reduce((n, p) => n + p.text.length + 4, 0);
    if (total <= cw) {
      const line1 = pills.map((p, i) => rendered(p, i === 0)).join(" ");
      const line2 = pills.map((p) => padTo(style.dim(p.a.command ?? "type below"), p.text.length + 4)).join(" ");
      return [line1, line2.trimEnd()];
    }
  }
  const rows: string[] = [];
  let line = "";
  let used = 0;
  pills.forEach((p, i) => {
    const w = p.text.length + 4;
    if (used > 0 && used + w > cw) {
      rows.push(line);
      line = "";
      used = 0;
    }
    line += (used > 0 ? " " : "") + rendered(p, i === 0);
    used += w + (used > 0 ? 1 : 0);
  });
  if (line) rows.push(line);
  return rows;
}
