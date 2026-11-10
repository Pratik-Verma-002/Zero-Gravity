import { PRODUCT_NAME, VERSION } from "../core/version";
import type { BackendStatus } from "../chat/chat-backend";
import type { Style } from "./style";
import { symbolsFor } from "./symbols";

/** Phase 1 banner. Kept for compatibility. */
export function renderBanner(style: Style): string {
  const mark = style.unicode ? "◢◣" : "/\\";
  const lines = [
    "",
    `  ${style.accent(mark)} ${style.brand(PRODUCT_NAME)} ${style.dim(`v${VERSION}`)}`,
    `  ${style.dim("An independent AI coding terminal.")}`,
    `  ${style.dim("Phase 1 foundation: the AI agent is not implemented yet.")}`,
    "",
  ];
  return lines.join("\n");
}

export interface StartupInfo {
  version: string;
  sessionId: string;
  backend: BackendStatus;
  width: number;
}

export function providerLabel(backend: BackendStatus): string {
  if (backend.provider === null) return "Not configured";
  return backend.ready ? backend.provider : `${backend.provider} (selected, not connected)`;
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

  const row = (label: string, value: string): string => `  ${style.dim(label.padEnd(10))}${value}`;
  const provider = info.backend.provider === null ? style.gold(providerLabel(info.backend)) : providerLabel(info.backend);

  return [
    "",
    ...header,
    "",
    `  ${style.dim(sym.rule.repeat(inner))}`,
    `  ${style.bold("Welcome to Zero Gravity!")}`,
    "",
    row("Provider", provider),
    row("Session", `${style.ok("Active")} ${style.dim(`${sym.info} ${info.sessionId}`)}`),
    row("Status", style.ok("Ready")),
    "",
    `  Type ${style.gold("/help")} to see available commands.`,
    `  ${style.dim("Ctrl+C cancels input or a request, Ctrl+D exits.")}`,
    "",
  ].join("\n");
}
