import { LEVEL_DESCRIPTION, LEVEL_NUMBER, type SecurityDecision, type SecurityRequest } from "./types";
import { redactSecrets } from "../utils/redact";

export type ApprovalChoice = "once" | "deny" | "cancel" | "clarify" | "session" | "always";

export interface ApprovalRequest {
  operation: string;
  resource: string;
  target: string;
  /** The exact command or URL, shown in full (redacted). */
  exact: string | null;
  permission: string;
  risk: string;
  reason: string;
  consequences: string;
  /** Which choices this request offers; a high-risk, destructive or sensitive request never offers "session" or "always". */
  choices: ApprovalChoice[];
  warnings: string[];
}

const wrap = (text: string, width: number, indent: string): string[] => {
  const out: string[] = [];
  let line = "";
  for (const w of text.split(/\s+/)) {
    if (line && line.length + 1 + w.length > width - indent.length) {
      out.push(indent + line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(indent + line);
  return out;
};

/** Build what the user is shown before deciding. Nothing about the operation is left for the user to guess. */
export function buildApproval(r: SecurityRequest, d: SecurityDecision, o: { sessionGrants: boolean; persistentGrants: boolean; tainted?: boolean }): ApprovalRequest {
  const choices: ApprovalChoice[] = ["once", "deny", "cancel", "clarify"];
  const warnings: string[] = [];
  if (d.rememberable && o.sessionGrants) choices.push("session");
  if (d.rememberable && o.persistentGrants) choices.push("always");
  if (!d.rememberable) warnings.push("This needs your approval every time (high risk, destructive, sensitive, or suspicious context).");
  if (o.tainted) warnings.push("Text from an outside source in this conversation contained wording that looks like instructions to the AI. Check that this action is what YOU asked for.");
  if (r.outsideWorkspace) warnings.push("The target is outside your project folder.");
  if (r.sensitive) warnings.push("The target looks like it holds secrets.");
  return {
    operation: r.operation,
    resource: r.resource,
    target: redactSecrets(r.target),
    exact: r.detail ? redactSecrets(r.detail) : null,
    permission: `level ${LEVEL_NUMBER[r.level]}: ${r.level} — ${LEVEL_DESCRIPTION[r.level]}`,
    risk: d.risk,
    reason: r.reason ?? "requested by the current task",
    consequences: r.consequences ?? (r.destructive ? "This may delete or overwrite data." : "See the exact operation above."),
    choices,
    warnings,
  };
}

const CHOICE_WORDS: Readonly<Record<ApprovalChoice, string>> = { once: "approve once", deny: "deny", cancel: "cancel", clarify: "ask a question first", session: "approve and remember for this session", always: "approve and remember (saved, revocable)" };

export function renderApproval(a: ApprovalRequest, width = 80): string[] {
  const w = Math.max(40, Math.min(width, 100));
  const lines = [`Approval needed: ${a.operation}`, `  resource:   ${a.resource}`, `  target:     ${a.target}`];
  if (a.exact) lines.push(`  exact:      ${a.exact}`);
  lines.push(`  permission: ${a.permission}`, `  risk:       ${a.risk}`);
  lines.push(...wrap(`reason: ${a.reason}`, w, "  "), ...wrap(`if approved: ${a.consequences}`, w, "  "));
  for (const x of a.warnings) lines.push(...wrap(`! ${x}`, w, "  "));
  lines.push("  choices:    " + a.choices.map((c) => CHOICE_WORDS[c]).join(" | "));
  return lines;
}

/** Understand what the user typed. Returns null when it is not one of the choices (nothing is then approved). */
export function parseChoice(input: string, offered: readonly ApprovalChoice[]): ApprovalChoice | null {
  const t = input.trim().toLowerCase();
  const map: Record<string, ApprovalChoice> = { y: "once", yes: "once", once: "once", approve: "once", n: "deny", no: "deny", deny: "deny", c: "cancel", cancel: "cancel", q: "clarify", "?": "clarify", why: "clarify", clarify: "clarify", s: "session", session: "session", a: "always", always: "always" };
  const c = map[t];
  return c && offered.includes(c) ? c : null;
}
