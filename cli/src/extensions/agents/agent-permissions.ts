import type { Capability, CapabilitySet } from "../../agent/agent-types";
import type { ToolGateway, ToolOutcome, ToolRequest } from "../../agent/execution/tool-gateway";
import type { AgentDefinition } from "./agent-types";
import { capabilitiesFor } from "./agent-registry";
import { levelsForCapabilities, runAsTask } from "../../security/context";

/** Does `id` match an allowed pattern (`server.tool`, `server.*`)? */
export function toolAllowed(def: Pick<AgentDefinition, "tools" | "permissions">, id: string): boolean {
  if (def.permissions.mcp !== "ask") return false;
  return def.tools.some((p) => (p.endsWith(".*") ? id.startsWith(p.slice(0, -1)) : p === id));
}

/**
 * Wraps a gateway so an agent can only use what its definition asks for AND what the underlying gateway (the global
 * permission system) already offers. The wrapper only ever REMOVES: it cannot add a capability the base does not have,
 * so a definition can never grant itself anything. A request outside the allowed set is refused even if a model asked.
 */
export class RestrictedGateway implements ToolGateway {
  readonly #base: ToolGateway;
  readonly #allowed: () => ReadonlySet<Capability> | null;

  /** `allowed` null means "no restriction" (no custom agent is selected). */
  constructor(base: ToolGateway, allowed: () => ReadonlySet<Capability> | null) {
    this.#base = base;
    this.#allowed = allowed;
  }

  available(): CapabilitySet {
    const a = this.#allowed();
    const base = this.#base.available();
    if (!a) return base;
    return new Set([...base].filter((c) => a.has(c)));
  }

  async execute(req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    const a = this.#allowed();
    if (a) {
      const denied = req.capabilities.find((c) => !a.has(c));
      if (denied) return { ok: false, summary: "", error: `The selected agent is not allowed to use "${denied}". Nothing was done.` };
    }
    // The agent runs inside a security task: its requests get the agent's levels as a ceiling and can never be the user's.
    const caps = a ?? new Set<Capability>(req.capabilities);
    return runAsTask({ task: `agent:${req.taskId}`, ceiling: levelsForCapabilities(caps) }, () => this.#base.execute(req, signal));
  }
  reviewsChanges(): boolean {
    return this.#base.reviewsChanges?.() === true;
  }
  reviewsCommands(): boolean {
    return this.#base.reviewsCommands?.() === true;
  }
  reviewsGit(): boolean {
    return this.#base.reviewsGit?.() === true;
  }
  reviewsMcp(): boolean {
    return this.#base.reviewsMcp?.() === true;
  }
  discard(taskId: string, stepId: string): void {
    this.#base.discard?.(taskId, stepId);
  }
}

export function allowedCapabilities(def: AgentDefinition): ReadonlySet<Capability> {
  return new Set(capabilitiesFor(def.permissions));
}
