import { ExtensionError } from "../errors";
import { describeZodIssues } from "../skills/skill-parser";
import { parseYaml } from "../yaml-lite";
import { AgentDefinitionSchema, type AgentDefinition } from "./agent-types";

export const AGENT_EXTENSIONS = [".yaml", ".yml", ".json"] as const;

export function parseAgentDefinition(text: string, file: string): AgentDefinition {
  let raw: unknown;
  if (file.endsWith(".json")) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ExtensionError("invalid-yaml", `${file} is not valid JSON.`);
    }
  } else raw = parseYaml(text);
  const res = AgentDefinitionSchema.safeParse(raw);
  if (!res.success) throw new ExtensionError("invalid-manifest", `The agent definition is not valid: ${describeZodIssues(res.error.issues).join("; ")}.`, "See docs/CUSTOM-AGENTS.md for the format.");
  return res.data;
}

/** Hints that an agent asks for more than it can use (reported as warnings; permissions still decide). */
export function definitionWarnings(d: AgentDefinition): string[] {
  const w: string[] = [];
  if (d.tools.length > 0 && d.permissions.mcp === "none") w.push("It lists tools but permissions.mcp is none, so they will not be used.");
  if (d.permissions.mcp === "ask" && d.tools.length === 0) w.push("permissions.mcp is ask but no tools are listed, so no external tool can be chosen.");
  if (d.permissions.git === "change" && d.permissions.filesystem === "none") w.push("It may change Git state but cannot read files.");
  return w;
}
