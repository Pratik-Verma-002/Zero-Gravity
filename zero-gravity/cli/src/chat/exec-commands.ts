import { ApprovedCommand } from "../execution/command-approval";
import { formatMs, outcomeLine, STATUS_WORD, type CommandResult } from "../execution/command-result";
import { describeError, ExecutionError } from "../execution/errors/execution-errors";
import type { PreparedCommand } from "../execution/command-validator";
import { renderExecutionEnd, renderExecutionStart, renderHeartbeat, renderOutputLine } from "../ui/exec-renderer";
import { formatDateTime } from "../utils/text";
import type { ExecController } from "./exec-session";
import type { OutputBlock } from "./output";
import type { CommandOutcome, SlashCommand, SlashContext } from "./slash-commands";

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });
const view = (title: string, lines: string[], footer?: string): OutputBlock => ({ kind: "fs-view", title, lines, diff: false, ...(footer ? { footer } : {}) });

const HELP = [
  "/exec run <request>        Ask the AI for a command for your request, then review it",
  "/exec cmd <program args>   Prepare a command you typed yourself (still reviewed and approved)",
  "/exec approve [confirm]    Run the command shown in the preview (confirm for high risk / shell)",
  "/exec reject               Discard the command waiting for your decision",
  "/exec status               Show the running process, pending command and limits",
  "/exec cancel               Stop the running command, or dismiss the pending one",
  "/exec history [n]          List commands run in this session (n shows the output tail)",
  "/exec clear                Clear stored command output and the screen",
  "/exec help                 Show this list",
  "",
  "Ctrl+C stops a running command (polite stop first, force only if it does not exit).",
  "Commands never run without you approving the exact command. Agent tasks use the same preview:",
  "/task approve-step approves a command step.",
];

function need(ctx: SlashContext): ExecController | OutputBlock {
  if (ctx.exec) return ctx.exec;
  return notice("warn", ctx.workspace ? `Command execution is off: ${ctx.workspace.problem ?? "no project folder"}` : "Command execution is not set up in this session (no project folder).");
}

function fail(err: unknown): CommandOutcome {
  if (err instanceof ExecutionError) return { blocks: [notice(err.code === "denied" || err.code === "shell-denied" ? "warn" : "error", describeError(err))] };
  return { blocks: [notice("error", "The command could not be prepared.")] };
}

function previewBlocks(ex: ExecController, p: PreparedCommand): OutputBlock[] {
  return [{ kind: "command-preview", preview: ex.previewText(p), needsConfirm: p.assessment.needsConfirm, manual: true }];
}

async function approve(ex: ExecController, args: string, ctx: SlashContext): Promise<CommandOutcome> {
  const p = ex.pending;
  if (!p) return { blocks: [notice("warn", "No command is waiting for approval. Use /exec run <request> or /exec cmd <program args>.")] };
  const word = args.trim().toLowerCase();
  if (word !== "" && word !== "confirm") return { blocks: [notice("warn", "Use /exec approve, or /exec approve confirm for a high-risk or shell command.")] };
  if (p.assessment.needsConfirm && word !== "confirm") return { blocks: [notice("warn", "This command is high risk or uses a shell. Check the preview, then use: /exec approve confirm")] };
  ex.pending = null; // one approval, one run
  const live = ctx.live;
  const env = live ? { style: live.style, width: live.width() } : null;
  if (live && env) live.write(renderExecutionStart(env, p.display, p.cwdRel));
  let result: CommandResult;
  try {
    result = await ex.engine.execute(p, ApprovedCommand.grant(p.id, word === "confirm"), {
      signal: ctx.signal,
      ...(live && env ? { onOutput: (l: { stream: "stdout" | "stderr"; text: string }) => live.write(renderOutputLine({ style: live.style, width: live.width() }, l.stream, l.text)) } : {}),
      ...(live && env ? { onHeartbeat: (ms: number) => live.write(renderHeartbeat({ style: live.style, width: live.width() }, formatMs(ms))) } : {}),
    });
  } catch (e) {
    return fail(e);
  }
  const ok = result.status === "completed";
  const end = renderExecutionEnd(live ? { style: live.style, width: live.width() } : { style: undefined as never, width: 80 }, { exitCode: result.exitCode, statusWord: STATUS_WORD[result.status], elapsed: formatMs(result.durationMs), ok, ...(result.status === "completed" ? {} : { note: outcomeLine(result) }) });
  return { blocks: live ? [{ kind: "raw", text: end }] : [view("EXECUTION", [`Command: ${result.command}`, `Result: ${outcomeLine(result)}`, ...(result.output ? ["Output:", ...result.output.split("\n")] : [])])] };
}

export const execCommands: readonly SlashCommand[] = [
  {
    name: "exec",
    summary: "Run a command after you review it: /exec help",
    run: async (args, ctx) => {
      const [sub = "help", ...restParts] = args.trim().split(/\s+/);
      const rest = args.trim().slice(sub.length).trim();
      void restParts;
      const name = sub.toLowerCase();
      if (name === "help" || name === "") return { blocks: [view("EXECUTION COMMANDS", [...HELP])] };
      const ex = need(ctx);
      if (!("engine" in ex)) return { blocks: [ex] };
      switch (name) {
        case "run": {
          if (rest === "") return { blocks: [notice("warn", "What should the command do? Use /exec run <request>, for example: /exec run run the project tests")] };
          if (ctx.chat.backend === null) return { blocks: [notice("info", "No AI provider is connected, so a command cannot be proposed. Use /provider, or /exec cmd <program args> to type one yourself.")] };
          const why = ex.engine.unavailable();
          if (why) return { blocks: [notice("warn", why)] };
          const res = await ex.proposeFromRequest(rest, ctx.signal);
          if (!res.ok) return { blocks: [notice("warn", res.error)] };
          return { blocks: previewBlocks(ex, res.prepared) };
        }
        case "cmd": {
          if (rest === "") return { blocks: [notice("warn", "Which command? Use /exec cmd <program args>, for example: /exec cmd npm test")] };
          try {
            const p = await ex.proposeTyped(rest);
            return { blocks: previewBlocks(ex, p) };
          } catch (e) {
            return fail(e);
          }
        }
        case "approve":
          return approve(ex, rest, ctx);
        case "reject":
          return { blocks: [ex.discard() ? notice("info", "Rejected. The command was not run.") : notice("info", "No command was waiting.")] };
        case "cancel": {
          const stopped = ex.engine.cancelActive();
          const dropped = ex.discard();
          return { blocks: [notice("info", stopped ? "Asked the running command to stop." : dropped ? "Dismissed the pending command. Nothing was run." : "Nothing is running and no command is waiting. (While a command runs, press Ctrl+C to stop it.)")] };
        }
        case "status": {
          const s = ctx.settings.execution;
          const act = ex.engine.active();
          const last = ex.engine.session.list().at(-1);
          const lines = [
            `Permission:   ${s.permission === "deny" ? "off (execution.permission = deny)" : "each command needs your approval"}`,
            `Running:      ${act.length === 0 ? "nothing" : act.map((a) => `${a.id} (${a.state}, ${formatMs(Date.now() - a.startedAt)})`).join(", ")}`,
            `Waiting:      ${ex.pending ? `${ex.pending.display}  [risk: ${ex.pending.assessment.risk}]` : "no command"}`,
            `Last result:  ${last ? `${last.command} - ${outcomeLine({ ...last, output: "" })}` : "none yet"}`,
            `Limits:       ${s.timeoutSeconds} s timeout, ${s.maxOutputBytes.toLocaleString("en-US")} bytes of output kept, ${s.maxConcurrent} at a time`,
            `Shell mode:   ${s.shell === "ask" ? "allowed with the stronger confirmation" : "off"}`,
            `Folder:       ${ex.fs.root}`,
          ];
          const why = ex.engine.unavailable();
          if (why) lines.unshift(`Unavailable:  ${why}`);
          return { blocks: [view("EXECUTION STATUS", lines, "A working-folder check is not a sandbox: an approved program can still do anything your user account can.")] };
        }
        case "history": {
          const list = ex.engine.session.list();
          if (list.length === 0) return { blocks: [notice("info", "No commands have been run in this session.")] };
          const n = rest === "" ? null : Number(rest);
          if (n !== null) {
            const e = list[n - 1];
            if (!Number.isInteger(n) || !e) return { blocks: [notice("warn", `Choose a number from 1 to ${list.length}.`)] };
            return { blocks: [view(`EXECUTION ${n}`, [`Command: ${e.command}`, `Directory: ${e.cwd === "." ? "." : `./${e.cwd}`}`, `Result: ${outcomeLine({ ...e, output: "" })}`, `Duration: ${formatMs(e.durationMs)}`, `Started: ${formatDateTime(new Date(e.startedAt))}`, "", ...(e.outputTail ? e.outputTail.split("\n") : ["(output cleared or none)"])])] };
          }
          const lines = list.map((e, i) => `${String(i + 1).padStart(2)}. ${formatDateTime(new Date(e.startedAt))}  ${STATUS_WORD[e.status].padEnd(11)} ${e.exitCode === null ? "  -" : String(e.exitCode).padStart(3)}  ${e.command}`);
          return { blocks: [view("EXECUTION HISTORY", lines, "Use /exec history <n> to see the end of a command's output. Nothing is saved after you leave zg.")] };
        }
        case "clear": {
          const n = ex.engine.session.clearOutput();
          return { effect: "clear-screen", blocks: [notice("info", `Cleared the stored output of ${n} command${n === 1 ? "" : "s"}. The list of what ran is kept (/exec history).`)] };
        }
        default:
          return { blocks: [notice("warn", `Unknown /exec option "${name}". Use /exec help.`)] };
      }
    },
  },
];
