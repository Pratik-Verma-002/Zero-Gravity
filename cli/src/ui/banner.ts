import { PRODUCT_NAME, VERSION } from "../core/version";
import { CONNECTION_LABEL, type ProviderView } from "../chat/view";
import type { Style } from "./style";
import { symbolsFor } from "./symbols";
import { wrapText } from "../utils/text";

/** Phase 1 banner. Kept for compatibility. */
export function renderBanner(style: Style): string {
  const mark = style.unicode ? "◢◣" : "/\\";
  const lines = [
    "",
    `  ${style.accent(mark)} ${style.brand(PRODUCT_NAME)} ${style.dim(`v${VERSION}`)}`,
    `  ${style.dim("An independent AI coding terminal.")}`,
    `  ${style.dim("Type a message to start, or /help for commands.")}`,
    "",
  ];
  return lines.join("\n");
}

export interface StartupInfo {
  version: string;
  sessionId: string;
  view: ProviderView;
  streaming: boolean;
  width: number;
}

/** "OpenAI · gpt-4o-mini", or "Not configured". */
export function providerLabel(view: ProviderView, unicode = true): string {
  if (view.providerId === null) return "Not configured";
  const sep = unicode ? " · " : " - ";
  return view.model ? `${view.providerName}${sep}${view.model}` : `${view.providerName}${sep}no model selected`;
}

export function connectionLabel(style: Style, view: ProviderView): string {
  const text = CONNECTION_LABEL[view.connection];
  switch (view.connection) {
    case "connected":
      return style.ok(text);
    case "failed":
      return style.fail(text);
    case "unverified":
      return `${style.gold(text)} ${style.dim("(use /connect to check)")}`;
    case "missing-credentials":
      return `${style.gold(text)}${view.credentialEnv ? style.dim(` (set ${view.credentialEnv})`) : ""}`;
    case "unconfigured":
      return style.gold(text);
  }
}

/** Compact startup screen. Adapts to narrow terminals and ASCII-only terminals. */
export function renderStartup(style: Style, info: StartupInfo): string {
  const sym = symbolsFor(style.unicode);
  const inner = Math.max(10, Math.min(info.width - 4, 56));
  const narrow = info.width < 46;

  const orbit = `${style.accent(sym.ring.repeat(3))}${style.gold(sym.core)}${style.accent(sym.ring.repeat(3))}`;
  const title = style.brand("ZERO GRAVITY");
  const separator = style.unicode ? "·" : "-";
  const subtitle = style.dim(`AI CODING TERMINAL  ${separator}  v${info.version}`);

  // Orbit mark is 7 columns wide; the second line is indented to sit under the title.
  const header = narrow
    ? [`  ${orbit}`, `  ${title}`, `  ${subtitle}`]
    : [`  ${orbit}  ${title}`, `           ${subtitle}`];

  const row = (label: string, value: string): string => `  ${style.dim(label.padEnd(11))}${value}`;
  const provider = info.view.providerId === null ? style.gold(providerLabel(info.view, style.unicode)) : providerLabel(info.view, style.unicode);

  return [
    "",
    ...header,
    "",
    `  ${style.dim(sym.rule.repeat(inner))}`,
    `  ${style.bold("Welcome to Zero Gravity!")}`,
    "",
    row("Provider", provider),
    row("Session", `${style.ok("Active")} ${style.dim(`${sym.info} ${info.sessionId}`)}`),
    row("Status", connectionLabel(style, info.view)),
    row("Streaming", info.view.providerId === null ? style.dim("n/a") : info.streaming && info.view.supportsStreaming ? "on" : "off"),
    ...(info.view.providerId === null
      ? ["", ...(info.width < 60
          ? wrapText("First run: no AI provider is set up yet. Run zg provider to choose one. Keys are read from environment variables (see zg auth).", Math.max(16, info.width - 4)).map((l) => `  ${l}`)
          : [`  ${style.gold("First run:")} no AI provider is set up yet.`, `  Run ${style.gold("zg provider")} to choose one. Keys are read`, `  from environment variables (see ${style.gold("zg auth")}).`])]
      : []),
    "",
    ...(info.width < 60
      ? [`  Type ${style.gold("/help")} for commands.`, `  Also: ${style.gold("/project")} ${style.gold("/exec")} ${style.gold("/links")}`]
      : [`  Type ${style.gold("/help")} to see available commands.`]),
    ...wrapText("Ctrl+C cancels input or a response, Ctrl+D exits.", Math.max(16, info.width - 4)).map((l) => `  ${style.dim(l)}`),
    "",
  ].join("\n");
}
