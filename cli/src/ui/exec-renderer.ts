import { sanitizeForDisplay, truncate } from "../utils/text";
import type { Style } from "./style";

export interface ExecRenderEnv {
  style: Style;
  width: number;
}

const INDENT = "  ";
const BODY = "    ";

function banner(env: ExecRenderEnv, title: string, suffix?: string): string {
  const dash = env.style.unicode ? "—" : "-";
  return `${INDENT}${env.style.brand(`ZERO GRAVITY ${dash} ${title}`)}${suffix ? `  ${env.style.dim(suffix)}` : ""}`;
}

const cut = (text: string, width: number): string => {
  const clean = sanitizeForDisplay(text).replace(/\n/g, " ");
  return clean.length > width ? truncate(clean, width) : clean;
};

function paintRisk(style: Style, text: string): string {
  const level = text.replace(/^Risk:\s*/, "").toLowerCase();
  const painted = level === "low" ? style.ok(text) : level === "medium" ? style.gold(text) : style.fail(style.bold(text));
  return painted;
}

/** The approval screen for a command: exactly what would run, where, and how risky it is. */
export function renderCommandPreview(env: ExecRenderEnv, preview: string, needsConfirm: boolean, opts: { stepLabel?: string; manual?: boolean } = {}): string {
  const { style } = env;
  const w = env.width - BODY.length - 1;
  const blocked = /^Risk:\s*Blocked/m.test(preview);
  const lines = [banner(env, "COMMAND PREVIEW", opts.stepLabel), ""];
  for (const raw of preview.split("\n")) {
    const l = cut(raw, w);
    if (l.startsWith("Command:")) lines.push(`${BODY}${style.bold("Command:")}`, `${BODY}${style.cyan(l.slice("Command:".length).trim())}`, "");
    else if (l.startsWith("Working directory:")) lines.push(`${BODY}${style.bold("Working directory:")}`, `${BODY}${l.slice("Working directory:".length).trim()}`, "");
    else if (l.startsWith("Risk:")) lines.push(`${BODY}${style.bold("Risk:")}`, `${BODY}${paintRisk(style, l)}`.replace("Risk: ", ""), "");
    else if (l.startsWith("Mode: SHELL")) lines.push(`${BODY}${style.fail(l)}`);
    else if (l.startsWith("Why this rating:") || l.startsWith("Be aware:")) lines.push(`${BODY}${style.gold(l)}`);
    else if (l.startsWith("Approval is not proof")) lines.push("", `${BODY}${style.dim(l)}`);
    else if (l.startsWith("Purpose") || l.startsWith("Expected effect")) lines.push(`${BODY}${l}`);
    else lines.push(`${BODY}${style.dim(l)}`);
  }
  lines.push("");
  if (blocked) {
    lines.push(`${INDENT}${style.fail(style.bold("Blocked: this command cannot be run."))} ${style.dim("Nothing was executed.")}`);
    lines.push(`${INDENT}${opts.manual ? style.dim("/exec reject to dismiss it") : style.fail("/task skip-step") + style.dim(" to skip it, or /task revise <hint> for a different plan")}`);
    return lines.join("\n");
  }
  lines.push(`${INDENT}${style.bold("Nothing has been run yet.")}`);
  const approve = opts.manual ? "/exec approve" : "/task approve-step";
  const reject = opts.manual ? "/exec reject" : "/task skip-step";
  const cancel = opts.manual ? "/exec cancel" : "/task cancel";
  lines.push(`${INDENT}${style.ok(`[Approve] ${approve}`)}${needsConfirm ? style.fail(" confirm") : ""}   ${style.gold(`[Reject] ${reject}`)}   ${style.dim(`[Cancel] ${cancel}`)}`);
  return lines.join("\n");
}

export function renderExecutionStart(env: ExecRenderEnv, command: string, cwd: string): string {
  const { style } = env;
  const w = env.width - BODY.length - 12;
  return [banner(env, "EXECUTION"), "", `${BODY}${style.bold("Command:")}   ${style.cyan(cut(command, w))}`, `${BODY}${style.bold("Directory:")} ${cwd === "." ? "." : `./${cwd}`}`, `${BODY}${style.bold("Status:")}    ${style.gold("Running...")} ${style.dim("(Ctrl+C cancels)")}`, "", `${BODY}${style.bold("Output:")}`].join("\n");
}

/** One line of live output. stdout and stderr stay distinguishable without relying on colour. */
export function renderOutputLine(env: ExecRenderEnv, stream: "stdout" | "stderr" | "status", text: string): string {
  const { style } = env;
  const w = env.width - BODY.length - 5;
  if (stream === "status") return `${BODY}${style.gold(style.unicode ? "◆" : "*")} ${style.dim(cut(text, w))}`;
  const bar = style.unicode ? "│" : "|";
  if (stream === "stderr") return `${BODY}${style.fail("!")} ${style.fail(cut(text, w))}`;
  return `${BODY}${style.cyan(bar)} ${cut(text, w)}`;
}

export function renderHeartbeat(env: ExecRenderEnv, elapsed: string): string {
  return `${BODY}${env.style.dim(`${env.style.unicode ? "…" : "..."} still running (${elapsed})`)}`;
}

export function renderExecutionEnd(env: ExecRenderEnv, r: { exitCode: number | null; statusWord: string; elapsed: string; ok: boolean; note?: string }): string {
  const { style } = env;
  const lines = ["", `${BODY}${style.bold("Exit code:")} ${r.exitCode === null ? "none" : r.exitCode}`, `${BODY}${style.bold("Status:")}    ${r.ok ? style.ok(r.statusWord) : style.fail(r.statusWord)} ${style.dim(`${style.unicode ? "·" : "-"} ${r.elapsed}`)}`];
  if (r.note) lines.push(`${BODY}${style.gold(cut(r.note, env.width - BODY.length - 2))}`);
  return lines.join("\n");
}
