import { AgentController } from "../../agent/agent-controller";
import type { TaskView } from "../../agent/agent-state";
import type { ToolGateway } from "../../agent/execution/tool-gateway";
import type { Config } from "../../config/schema";
import type { ChatBackend } from "../../providers/backend";
import { fenceUntrusted, GUIDANCE_PREAMBLE } from "../fence";
import { withGuidance } from "../guided-backend";
import type { AgentDefinition, AgentRunStatus } from "./agent-types";
import type { Scope } from "../types";

export type RunConfig = Pick<Config, "agent" | "network" | "context" | "approvalMode" | "streaming">;

/** The agent's role as guidance text. Fenced and labelled: it cannot override zg's rules (they are enforced in code). */
export function agentGuidance(def: AgentDefinition, scope: Scope, skillsText: string): string {
  const format = def.output.format === "detailed" ? "Explain your reasoning and give detail where it helps." : "Keep answers short and direct.";
  const role = `${def.instructions}\n${format}${def.output.notes ? `\n${def.output.notes}` : ""}`;
  return [GUIDANCE_PREAMBLE, `Agent role: ${def.name} (${scope})`, fenceUntrusted(`agent:${def.id}@${def.version}`, role), skillsText && skillsText.startsWith(GUIDANCE_PREAMBLE) ? skillsText.slice(GUIDANCE_PREAMBLE.length).trim() : skillsText].filter((x) => x !== "").join("\n\n");
}

/** Limits a definition can ask for. They can only be stricter than the global settings. */
export function runConfig(base: RunConfig, def: AgentDefinition): RunConfig {
  const maxSteps = Math.min(base.agent.maxSteps, def.limits.maxSteps ?? base.agent.maxSteps);
  const windowSize = Math.min(base.context.windowSize, def.context.windowSize ?? base.context.windowSize);
  return { ...base, agent: { ...base.agent, maxSteps }, context: { ...base.context, windowSize } };
}

const TERMINAL: readonly AgentRunStatus[] = ["completed", "failed", "cancelled", "rejected", "timed-out", "incomplete"];
export const isTerminal = (s: AgentRunStatus): boolean => TERMINAL.includes(s);

export function runStatusOf(view: TaskView | null, timedOut: boolean): AgentRunStatus {
  if (timedOut) return "timed-out";
  if (!view) return "planning";
  switch (view.status) {
    case "analyzing":
    case "planning":
      return "planning";
    case "plan-invalid":
      return "failed";
    default:
      return view.status as AgentRunStatus;
  }
}

/**
 * One specialist run: its own controller (so its own task list, plan and approvals), a backend with the agent's guidance,
 * and a gateway restricted to what the definition asks for AND the global permissions allow.
 */
export class AgentRun {
  readonly id: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly request: string;
  readonly depth: number;
  readonly parentRunId: string | null;
  readonly createdAt: Date;
  readonly controller: AgentController;
  timedOut = false;
  timer: NodeJS.Timeout | null = null;
  claimed = false;
  note: string | null = null;

  constructor(o: { id: string; def: AgentDefinition; request: string; depth: number; parentRunId: string | null; backend: ChatBackend; guidance: string; gateway: ToolGateway; config: () => RunConfig; now: () => Date }) {
    this.id = o.id;
    this.agentId = o.def.id;
    this.agentName = o.def.name;
    this.request = o.request;
    this.depth = o.depth;
    this.parentRunId = o.parentRunId;
    this.createdAt = o.now();
    let n = 0;
    this.controller = new AgentController({ backend: () => withGuidance(o.backend, () => o.guidance), config: o.config, gateway: o.gateway, newId: () => `${o.id}-T${++n}`, now: o.now });
  }

  view(): TaskView | null {
    return this.controller.current()?.snapshot() ?? null;
  }
  get status(): AgentRunStatus {
    return runStatusOf(this.view(), this.timedOut);
  }
}
