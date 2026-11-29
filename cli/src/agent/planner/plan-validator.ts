import { READ_ONLY_CATEGORIES, type Capability, type Plan, type PlanStep, type RiskLevel, type TaskCategory, type ValidationIssue, type ValidationResult } from "../agent-types";
import { findCycle, transitiveDependencies } from "./dependency-resolver";
import { checkTargetPath } from "./protected-paths";

export interface ValidateOptions {
  category: TaskCategory;
  maxSteps: number;
}

const GENERIC_CRITERIA = new Set(["done", "finished", "complete", "completed", "works", "it works", "ok", "okay", "success", "step done", "step completed", "task done", "n/a", "none", "tbd", "todo"]);
const VERIFY_WORDS = /\b(verif\w*|test\w*|check\w*|review\w*|validat\w*|confirm\w*|lint\w*|build\w*)\b/i;
const RISK_ORDER: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };
const RISK_FLOOR: Partial<Record<Capability, RiskLevel>> = { "modify-files": "medium", "run-command": "high", "git-change": "medium", "mcp-call": "medium" };

function weakCriterion(criterion: string, step: PlanStep): boolean {
  const norm = criterion.trim().toLowerCase().replace(/[.!\s]+$/g, "");
  if (norm.length < 8) return true;
  if (GENERIC_CRITERIA.has(norm)) return true;
  return norm === step.title.trim().toLowerCase().replace(/[.!\s]+$/g, "");
}

/**
 * Semantic checks on a plan that already passed the schema. Errors reject the plan; warnings are
 * shown to the user. The input is never trusted: nothing here relies on the model's own claims.
 */
export function validatePlan(input: Plan, options: ValidateOptions): ValidationResult {
  const issues: ValidationIssue[] = [];
  const err = (code: ValidationIssue["code"], message: string, stepId?: string): void => void issues.push({ severity: "error", code, message, ...(stepId ? { stepId } : {}) });

  // Work on a copy so normalisation never mutates what the model returned.
  const plan: Plan = { ...input, steps: input.steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn], completionCriteria: [...s.completionCriteria], capabilities: [...s.capabilities], targets: [...s.targets] })) };
  const steps = plan.steps;

  if (steps.length === 0) err("empty-plan", "The plan has no steps.");
  if (steps.length > options.maxSteps) err("too-many-steps", `The plan has ${steps.length} steps; the limit is ${options.maxSteps}.`);

  const seen = new Set<string>();
  for (const s of steps) {
    if (seen.has(s.id)) err("duplicate-id", `Step id "${s.id}" is used more than once.`, s.id);
    seen.add(s.id);
  }

  for (const s of steps) {
    for (const dep of s.dependsOn) {
      if (dep === s.id) err("self-dependency", `Step "${s.id}" depends on itself.`, s.id);
      else if (!seen.has(dep)) err("unknown-dependency", `Step "${s.id}" depends on "${dep}", which is not a step in the plan.`, s.id);
    }
    if (new Set(s.dependsOn).size !== s.dependsOn.length) err("unknown-dependency", `Step "${s.id}" lists the same dependency more than once.`, s.id);
  }

  const { cycle } = findCycle(steps);
  if (cycle) err("cycle", `Circular dependency: ${cycle.join(" -> ")}.`, cycle[0]);

  for (const s of steps) {
    s.completionCriteria.forEach((c) => {
      if (weakCriterion(c, s)) err("weak-criteria", `Step "${s.id}" has a completion criterion that is not meaningful: "${c.length > 60 ? `${c.slice(0, 57)}...` : c}".`, s.id);
    });
    for (const t of s.targets) {
      const problem = checkTargetPath(t);
      if (problem) err("unsafe-target", `Step "${s.id}" targets an unsafe path (${problem}).`, s.id);
    }
    if (READ_ONLY_CATEGORIES.includes(options.category) && (s.capabilities.includes("modify-files") || s.capabilities.includes("run-command") || s.capabilities.includes("git-change"))) {
      err("read-only-task-modifies", `Step "${s.id}" would modify files or run commands, but "${options.category}" tasks are read-only.`, s.id);
    }
    // Safe normalisation: a step that can change things is never "low" risk.
    for (const cap of s.capabilities) {
      const floor = RISK_FLOOR[cap];
      if (floor && RISK_ORDER[s.risk] < RISK_ORDER[floor]) {
        issues.push({ severity: "warning", code: "risk-raised", stepId: s.id, message: `Step "${s.id}" risk raised from ${s.risk} to ${floor} because it uses ${cap}.` });
        s.risk = floor;
      }
    }
  }

  // Every step that changes files must be followed (transitively) by a step that verifies the change.
  if (!cycle) {
    for (const s of steps.filter((x) => x.capabilities.includes("modify-files"))) {
      const verified = steps.some((o) => o.id !== s.id && transitiveDependencies(steps, o.id).includes(s.id) && VERIFY_WORDS.test(`${o.title} ${o.description}`));
      if (!verified) err("missing-verification", `Step "${s.id}" changes files but no later step depends on it to verify, test or review the change.`, s.id);
    }
  }

  return { valid: !issues.some((i) => i.severity === "error"), issues, plan };
}

/** Plain-language list of errors, used to ask the model for a corrected plan. */
export function describeIssues(issues: readonly ValidationIssue[]): string {
  return issues.filter((i) => i.severity === "error").map((i) => `- ${i.message}`).join("\n");
}
