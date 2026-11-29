import { sanitizeForDisplay, truncate } from "../utils/text";
import type { Style } from "./style";

export interface McpRenderEnv {
  style: Style;
  width: number;
}

const INDENT = "  ";
const BODY = "    ";

/** The exact external tool call waiting for approval (plain lines prepared by the MCP gateway). */
export function renderMcpCall(env: McpRenderEnv, preview: string, needsConfirm: boolean, opts: { stepLabel?: string } = {}): string {
  const dash = env.style.unicode ? "—" : "-";
  const head = `${INDENT}${env.style.brand(`ZERO GRAVITY ${dash} EXTERNAL TOOL CALL`)}${opts.stepLabel ? `  ${env.style.dim(`step ${opts.stepLabel}`)}` : ""}`;
  const w = Math.max(20, env.width - BODY.length - 1);
  const lines = sanitizeForDisplay(preview).split("\n").map((l) => `${BODY}${truncate(l, w)}`);
  const foot = needsConfirm ? `${INDENT}${env.style.warn("This may delete or destroy data.")} Approve with: /task approve-step confirm   Decline: /task skip-step` : `${INDENT}Approve with: /task approve-step   Decline: /task skip-step`;
  return [head, "", ...lines, "", foot].join("\n");
}
