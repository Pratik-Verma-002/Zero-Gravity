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
  /** The user's original request (untrusted text, already redacted). */
  request: string;
  /** Results of the steps this one depends on (untrusted, bounded). */
  priorResults: readonly { id: string; title: string; summary: string }[];
  /**
   * True only when the USER approved this step with /task approve-step. It is set from recorded task
   * state by the execution engine, never from anything a model wrote.
   */
  approved: boolean;
  /** True when the user also gave the stronger confirmation (deleting files). */
  confirmed: boolean;
  /** Live output of a running command (already cleaned and redacted). */
  onOutput?: (stream: "stdout" | "stderr" | "status", text: string) => void;
}

export interface ToolOutcome {
  ok: boolean;
  /** Plain-text result. Treated as untrusted data and bounded/redacted before it is stored. */
  summary: string;
  /** Short, safe failure description when `ok` is false. */
  error?: string;
  /**
   * Changes were prepared but NOT applied. The engine shows `preview` and waits for the user's
   * approval; the same request is then sent again with `approved: true`.
   */
  review?: { preview: string; needsConfirm: boolean; kind?: "changes" | "command" | "git" | "mcp" };
}

export interface ToolGateway {
  /** Capabilities that can actually be executed right now. */
  available(): CapabilitySet;
  execute(request: ToolRequest, signal: AbortSignal): Promise<ToolOutcome>;
  /**
   * True when this gateway shows the user the exact changes (a diff) and waits for approval before
   * applying anything. Then the permission gate does not ask for a blind pre-approval of file changes.
   */
  reviewsChanges?(): boolean;
  /** True when this gateway shows the exact command and waits for the user's approval before running anything. */
  reviewsCommands?(): boolean;
  /** True when this gateway shows the exact Git operation and waits for approval before changing the repository. */
  reviewsGit?(): boolean;
  /** True when this gateway shows the exact external tool call and waits for approval before calling it. */
  reviewsMcp?(): boolean;
  /** Forget changes prepared for a step that was declined or cancelled. */
  discard?(taskId: string, stepId: string): void;
}

/** The Phase 5 gateway: nothing is available, so steps that need a capability are reported as blocked. */
export const NO_TOOLS: ToolGateway = {
  available: () => new Set<Capability>(),
  execute: () => Promise.reject(new Error("no tools are available in this version")),
};
