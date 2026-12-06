import { SCOPES, compareVersions, type HostFacts, type Scope } from "../types";
import { capabilityNotes, checkDependency, compatibilityProblems, parseDependency } from "./skill-validator";
import type { BrokenSkill, SkillRecord, SkillView } from "./skill-types";

export interface RegistryInput {
  records: readonly SkillRecord[];
  broken: readonly BrokenSkill[];
  host: HostFacts;
  disabled: ReadonlySet<string>;
  /** Ids of repository (workspace) skills the user enabled for THIS project. */
  workspaceEnabled: ReadonlySet<string>;
  available?: ReadonlySet<string>;
}

export interface Resolved {
  record: SkillRecord;
  enabled: boolean;
  problems: string[];
  warnings: string[];
  shadows: Scope[];
}

/** The merged view of every skill source: precedence, duplicates, compatibility, dependencies. Pure. */
export class SkillRegistry {
  readonly #by = new Map<string, Resolved>();
  readonly broken: BrokenSkill[];

  constructor(input: RegistryInput) {
    this.broken = [...input.broken];
    const groups = new Map<string, SkillRecord[]>();
    for (const r of input.records) groups.set(r.id, [...(groups.get(r.id) ?? []), r]);
    for (const [id, list] of groups) {
      const top = Math.max(...list.map((r) => SCOPES.indexOf(r.scope)));
      const winners = list.filter((r) => SCOPES.indexOf(r.scope) === top);
      if (winners.length > 1) {
        // two skills with the same id in the same place: neither can be trusted to be "the" one
        for (const w of winners) this.broken.push({ scope: w.scope, dir: w.dir, id, issues: [{ level: "error", message: `Duplicate skill id "${id}" in the same location; none of them is used.` }] });
        continue;
      }
      const record = winners[0]!;
      const shadows = list.filter((r) => r !== record).map((r) => r.scope);
      const enabled = record.scope === "workspace" ? input.workspaceEnabled.has(id) : !input.disabled.has(id);
      const problems = compatibilityProblems({ manifest: record.manifest, host: input.host });
      const warnings = [...record.issues.filter((i) => i.level === "warning").map((i) => i.message), ...capabilityNotes(record.manifest, input.available)];
      for (const i of record.issues) if (i.level === "error") problems.push(i.message);
      this.#by.set(id, { record, enabled, problems, warnings, shadows });
    }
    // dependencies (after every skill is known)
    for (const r of this.#by.values()) {
      for (const dep of r.record.manifest.dependencies) {
        const found = this.#by.get(parseDependency(dep).id);
        const msg = checkDependency(dep, found?.record.manifest);
        if (msg) r.problems.push(msg);
        else if (found && (!found.enabled || found.problems.length > 0)) r.problems.push(`requires "${found.record.id}", which is ${found.enabled ? "not usable" : "disabled"}`);
      }
    }
    for (const id of this.#cyclic()) this.#by.get(id)!.problems.push("is part of a dependency cycle");
  }

  #cyclic(): string[] {
    const bad = new Set<string>();
    const state = new Map<string, 1 | 2>();
    const visit = (id: string, stack: string[]): void => {
      const s = state.get(id);
      if (s === 2) return;
      if (s === 1) {
        for (const x of stack.slice(stack.indexOf(id))) bad.add(x);
        return;
      }
      state.set(id, 1);
      for (const d of this.#by.get(id)?.record.manifest.dependencies ?? []) {
        const did = parseDependency(d).id;
        if (this.#by.has(did)) visit(did, [...stack, id]);
      }
      state.set(id, 2);
    };
    for (const id of this.#by.keys()) visit(id, []);
    return [...bad];
  }

  get(id: string): Resolved | undefined {
    return this.#by.get(id);
  }

  ids(): string[] {
    return [...this.#by.keys()].sort();
  }

  usable(id: string): boolean {
    const r = this.#by.get(id);
    return !!r && r.enabled && r.problems.length === 0;
  }

  /** The skill and everything it depends on, dependencies first. Only valid for usable skills. */
  closure(id: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const visit = (x: string): void => {
      if (seen.has(x)) return;
      seen.add(x);
      for (const d of this.#by.get(x)?.record.manifest.dependencies ?? []) visit(parseDependency(d).id);
      out.push(x);
    };
    visit(id);
    return out;
  }

  views(): SkillView[] {
    return this.ids().map((id) => this.view(id)!);
  }

  view(id: string): SkillView | null {
    const r = this.#by.get(id);
    if (!r) return null;
    const m = r.record.manifest;
    return {
      id,
      title: m.title ?? id,
      description: m.description,
      version: m.version,
      author: m.author,
      scope: r.record.scope,
      enabled: r.enabled,
      compatible: r.problems.length === 0,
      problems: r.problems,
      warnings: r.warnings,
      shadows: r.shadows,
      capabilities: m.capabilities,
      platforms: m.platforms,
      dependencies: m.dependencies,
    };
  }

  newest(ids: readonly string[]): string | null {
    return ids.reduce<string | null>((best, id) => (best === null || compareVersions(this.#by.get(id)!.record.manifest.version, this.#by.get(best)!.record.manifest.version) > 0 ? id : best), null);
  }
}
