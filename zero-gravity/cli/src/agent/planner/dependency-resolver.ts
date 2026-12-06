import type { PlanStep, StepStatus } from "../agent-types";

type Dep = Pick<PlanStep, "id" | "dependsOn">;

export interface CycleResult {
  /** One cycle, as an ordered list of step ids (first id repeated at the end), or null. */
  cycle: string[] | null;
}

/** Find one dependency cycle (deterministic: starts from the earliest step in plan order). */
export function findCycle(steps: readonly Dep[]): CycleResult {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const state = new Map<string, 1 | 2>(); // 1 = on stack, 2 = done
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dep)) continue;
      const s = state.get(dep);
      if (s === 1) return [...stack.slice(stack.indexOf(dep)), dep];
      if (s === undefined) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const s of steps) {
    if (!state.has(s.id)) {
      const found = visit(s.id);
      if (found) return { cycle: found };
    }
  }
  return { cycle: null };
}

/**
 * Deterministic topological order (Kahn). Among steps that are ready at the same time, the one
 * listed first in the plan comes first, so the same plan always runs in the same order.
 * Returns null if there is a cycle. Unknown dependency ids are ignored here (the validator reports them).
 */
export function topologicalOrder(steps: readonly Dep[]): string[] | null {
  const ids = new Set(steps.map((s) => s.id));
  const remaining = new Map(steps.map((s) => [s.id, new Set(s.dependsOn.filter((d) => ids.has(d) && d !== s.id))]));
  for (const s of steps) if (s.dependsOn.includes(s.id)) return null;
  const order: string[] = [];
  while (remaining.size > 0) {
    const next = steps.find((s) => remaining.has(s.id) && remaining.get(s.id)!.size === 0);
    if (!next) return null;
    order.push(next.id);
    remaining.delete(next.id);
    for (const deps of remaining.values()) deps.delete(next.id);
  }
  return order;
}

/** Every step that (directly or indirectly) depends on `id`, in plan order. */
export function transitiveDependents(steps: readonly Dep[], id: string): string[] {
  const hit = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of steps) {
      if (!hit.has(s.id) && s.dependsOn.some((d) => hit.has(d))) {
        hit.add(s.id);
        grew = true;
      }
    }
  }
  hit.delete(id);
  return steps.filter((s) => hit.has(s.id)).map((s) => s.id);
}

/** Steps `id` needs, directly or indirectly. */
export function transitiveDependencies(steps: readonly Dep[], id: string): string[] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const out = new Set<string>();
  const walk = (cur: string): void => {
    for (const d of byId.get(cur)?.dependsOn ?? []) {
      if (!out.has(d) && byId.has(d)) {
        out.add(d);
        walk(d);
      }
    }
  };
  walk(id);
  return steps.filter((s) => out.has(s.id)).map((s) => s.id);
}

/** Steps that are pending and whose dependencies have all completed, in plan order. */
export function readySteps(steps: readonly Dep[], status: (id: string) => StepStatus): string[] {
  return steps.filter((s) => status(s.id) === "pending" && s.dependsOn.every((d) => status(d) === "completed")).map((s) => s.id);
}

/**
 * Group steps into levels: everything in level N depends only on earlier levels. Steps in the same
 * level are INDEPENDENT of each other. The engine still runs them one at a time (they might touch the
 * same files); this is for display and for future, resource-aware scheduling.
 */
export function independentLevels(steps: readonly Dep[]): string[][] | null {
  const order = topologicalOrder(steps);
  if (!order) return null;
  const level = new Map<string, number>();
  const byId = new Map(steps.map((s) => [s.id, s]));
  for (const id of order) {
    const deps = (byId.get(id)?.dependsOn ?? []).filter((d) => level.has(d));
    level.set(id, deps.length === 0 ? 0 : Math.max(...deps.map((d) => level.get(d)!)) + 1);
  }
  const out: string[][] = [];
  for (const id of order) (out[level.get(id)!] ??= []).push(id);
  return out;
}
