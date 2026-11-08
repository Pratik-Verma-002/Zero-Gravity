import { PRODUCT_NAME, VERSION } from "../core/version";
import type { Style } from "./style";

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
