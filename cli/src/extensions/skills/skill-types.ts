import { z } from "zod";
import { CAPABILITIES } from "../../agent/agent-types";
import { ID_PATTERN, PLATFORM_NAMES, SEMVER, type Scope } from "../types";

/** The skill manifest schema (`schema: 1`). Unknown keys are rejected so typos are caught instead of silently ignored. */
export const SKILL_SCHEMA_VERSION = 1;

const Text = (max: number) => z.string().trim().min(1).max(max);
const ConfigOption = z
  .object({
    description: Text(200),
    default: z.union([z.string().max(200), z.number(), z.boolean()]).optional(),
    type: z.enum(["string", "number", "boolean"]).default("string"),
  })
  .strict();

export const SkillManifestSchema = z
  .object({
    schema: z.literal(SKILL_SCHEMA_VERSION).default(SKILL_SCHEMA_VERSION),
    /** The skill id: lowercase letters, digits and single dashes. */
    name: z.string().regex(ID_PATTERN, "use lowercase letters, digits and single dashes, starting with a letter").max(48),
    title: Text(80).optional(),
    description: Text(300),
    version: z.string().regex(SEMVER, "use a version like 1.0.0"),
    author: Text(100),
    license: Text(40).optional(),
    /** Relative path of the Markdown (or text) instructions. */
    instructions: Text(120).default("SKILL.md"),
    platforms: z.array(z.enum(PLATFORM_NAMES)).max(8).default(["any"]),
    /** Agent capabilities the skill needs to be useful. They are only checked; a skill can never grant itself any. */
    capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).default([]),
    /** Tools the skill would like to use if they exist (capability names or `server.tool` ids). Recommendations only. */
    tools: z.array(z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/)).max(20).default([]),
    /** Other skills this one builds on: `id` or `id@>=1.0.0`. */
    dependencies: z.array(z.string().regex(/^[a-z][a-z0-9-]*(@[\^>=0-9.x*-]+)?$/, "use id or id@version")).max(10).default([]),
    config: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/), ConfigOption).prefault({}),
    examples: z.array(Text(200)).max(10).default([]),
    /** Hints for recommendations. They never activate a skill by themselves. */
    triggers: z
      .object({ files: z.array(Text(80)).max(20).default([]), keywords: z.array(Text(40)).max(20).default([]) })
      .strict()
      .prefault({}),
  })
  .strict();
export type SkillManifest = z.infer<typeof SkillManifestSchema>;

export interface SkillIssue {
  level: "error" | "warning";
  message: string;
}

export interface SkillRecord {
  id: string;
  scope: Scope;
  /** Folder (empty for built-ins). */
  dir: string;
  manifest: SkillManifest;
  /** Instructions text (bounded). Untrusted: it is data, never policy. */
  instructions: string;
  resources: string[];
  issues: SkillIssue[];
  /** Fingerprint of the files, when read from disk. */
  hash: string | null;
}

export interface BrokenSkill {
  scope: Scope;
  dir: string;
  id: string | null;
  issues: SkillIssue[];
}

export interface SkillView {
  id: string;
  title: string;
  description: string;
  version: string;
  author: string;
  scope: Scope;
  enabled: boolean;
  compatible: boolean;
  /** Why it is unavailable, when it is. */
  problems: string[];
  warnings: string[];
  /** A skill of lower precedence with the same id that this one replaces. */
  shadows: Scope[];
  capabilities: string[];
  platforms: string[];
  dependencies: string[];
}

export const MAX_INSTRUCTION_BYTES = 32 * 1024;
