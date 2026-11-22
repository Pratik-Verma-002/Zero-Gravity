import type { NetworkSettings } from "../config/schema";
import type { ContextPolicy } from "../context/context-policy";
import type { ChatBackend } from "../providers/backend";
import type { TokenUsage } from "../providers/types";
import { redactSecrets } from "../utils/redact";
import { AgentError } from "./agent-errors";
import type { AgentEventBus } from "./agent-events";
import type { StepState, TaskState } from "./agent-state";
import type { Capability } from "./agent-types";
import { boundText, providerSafeError } from "./execution/execution-result";
import type { ProviderError } from "../providers/types";
import { analyzeTask } from "./planner/task-analyzer";
import { planTask } from "./planner/task-planner";

const describe = (e: ProviderError): string => providerSafeError(e).message;

export interface AgentEngineDeps {
  backend: () => ChatBackend | null;
  bus: AgentEventBus;
  network: () => NetworkSettings;
  policy: () => ContextPolicy;
  maxSteps: () => number;
  maxRepairs: () => number;
  available: () => readonly Capability[];
  onUsage?: (usage: TokenUsage | undefined) => void;
}

/**
 * Understanding and planning: turns a request into an analysed, validated, approvable plan using the
 * REAL configured provider. If no provider is connected this throws; it never produces a pretend plan.
 */
export class AgentEngine {
  readonly #deps: AgentEngineDeps;

  constructor(deps: AgentEngineDeps) {
    this.#deps = deps;
  }

  /**
   * Run the pipeline from the task's current status ("analyzing" or "planning"). On return the task is in one of:
   * awaiting-approval, plan-invalid, needs-clarification, failed or cancelled.
   */
  async prepare(task: TaskState, signal: AbortSignal, revision?: { feedback: string }): Promise<void> {
    const backend = this.#deps.backend();
    if (backend === null) throw new AgentError("no-provider", "No AI provider is connected, so the task cannot be analysed or planned. Nothing was simulated.", "Use /provider to choose one, then try again.");
    const common = {
      backend,
      repairs: this.#deps.maxRepairs(),
      signal,
      network: this.#deps.network(),
      policy: this.#deps.policy(),
      ...(this.#deps.onUsage ? { onUsage: this.#deps.onUsage } : {}),
    };
    const emit = this.#deps.bus.emit.bind(this.#deps.bus, task.id);
    try {
      if (task.status === "analyzing") {
        const a = await analyzeTask(common, task.request, task.userNotes);
        if (a.status === "cancelled") return this.#cancelled(task);
        if (a.status === "failed") return this.#fail(task, `Analysis failed: ${describe(a.error)}`);
        if (a.status === "invalid") return this.#fail(task, "The AI model did not return a usable task analysis, even after asking it to correct itself. Try rephrasing the request.");
        task.analysis = a.value;
        emit({ type: "task_analyzed", category: a.value.category, needsClarification: a.value.clarifyingQuestions.length > 0 });
        if (a.value.clarifyingQuestions.length > 0) {
          task.setStatus("needs-clarification");
          return;
        }
        task.setStatus("planning");
      }
      const analysis = task.analysis;
      if (!analysis) throw new AgentError("invalid-state", "The task has no analysis to plan from.");

      const keptStates: StepState[] = revision ? task.stepIds.map((id) => task.step(id)).filter((s) => s.status === "completed") : [];
      const keptIds = new Set(keptStates.map((s) => s.id));
      const kept = task.plan?.steps.filter((s) => keptIds.has(s.id)) ?? [];
      const out = await planTask(
        {
          ...common,
          analysis,
          available: this.#deps.available(),
          maxSteps: this.#deps.maxSteps(),
          onGenerated: (attempt, steps) => emit({ type: "plan_generated", steps, attempt }),
          onValidated: (attempt, valid, issues) => emit({ type: "plan_validated", valid, issues, attempt }),
        },
        {
          request: task.request,
          notes: task.userNotes,
          kept,
          keptSummaries: kept.map((s) => ({ id: s.id, title: s.title, summary: boundText(task.step(s.id).result?.summary ?? "", 300).text })),
          ...(revision ? { revision: { feedback: redactSecrets(revision.feedback), previousTitles: task.plan?.steps.map((s) => s.title) ?? [] } } : {}),
        },
      );
      if (out.status === "cancelled") return this.#cancelled(task);
      if (out.status === "failed") return this.#fail(task, `Planning failed: ${describe(out.error)}`);
      if (out.status === "invalid") {
        task.issues = out.issues ?? [];
        task.failureNote = "The AI model could not produce a valid plan, even after being asked to correct it.";
        task.setStatus("plan-invalid");
        return;
      }
      task.issues = out.value.issues;
      task.setPlan(out.value.plan, keptStates);
      task.failureNote = null;
      task.setStatus("awaiting-approval");
    } catch (err) {
      if (err instanceof AgentError) {
        task.failureNote = err.message;
        if (task.status === "analyzing" || task.status === "planning") task.setStatus("failed");
        throw err;
      }
      throw err;
    }
  }

  #fail(task: TaskState, note: string): void {
    task.failureNote = redactSecrets(note);
    task.setStatus("failed");
  }

  #cancelled(task: TaskState): void {
    task.setStatus("cancelled");
    this.#deps.bus.emit(task.id, { type: "task_cancelled" });
  }
}
