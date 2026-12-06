import { z } from "zod";

/**
 * Shared types and schemas for the agent engine. AI output is UNTRUSTED: everything the model
 * produces (analysis, plan) is parsed through these schemas and then through the plan validator
 * before it can be shown as an approvable plan, and nothing in a plan can grant itself permissions.
 */

export const TASK_CATEGORIES = [
  "create-feature",
  "fix-bug",
  "refactor",
  "analyze-project",
  "explain-code",
  "update-docs",
  "add-tests",
  "improve-functionality",
  "other",
] as const;
export type TaskCategory = (typeof TASK_CATEGORIES)[number];

/** Categories that must never plan file changes or commands. */
export const READ_ONLY_CATEGORIES: readonly TaskCategory[] = ["analyze-project", "explain-code"];

/**
 * What a step needs from the outside world. A step with no capabilities is a "reasoning step": the
 * AI model works only from the request and earlier step results. Capabilities are executed only
 * through the ToolGateway (and only after the PermissionGate agrees); the agent never runs anything itself.
 */
export const CAPABILITIES = ["read-files", "modify-files", "run-command", "git-read", "git-change", "mcp-call"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const RISK_LEVELS = ["low", "medium", "high"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const STEP_STATUSES = ["pending", "ready", "running", "completed", "failed", "blocked", "skipped", "cancelled"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const TASK_STATUSES = [
  "analyzing",
  "planning",
  "needs-clarification",
  "awaiting-approval",
  "running",
  "awaiting-step-approval",
  "paused",
  "completed",
  "incomplete",
  "failed",
  "cancelled",
  "rejected",
  "plan-invalid",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

const text = (min: number, max: number) => z.string().trim().min(min).max(max);

export const StepIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/, "step ids use letters, digits, '_' or '-' (max 32)");

export const PlanStepSchema = z.object({
  id: StepIdSchema,
  title: text(3, 120),
  description: text(1, 1_000),
  dependsOn: z.array(StepIdSchema).max(20).default([]),
  expectedResult: text(3, 500),
  risk: z.enum(RISK_LEVELS),
  completionCriteria: z.array(text(1, 300)).min(1).max(8),
  capabilities: z.array(z.enum(CAPABILITIES)).max(6).default([]),
  /** Project-relative paths the step intends to touch. Validated separately (no traversal, no protected files). */
  targets: z.array(text(1, 260)).max(20).default([]),
});
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const PlanSchema = z.object({
  title: text(3, 120),
  summary: text(1, 600).optional(),
  steps: z.array(PlanStepSchema).min(1).max(50),
});
export type Plan = z.infer<typeof PlanSchema>;

const list = (max: number, itemMax = 300) => z.array(text(1, itemMax)).max(max).default([]);

export const TaskAnalysisSchema = z.object({
  objective: text(3, 400),
  category: z.enum(TASK_CATEGORIES),
  expectedOutcome: text(3, 500),
  /** Files the model THINKS are relevant. Unverified: Phase 5 does not read the project. */
  relevantFiles: list(20, 260),
  technicalRequirements: list(15),
  constraints: list(15),
  risks: list(15),
  missingInformation: list(15),
  completionCriteria: list(10),
  needsFileChanges: z.boolean(),
  /** Questions that must be answered before a sensible plan is possible. */
  clarifyingQuestions: list(5, 300),
});
export type TaskAnalysis = z.infer<typeof TaskAnalysisSchema>;

export type ValidationSeverity = "error" | "warning";
export type ValidationCode =
  | "empty-plan"
  | "too-many-steps"
  | "duplicate-id"
  | "unknown-dependency"
  | "self-dependency"
  | "cycle"
  | "weak-criteria"
  | "missing-verification"
  | "read-only-task-modifies"
  | "unsafe-target"
  | "risk-raised";

export interface ValidationIssue {
  severity: ValidationSeverity;
  code: ValidationCode;
  stepId?: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  /** The plan with safe normalisations applied (risk floors). Only meaningful when `valid`. */
  plan: Plan;
}

/** A user-safe error recorded on a step. Never contains secrets or raw provider bodies. */
export interface SafeError {
  code: string;
  message: string;
}

export interface StepResult {
  kind: "text" | "tool";
  /** Bounded, redacted, display-safe output. */
  summary: string;
  truncated: boolean;
}

/** Which capabilities exist right now. Anything else makes a step "blocked: capability unavailable". */
export type CapabilitySet = ReadonlySet<Capability>;

export function stepNeedsApproval(step: Pick<PlanStep, "capabilities">): boolean {
  return step.capabilities.includes("modify-files") || step.capabilities.includes("run-command") || step.capabilities.includes("git-change") || step.capabilities.includes("mcp-call");
}
