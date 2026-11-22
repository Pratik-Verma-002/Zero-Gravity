import type { Capability, CapabilitySet } from "../agent-types";

/**
 * The ONLY way an agent step can touch the outside world. It receives structured data (what the step
 * is and which relative paths it targets), never a shell string taken from model text. Phase 5 ships
 * no real implementation: the file and command tools arrive in later phases and must implement this
 * interface, going through their own permission checks as well.
 */
export interface ToolRequest {
  taskId: string;
  stepId: string;
  capabilities: readonly Capability[];
  title: string;
  description: string;
  /** Validated, project-relative, non-protected paths. */
  targets: readonly string[];
}

export interface ToolOutcome {
  ok: boolean;
  /** Plain-text result. Treated as untrusted data and bounded/redacted before it is stored. */
  summary: string;
  /** Short, safe failure description when `ok` is false. */
  error?: string;
}

export interface ToolGateway {
  /** Capabilities that can actually be executed right now. */
  available(): CapabilitySet;
  execute(request: ToolRequest, signal: AbortSignal): Promise<ToolOutcome>;
}

/** The Phase 5 gateway: nothing is available, so steps that need a capability are reported as blocked. */
export const NO_TOOLS: ToolGateway = {
  available: () => new Set<Capability>(),
  execute: () => Promise.reject(new Error("no tools are available in this version")),
};
