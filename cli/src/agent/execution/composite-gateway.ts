import type { Capability, CapabilitySet } from "../agent-types";
import type { ToolGateway, ToolOutcome, ToolRequest } from "./tool-gateway";

/** Routes each step to the gateway that owns its capability. Each gateway keeps its own permission checks. */
export class CompositeToolGateway implements ToolGateway {
  readonly #files: ToolGateway | null;
  readonly #commands: ToolGateway | null;
  readonly #git: ToolGateway | null;
  readonly #mcp: ToolGateway | null;

  constructor(parts: { files?: ToolGateway | null; commands?: ToolGateway | null; git?: ToolGateway | null; mcp?: ToolGateway | null }) {
    this.#files = parts.files ?? null;
    this.#commands = parts.commands ?? null;
    this.#git = parts.git ?? null;
    this.#mcp = parts.mcp ?? null;
  }

  available(): CapabilitySet {
    const out = new Set<Capability>();
    for (const g of [this.#files, this.#commands, this.#git, this.#mcp]) for (const c of g?.available() ?? []) out.add(c);
    return out;
  }

  reviewsChanges(): boolean {
    return this.#files?.reviewsChanges?.() === true;
  }

  reviewsCommands(): boolean {
    return this.#commands?.reviewsCommands?.() === true;
  }

  reviewsGit(): boolean {
    return this.#git?.reviewsGit?.() === true;
  }

  reviewsMcp(): boolean {
    return this.#mcp?.reviewsMcp?.() === true;
  }

  discard(taskId: string, stepId: string): void {
    this.#files?.discard?.(taskId, stepId);
    this.#commands?.discard?.(taskId, stepId);
    this.#git?.discard?.(taskId, stepId);
    this.#mcp?.discard?.(taskId, stepId);
  }

  execute(request: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    if (request.capabilities.includes("mcp-call")) return this.#mcp ? this.#mcp.execute(request, signal) : Promise.resolve({ ok: false, summary: "", error: "No MCP integration is available here." });
    const usesGit = request.capabilities.some((c) => c === "git-read" || c === "git-change");
    const g = usesGit ? this.#git : request.capabilities.includes("run-command") ? this.#commands : this.#files;
    if (!g) return Promise.resolve({ ok: false, summary: "", error: "That kind of step is not available here." });
    return g.execute(request, signal);
  }
}
