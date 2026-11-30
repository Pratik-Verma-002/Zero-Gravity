import type { Capability } from "../../agent/agent-types";
import { SCOPES, type Scope } from "../types";
import { definitionWarnings } from "./agent-validator";
import type { AgentPermissions, AgentRecord, AgentView, BrokenAgent } from "./agent-types";

export function capabilitiesFor(p: AgentPermissions): Capability[] {
  const out: Capability[] = [];
  if (p.filesystem !== "none") out.push("read-files");
  if (p.filesystem === "edit") out.push("modify-files");
  if (p.terminal === "ask") out.push("run-command");
  if (p.git !== "none") out.push("git-read");
  if (p.git === "change") out.push("git-change");
  if (p.mcp === "ask") out.push("mcp-call");
  return out;
}

export interface AgentRegistryInput {
  records: readonly AgentRecord[];
  broken: readonly BrokenAgent[];
  disabled: ReadonlySet<string>;
  workspaceEnabled: ReadonlySet<string>;
  /** Skill ids that exist and are usable (for the missing-skill warning). */
  usableSkills?: ReadonlySet<string>;
}

export interface ResolvedAgent {
  record: AgentRecord;
  enabled: boolean;
  problems: string[];
  warnings: string[];
  shadows: Scope[];
}

/** The merged view of every agent source: precedence, duplicates, enablement. Pure. */
export class AgentRegistry {
  readonly #by = new Map<string, ResolvedAgent>();
  readonly broken: BrokenAgent[];

  constructor(i: AgentRegistryInput) {
    this.broken = [...i.broken];
    const groups = new Map<string, AgentRecord[]>();
    for (const r of i.records) groups.set(r.id, [...(groups.get(r.id) ?? []), r]);
    for (const [id, list] of groups) {
      const top = Math.max(...list.map((r) => SCOPES.indexOf(r.scope)));
      const winners = list.filter((r) => SCOPES.indexOf(r.scope) === top);
      if (winners.length > 1) {
        for (const w of winners) this.broken.push({ scope: w.scope, file: w.file, id, message: `Duplicate agent id "${id}" in the same location; none of them is used.` });
        continue;
      }
      const record = winners[0]!;
      const warnings = definitionWarnings(record.def);
      if (i.usableSkills) for (const s of record.def.skills) if (!i.usableSkills.has(s)) warnings.push(`its skill "${s}" is not available, so it will not guide this agent`);
      this.#by.set(id, { record, enabled: record.scope === "workspace" ? i.workspaceEnabled.has(id) : !i.disabled.has(id), problems: [], warnings, shadows: list.filter((r) => r !== record).map((r) => r.scope) });
    }
  }

  get(id: string): ResolvedAgent | undefined {
    return this.#by.get(id);
  }
  ids(): string[] {
    return [...this.#by.keys()].sort();
  }
  usable(id: string): boolean {
    const r = this.#by.get(id);
    return !!r && r.enabled && r.problems.length === 0;
  }
  view(id: string): AgentView | null {
    const r = this.#by.get(id);
    if (!r) return null;
    const d = r.record.def;
    return { id, name: d.name, description: d.description, version: d.version, scope: r.record.scope, enabled: r.enabled, problems: r.problems, warnings: r.warnings, shadows: r.shadows, permissions: d.permissions, capabilities: capabilitiesFor(d.permissions), skills: d.skills, provider: d.model.provider, model: d.model.name };
  }
  views(): AgentView[] {
    return this.ids().map((i) => this.view(i)!);
  }
}
