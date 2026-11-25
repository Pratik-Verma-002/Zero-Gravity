import { prepareWithModel, type CommandGatewayDeps } from "../agent/execution/command-gateway";
import type { CommandEngine } from "../execution/command-engine";
import { commandPreviewLines } from "../execution/command-preview";
import type { PreparedCommand } from "../execution/command-validator";
import type { FilesystemManager } from "../filesystem/filesystem-manager";

/**
 * The state behind /exec: at most ONE command waiting for the user's decision. Proposals (from the AI or
 * typed by the user) are prepared here but run only through the engine after /exec approve.
 */
export class ExecController {
  readonly engine: CommandEngine;
  readonly #deps: Omit<CommandGatewayDeps, "engine">;
  pending: PreparedCommand | null = null;

  constructor(engine: CommandEngine, deps: Omit<CommandGatewayDeps, "engine">) {
    this.engine = engine;
    this.#deps = deps;
  }

  get fs(): FilesystemManager {
    return this.#deps.fs;
  }

  previewText(p: PreparedCommand): string {
    return commandPreviewLines(p, { root: this.#deps.fs.root }).join("\n");
  }

  /** Ask the AI for a command for `request`. Replaces any command that was waiting. */
  async proposeFromRequest(request: string, signal: AbortSignal): Promise<{ ok: true; prepared: PreparedCommand } | { ok: false; error: string }> {
    const res = await prepareWithModel({ ...this.#deps, engine: this.engine }, { request, step: { id: "manual", title: "Run a command", description: request, expectedResult: "", targets: [] }, priorResults: [] }, signal);
    this.pending = res.ok && res.prepared.assessment.risk !== "blocked" ? res.prepared : null;
    return res;
  }

  /** The user typed the command themselves. It is still validated, rated and approved like any other. */
  async proposeTyped(line: string): Promise<PreparedCommand> {
    const p = await this.engine.prepareTyped(line);
    this.pending = p.assessment.risk === "blocked" ? null : p;
    return p;
  }

  discard(): boolean {
    const had = this.pending !== null;
    this.pending = null;
    return had;
  }
}
