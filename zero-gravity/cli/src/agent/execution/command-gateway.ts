import type { ExecutionSettings } from "../../config/schema";
import { ApprovedCommand } from "../../execution/command-approval";
import type { CommandEngine, PlatformFacts } from "../../execution/command-engine";
import { commandPreviewLines } from "../../execution/command-preview";
import { describeResult, formatMs, outcomeLine, STATUS_WORD } from "../../execution/command-result";
import type { CommandProposal, CommandRequest } from "../../execution/command-types";
import type { PreparedCommand } from "../../execution/command-validator";
import { describeError, ExecutionError } from "../../execution/errors/execution-errors";
import { gatherProjectFacts } from "../../execution/project-facts";
import type { FilesystemManager } from "../../filesystem/filesystem-manager";
import type { Capability, CapabilitySet } from "../agent-types";
import type { CommandProposer } from "./command-proposer";
import type { ToolGateway, ToolOutcome, ToolRequest } from "./tool-gateway";

export interface CommandGatewayDeps {
  engine: CommandEngine;
  fs: FilesystemManager;
  proposer: CommandProposer;
  settings: () => ExecutionSettings;
  platform: PlatformFacts;
  /** How many times a rejected proposal may be sent back to the model with the exact problem. */
  repairs?: number;
}

const REPAIRABLE = new Set(["invalid-command", "shell-denied", "not-found", "unsafe-argument", "outside-workspace", "blocked"]);

/** Turn an AI proposal into a request. The AI's own descriptions are kept only as labelled text for the preview. */
export function requestFromProposal(p: CommandProposal): CommandRequest | null {
  if (p.clarify || !p.purpose || !p.expectedEffect) return null;
  const spec = p.shell !== undefined ? ({ kind: "shell", line: p.shell } as const) : p.program !== undefined ? ({ kind: "direct", program: p.program, args: p.args } as const) : null;
  if (spec === null) return null;
  return { spec, cwd: p.cwd ?? "", purpose: p.purpose, expectedEffect: p.expectedEffect, ...(p.timeoutSeconds ? { timeoutSeconds: p.timeoutSeconds } : {}), source: "agent" };
}

export interface PrepareInput {
  request: string;
  step: { id: string; title: string; description: string; expectedResult: string; targets: readonly string[] };
  priorResults: readonly { id: string; title: string; summary: string }[];
}

export type PrepareOutcome = { ok: true; prepared: PreparedCommand } | { ok: false; error: string };

/**
 * Ask the model for a command and turn it into a validated, risk-rated PreparedCommand. A proposal that is
 * invalid, not found or blocked is sent back to the model once with the exact reason; if it is still
 * unusable, the result is a failure. Nothing here runs anything.
 */
export async function prepareWithModel(d: Pick<CommandGatewayDeps, "engine" | "fs" | "proposer" | "settings" | "platform" | "repairs">, input: PrepareInput, signal: AbortSignal): Promise<PrepareOutcome> {
  const facts = await gatherProjectFacts(d.fs);
  const attempts = 1 + Math.max(0, d.repairs ?? 1);
  let feedback: string | undefined;
  let last = "No command could be prepared.";
  for (let i = 0; i < attempts; i++) {
    const res = await d.proposer(
      { request: input.request, step: input.step, priorResults: input.priorResults, projectFacts: facts, platform: { os: d.platform.os, termux: d.platform.isTermux, shellAllowed: d.settings().shell === "ask" }, ...(feedback ? { feedback } : {}) },
      signal,
    );
    if (res.status === "cancelled") return { ok: false, error: "Cancelled." };
    if (res.status === "failed") return { ok: false, error: res.message };
    if (res.proposal.clarify) return { ok: false, error: `The AI needs more information before it can propose a command: ${res.proposal.clarify.slice(0, 300)}` };
    const request = requestFromProposal(res.proposal);
    if (request === null) {
      feedback = "the proposal was incomplete";
      continue;
    }
    try {
      const prepared = await d.engine.prepare(request);
      if (prepared.assessment.risk === "blocked") {
        last = `The proposed command is blocked: ${prepared.assessment.reasons.slice(0, 3).join("; ")}.`;
        feedback = `${last} Propose a safer alternative that stays inside the project, or ask with clarify.`;
        continue;
      }
      return { ok: true, prepared };
    } catch (err) {
      if (!(err instanceof ExecutionError)) throw err;
      last = describeError(err);
      if (!REPAIRABLE.has(err.code)) break;
      feedback = last;
    }
  }
  return { ok: false, error: `${last} Nothing was run.` };
}

/**
 * Connects "run-command" agent steps to the command engine. A step first PREPARES a command (the model
 * proposes, the engine validates and rates it) and returns a review. The command runs only when the
 * same step is executed again with `approved`, which the engine sets from the user's own /task
 * approve-step. Model text is never executed and never counts as approval.
 */
export class CommandToolGateway implements ToolGateway {
  readonly #d: CommandGatewayDeps;
  readonly #pending = new Map<string, PreparedCommand>();

  constructor(deps: CommandGatewayDeps) {
    this.#d = deps;
  }

  available(): CapabilitySet {
    const out = new Set<Capability>();
    if (this.#d.engine.unavailable() === null) out.add("run-command");
    return out;
  }

  reviewsCommands(): boolean {
    return true;
  }

  discard(taskId: string, stepId: string): void {
    this.#pending.delete(`${taskId}:${stepId}`);
  }

  async execute(req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    if (req.capabilities.includes("modify-files")) return { ok: false, summary: "", error: "A step cannot both change files and run a command. Ask for a new plan that keeps them in separate steps (/task revise)." };
    const key = `${req.taskId}:${req.stepId}`;
    try {
      const pending = this.#pending.get(key);
      if (pending) return req.approved ? await this.#run(key, pending, req, signal) : this.#review(pending);
      if (req.approved) return { ok: false, summary: "", error: "The prepared command is no longer available, so nothing was run. Use /task retry confirm to prepare it again." };
      return await this.#prepare(key, req, signal);
    } catch (err) {
      if (err instanceof ExecutionError) return { ok: false, summary: "", error: describeError(err) };
      return { ok: false, summary: "", error: "The command step failed unexpectedly. Nothing was run." };
    }
  }

  async #prepare(key: string, req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    const res = await prepareWithModel(
      this.#d,
      { request: req.request, step: { id: req.stepId, title: req.title, description: req.description, expectedResult: "", targets: req.targets }, priorResults: req.priorResults },
      signal,
    );
    if (!res.ok) return { ok: false, summary: "", error: res.error };
    this.#pending.set(key, res.prepared);
    return this.#review(res.prepared);
  }

  #review(p: PreparedCommand): ToolOutcome {
    return { ok: true, summary: "", review: { preview: commandPreviewLines(p, { root: this.#d.fs.root }).join("\n"), needsConfirm: p.assessment.needsConfirm, kind: "command" } };
  }

  async #run(key: string, p: PreparedCommand, req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    this.#pending.delete(key); // one approval, one run
    req.onOutput?.("status", `Directory: ${p.cwdRel === "." ? "." : `./${p.cwdRel}`}  |  Status: running (Ctrl+C cancels)`);
    const result = await this.#d.engine.execute(p, ApprovedCommand.grant(p.id, req.confirmed), {
      signal,
      ...(req.onOutput ? { onOutput: (l: { stream: "stdout" | "stderr"; text: string }) => req.onOutput?.(l.stream, l.text) } : {}),
    });
    req.onOutput?.("status", `${result.exitCode !== null ? `Exit code: ${result.exitCode}  |  ` : ""}Status: ${STATUS_WORD[result.status]}  |  ${formatMs(result.durationMs)}`);
    if (result.status === "cancelled") return { ok: false, summary: "", error: `Cancelled. ${outcomeLine(result)}.` };
    if (result.status === "completed") return { ok: true, summary: describeResult(result) };
    const tail = result.output.length > 800 ? `[...]\n${result.output.slice(-800)}` : result.output;
    return { ok: false, summary: "", error: `${outcomeLine(result)} after ${formatMs(result.durationMs)}. Command: ${result.command}${tail ? `\nLast output:\n${tail}` : ""}` };
  }
}
