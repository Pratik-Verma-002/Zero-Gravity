import { TaskAnalysisSchema, type TaskAnalysis } from "../agent-types";
import { analysisMessages } from "./plan-prompts";
import { isSafeTarget } from "./protected-paths";
import { requestStructured, type ParseOutcome, type StructuredResult } from "./structured-request";
import type { StructuredRequest } from "./structured-request";

export type AnalyzerDeps = Omit<StructuredRequest<TaskAnalysis>, "messages" | "parse">;

function zodFeedback(error: { issues: readonly { path: PropertyKey[]; message: string }[] }): string {
  return error.issues.slice(0, 8).map((i) => `- ${i.path.map(String).join(".") || "value"}: ${i.message}`).join("\n").slice(0, 1_500);
}

/** Parse and sanitise the model's analysis. Paths that are absolute, outside the project or protected are dropped. */
export function parseAnalysis(raw: unknown): ParseOutcome<TaskAnalysis> {
  const parsed = TaskAnalysisSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, feedback: `The JSON did not match the required shape:\n${zodFeedback(parsed.error)}` };
  const a = parsed.data;
  const safe = a.relevantFiles.filter(isSafeTarget);
  const dropped = a.relevantFiles.length - safe.length;
  return {
    ok: true,
    value: {
      ...a,
      relevantFiles: safe,
      risks: dropped > 0 ? [...a.risks, `The analysis mentioned ${dropped} file path(s) that are not allowed (absolute, outside the project or protected); they were ignored.`] : a.risks,
    },
  };
}

/** Understand the request using the configured AI provider. Never fabricates an analysis. */
export function analyzeTask(deps: AnalyzerDeps, request: string, notes: readonly string[]): Promise<StructuredResult<TaskAnalysis>> {
  return requestStructured<TaskAnalysis>({ ...deps, messages: analysisMessages(request, notes), parse: parseAnalysis });
}

export { zodFeedback };
