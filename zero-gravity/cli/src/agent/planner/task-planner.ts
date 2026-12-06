import { PlanSchema, type Capability, type Plan, type PlanStep, type TaskAnalysis, type ValidationIssue } from "../agent-types";
import { describeIssues, validatePlan } from "./plan-validator";
import { planMessages } from "./plan-prompts";
import { requestStructured, type ParseOutcome, type StructuredRequest, type StructuredResult } from "./structured-request";
import { zodFeedback } from "./task-analyzer";

export interface PlannerDeps extends Omit<StructuredRequest<Plan>, "messages" | "parse" | "onAttempt"> {
  analysis: TaskAnalysis;
  available: readonly Capability[];
  maxSteps: number;
  /** Called when a reply matched the plan schema (before semantic validation). */
  onGenerated?: (attempt: number, steps: number) => void;
  /** Called with the semantic validation result of each structurally valid reply. */
  onValidated?: (attempt: number, valid: boolean, issues: readonly ValidationIssue[]) => void;
}

export interface PlanInput {
  request: string;
  notes: readonly string[];
  /** Completed steps from an earlier plan version; they are carried over unchanged. */
  kept: readonly PlanStep[];
  keptSummaries: readonly { id: string; title: string; summary: string }[];
  revision?: { feedback: string; previousTitles: readonly string[] };
}

export interface PlanOutput {
  plan: Plan;
  issues: ValidationIssue[];
}

/**
 * Generate a plan with the configured provider, then validate it. An invalid plan is sent back to
 * the model for correction (a bounded number of times); if it is still invalid the caller gets the
 * issues and the plan is NOT usable. No plan is ever made up locally.
 */
export function planTask(deps: PlannerDeps, input: PlanInput): Promise<StructuredResult<PlanOutput> & { issues?: ValidationIssue[] }> {
  let lastIssues: ValidationIssue[] = [];
  let attempt = 0;
  const parse = (raw: unknown): ParseOutcome<PlanOutput> => {
    attempt += 1;
    const parsed = PlanSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, feedback: `The JSON did not match the required shape:\n${zodFeedback(parsed.error)}` };
    deps.onGenerated?.(attempt, parsed.data.steps.length);
    const merged: Plan = { ...parsed.data, steps: [...input.kept, ...parsed.data.steps] };
    const result = validatePlan(merged, { category: deps.analysis.category, maxSteps: deps.maxSteps });
    lastIssues = result.issues;
    deps.onValidated?.(attempt, result.valid, result.issues);
    if (!result.valid) return { ok: false, feedback: `The plan failed validation:\n${describeIssues(result.issues)}` };
    return { ok: true, value: { plan: result.plan, issues: result.issues } };
  };
  return requestStructured<PlanOutput>({
    ...deps,
    messages: planMessages({
      request: input.request,
      notes: input.notes,
      analysis: deps.analysis,
      available: deps.available,
      maxSteps: deps.maxSteps,
      completed: input.keptSummaries,
      ...(input.revision ? { revision: input.revision } : {}),
    }),
    parse,
  }).then((r) => (r.status === "invalid" ? { ...r, issues: lastIssues } : r));
}
