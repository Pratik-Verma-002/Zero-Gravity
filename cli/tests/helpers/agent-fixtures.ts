import type { ChatBackend } from "../../src/providers/backend";
import { MockBackend } from "../../src/chat/backends/mock-backend";
import type { Capability, Plan, PlanStep, TaskAnalysis } from "../../src/agent/agent-types";
import { providerError } from "../../src/providers/errors";
import type { ChatMessage, ProviderError, StreamEvent } from "../../src/providers/types";
import type { ToolGateway, ToolOutcome, ToolRequest } from "../../src/agent/execution/tool-gateway";

export type CallKind = "analysis" | "plan" | "step" | "proposal" | "command" | "other";
export interface ScriptedCall {
  kind: CallKind;
  messages: ChatMessage[];
  /** 1-based number of calls of this kind so far. */
  n: number;
  stepId?: string;
}
export type Reply = string | { error: ProviderError } | { hang: true };

export function kindOf(messages: readonly ChatMessage[]): CallKind {
  const sys = messages[0]?.content ?? "";
  if (sys.includes("analyse a coding-related request")) return "analysis";
  if (sys.includes("create an execution plan")) return "plan";
  if (sys.includes("carrying out ONE step")) return "step";
  if (sys.includes("prepare file changes")) return "proposal";
  if (sys.includes("propose ONE terminal command")) return "command";
  return "other";
}

export type ScriptedBackend = ChatBackend & { calls: ScriptedCall[]; ofKind(kind: CallKind): ScriptedCall[] };

/** A deterministic provider for agent tests. It is a test double, never shipped. */
export function scriptedBackend(handler: (call: ScriptedCall) => Reply): ScriptedBackend {
  const base = new MockBackend();
  const calls: ScriptedCall[] = [];
  const counts: Record<string, number> = {};
  const backend = Object.assign(Object.create(base) as ChatBackend, {
    id: "mock",
    model: "mock-1",
    calls,
    ofKind: (kind: CallKind) => calls.filter((c) => c.kind === kind),
    chat: async function* (messages: readonly ChatMessage[], options?: { signal?: AbortSignal }): AsyncGenerator<StreamEvent> {
      const kind = kindOf(messages);
      counts[kind] = (counts[kind] ?? 0) + 1;
      const user = messages[messages.length - 1]?.content ?? "";
      const stepId = /YOUR STEP ([A-Za-z0-9_-]+):/.exec(user)?.[1];
      const call: ScriptedCall = { kind, messages: messages.map((m) => ({ ...m })), n: counts[kind]!, ...(stepId ? { stepId } : {}) };
      calls.push(call);
      const reply = handler(call);
      if (typeof reply === "object" && "error" in reply) {
        yield { type: "error", error: reply.error };
        return;
      }
      if (typeof reply === "object" && "hang" in reply) {
        await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
        yield { type: "error", error: providerError("mock", "cancelled") };
        return;
      }
      for (let i = 0; i < reply.length; i += 12) yield { type: "text", text: reply.slice(i, i + 12) };
      yield { type: "usage", usage: { inputTokens: 5, outputTokens: 3 } };
      yield { type: "done", finishReason: "stop" };
    },
  });
  return backend as ScriptedBackend;
}

export const step = (id: string, over: Partial<PlanStep> = {}): PlanStep => ({
  id,
  title: `Do ${id}`,
  description: `Carry out ${id} for the request.`,
  dependsOn: [],
  expectedResult: `Result of ${id}`,
  risk: "low",
  completionCriteria: [`${id} produced a concrete written result`],
  capabilities: [],
  targets: [],
  ...over,
});

/** A chain s1 -> s2 -> s3, all reasoning steps (no tools needed). */
export const chainPlan = (n = 3): Plan => ({
  title: "Explain the module",
  summary: "Three reasoning steps.",
  steps: Array.from({ length: n }, (_, i) => step(`s${i + 1}`, { dependsOn: i === 0 ? [] : [`s${i}`] })),
});

export const analysis = (over: Partial<TaskAnalysis> = {}): TaskAnalysis => ({
  objective: "Explain how the module works",
  category: "explain-code",
  expectedOutcome: "A clear written explanation",
  relevantFiles: [],
  technicalRequirements: [],
  constraints: [],
  risks: [],
  missingInformation: [],
  completionCriteria: ["The explanation covers the main flow"],
  needsFileChanges: false,
  clarifyingQuestions: [],
  ...over,
});

export const json = (value: unknown): string => JSON.stringify(value);

/** Standard happy-path script: analysis -> plan -> step text. */
export function happyBackend(plan: Plan = chainPlan(), a: Partial<TaskAnalysis> = {}, stepText: (id: string) => Reply = (id) => `Output of ${id}.`): ScriptedBackend {
  return scriptedBackend((c) => {
    if (c.kind === "analysis") return json(analysis(a));
    if (c.kind === "plan") return json(plan);
    if (c.kind === "step") return stepText(c.stepId ?? "?");
    return "ok";
  });
}

/** A gateway that records what it was asked to do. */
export function fakeGateway(available: Capability[], handler: (r: ToolRequest) => ToolOutcome = () => ({ ok: true, summary: "done" })): ToolGateway & { requests: ToolRequest[] } {
  const requests: ToolRequest[] = [];
  return {
    requests,
    available: () => new Set(available),
    execute: async (r) => {
      requests.push(r);
      return handler(r);
    },
  };
}
