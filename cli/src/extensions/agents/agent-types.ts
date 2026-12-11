import { z } from "zod";
import type { Capability } from "../../agent/agent-types";
import { ID_PATTERN, SEMVER, type Scope } from "../types";

/** Custom agent definition, `schema: 1`. Unknown keys are rejected. A definition only REQUESTS things: it can never grant them. */
export const AGENT_SCHEMA_VERSION = 1;
const Text = (max: number) => z.string().trim().min(1).max(max);

export const AgentPermissionsSchema = z
  .object({
    filesystem: z.enum(["none", "read", "edit"]).default("read"),
    terminal: z.enum(["deny", "ask"]).default("deny"),
    git: z.enum(["none", "read", "change"]).default("none"),
    mcp: z.enum(["none", "ask"]).default("none"),
  })
  .strict();
export type AgentPermissions = z.infer<typeof AgentPermissionsSchema>;

export const AgentDefinitionSchema = z
  .object({
    schema: z.literal(AGENT_SCHEMA_VERSION).default(AGENT_SCHEMA_VERSION),
    id: z.string().regex(ID_PATTERN, "use lowercase letters, digits and single dashes, starting with a letter").max(48),
    name: Text(80),
    description: Text(300),
    version: z.string().regex(SEMVER, "use a version like 1.0.0").default("1.0.0"),
    author: Text(100).optional(),
    /** `inherit` means "whatever the current session uses". A named provider must already be set up; zg never switches your saved settings. */
    model: z.object({ provider: Text(40).default("inherit"), name: Text(100).default("inherit") }).strict().prefault({}),
    /** Task guidance for the agent. It cannot change zg's rules, permissions or approvals. */
    instructions: z.string().trim().min(1).max(8_000),
    /** Skills that guide this agent (ids). Missing or unusable skills are reported, not silently ignored. */
    skills: z.array(z.string().regex(ID_PATTERN)).max(8).default([]),
    /** External tools it may ask for: `server.tool`, `server.*`, `plugin-id.tool`. Only used with permissions.mcp = ask. */
    tools: z.array(z.string().regex(/^[A-Za-z0-9_.:*-]{1,100}$/)).max(30).default([]),
    permissions: AgentPermissionsSchema.prefault({}),
    limits: z.object({ maxSteps: z.number().int().min(1).max(30).optional(), timeoutSeconds: z.number().int().min(10).max(7_200).optional() }).strict().prefault({}),
    context: z.object({ windowSize: z.number().int().min(1_000).max(2_000_000).optional() }).strict().prefault({}),
    output: z.object({ format: z.enum(["concise", "detailed"]).default("concise"), notes: Text(200).optional() }).strict().prefault({}),
  })
  .strict();
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

export interface AgentRecord {
  id: string;
  scope: Scope;
  /** The file it was read from (empty for built-ins). */
  file: string;
  def: AgentDefinition;
}

export interface BrokenAgent {
  scope: Scope;
  file: string;
  id: string | null;
  message: string;
}

export interface AgentView {
  id: string;
  name: string;
  description: string;
  version: string;
  scope: Scope;
  enabled: boolean;
  problems: string[];
  warnings: string[];
  shadows: Scope[];
  permissions: AgentPermissions;
  capabilities: Capability[];
  skills: string[];
  provider: string;
  model: string;
}

export const AGENT_RUN_STATUSES = ["planning", "needs-clarification", "awaiting-approval", "running", "awaiting-step-approval", "paused", "completed", "incomplete", "failed", "cancelled", "rejected", "timed-out"] as const;
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];
