import type { PreparedCommand } from "./command-validator";

export const RISK_LABEL = { low: "Low", medium: "Medium", high: "High", blocked: "Blocked" } as const;

/**
 * Plain-text preview lines ("Label: value"). The terminal renderer colours them; the text itself is
 * complete without colour. Everything comes from the prepared command, never from what the AI said
 * about it (the purpose and effect are shown as "stated by the AI" and never change the risk).
 */
export function commandPreviewLines(p: PreparedCommand, opts: { root: string; note?: string }): string[] {
  const a = p.assessment;
  const lines = [
    `Command: ${p.display}`,
    `Working directory: ${p.cwdRel === "." ? "." : `./${p.cwdRel}`}`,
    `Project: ${opts.root}`,
    `Purpose (stated by ${p.request.source === "typed" ? "you" : "the AI"}): ${p.request.purpose}`,
    `Expected effect (${p.request.source === "typed" ? "as written" : "stated by the AI, not verified"}): ${p.request.expectedEffect}`,
    `Mode: ${a.usesShell ? "SHELL MODE (a shell reads the whole line)" : "direct (no shell; arguments are passed as they are)"}`,
    `Risk: ${RISK_LABEL[a.risk]}`,
    `Time limit: ${p.timeoutSeconds} s`,
  ];
  if (a.reasons.length > 0) {
    lines.push("Why this rating:");
    for (const r of a.reasons.slice(0, 8)) lines.push(`  - ${r}`);
  }
  if (a.warnings.length > 0) {
    lines.push("Be aware:");
    for (const w of a.warnings.slice(0, 8)) lines.push(`  - ${w}`);
  }
  lines.push("Approval is not proof the command is harmless; it can still change files or use the network.");
  if (opts.note) lines.push(opts.note);
  return lines;
}
