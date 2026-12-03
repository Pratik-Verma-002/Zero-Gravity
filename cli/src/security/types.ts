import { ZgError } from "../utils/errors";

/** The eight permission levels, from 1 (read-only) to 8 (administrative). Each is configured independently; none implies another. */
export const LEVELS = ["read-only", "analyze", "modify", "command", "dependency", "git", "external", "admin"] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_NUMBER: Readonly<Record<Level, number>> = { "read-only": 1, analyze: 2, modify: 3, command: 4, dependency: 5, git: 6, external: 7, admin: 8 };

export const LEVEL_DESCRIPTION: Readonly<Record<Level, string>> = {
  "read-only": "read files and project structure",
  analyze: "read and analyze code (search, index, review, explain)",
  modify: "create, edit, move or delete files (always with approval)",
  command: "run commands",
  dependency: "install, update or remove dependencies",
  git: "change the Git repository (stage, commit, branch)",
  external: "use external services (MCP servers, plugins that reach out, network)",
  admin: "change security settings, grants, protected paths or audit data",
};

export type Effect = "allow" | "ask" | "deny";
export type Risk = "low" | "medium" | "high" | "critical";
export const RISKS: readonly Risk[] = ["low", "medium", "high", "critical"];
export const riskAtLeast = (a: Risk, b: Risk): boolean => RISKS.indexOf(a) >= RISKS.indexOf(b);

export type ResourceKind = "file" | "command" | "git" | "mcp" | "plugin" | "agent" | "network" | "config" | "secret";

/** Who asked for the operation. Only "user" can approve anything; the others can only request. */
export type Actor = "user" | "ai" | "agent" | "plugin" | "skill" | "mcp";

export interface SecurityRequest {
  level: Level;
  /** Short verb phrase, for example "edit file", "run command", "call tool". */
  operation: string;
  resource: ResourceKind;
  /** What is touched: a project-relative path, the program name, a "server/tool" pair, a host. */
  target: string;
  /** The exact command or URL, when there is one. It is shown to the user and recorded redacted. */
  detail?: string;
  /** The component that will execute the operation ("filesystem", "command-engine", "git", "mcp", "plugin:<name>", "agent:<name>"). */
  component: string;
  actor: Actor;
  risk?: Risk;
  destructive?: boolean;
  /** The target looks sensitive (credentials, keys, environment files). */
  sensitive?: boolean;
  /** The target is outside the project folder. */
  outsideWorkspace?: boolean;
  reason?: string;
  consequences?: string;
  /** For MCP: the server and tool, so per-server and per-tool rules apply. */
  server?: string;
  tool?: string;
  /** The levels the current agent task was given. A request outside it is an escalation and is denied. */
  ceiling?: readonly Level[];
  task?: string;
}

export interface SecurityDecision {
  id: string;
  effect: Effect;
  /** Why, in plain words. The first entry is the deciding reason. */
  reasons: string[];
  /** The rule that decided, for audit ("mandatory:protected-path", "mode:strict", "grant:g3" ...). */
  rule: string;
  level: Level;
  risk: Risk;
  /** A mandatory protection decided this; no setting, project policy or grant can change it. */
  mandatory: boolean;
  /** True when the user may choose "remember" for this request. False for high-risk, destructive or sensitive operations. */
  rememberable: boolean;
  /** True when the decision came from a remembered grant. */
  viaGrant?: string;
}

/** Thrown when an operation is denied, or needs an approval it does not have. Carries the decision for display. */
export class SecurityError extends ZgError {
  readonly decision: SecurityDecision;
  constructor(decision: SecurityDecision, hint?: string) {
    super(`Security: ${decision.reasons[0] ?? "this operation is not allowed"}.`, hint ? { hint } : { hint: "See what is allowed with: zg security permissions" });
    this.name = "SecurityError";
    this.decision = decision;
  }
}

/** The narrow interface other modules depend on, so they do not import the whole engine. */
export interface SecurityGuard {
  /**
   * Decide, record and enforce. `approved: true` means the user explicitly approved this exact operation through an approval
   * path that only user-typed input can reach. Throws SecurityError unless the operation may proceed.
   */
  authorize(request: SecurityRequest, opts?: { approved?: boolean }): Promise<SecurityDecision>;
  /** Record the outcome of an authorized operation. */
  complete(decision: SecurityDecision, outcome: "completed" | "failed", note?: string): Promise<void>;
  /** Scan text that came from outside (MCP, plugin, web, files) and remember if it looked like an instruction attack. */
  scanUntrusted(source: string, text: string): ScanResult;
}

export interface Finding {
  rule: string;
  severity: "low" | "medium" | "high";
  /** A short excerpt of what matched (already redacted and truncated). */
  excerpt: string;
}

export interface ScanResult {
  source: string;
  findings: Finding[];
  suspicious: boolean;
}
