import type { TaskView } from "../../agent/agent-state";

/** What a plan intends to change, for detecting two agents working on the same thing. `*` means "anywhere in the project". */
export function writeClaims(view: TaskView): string[] {
  const out = new Set<string>();
  for (const s of view.steps) {
    if (s.status === "completed" || s.status === "skipped" || s.status === "cancelled") continue;
    if (s.capabilities.includes("modify-files")) {
      if (s.targets.length === 0) out.add("*");
      for (const t of s.targets) out.add(t.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase());
    }
    if (s.capabilities.includes("git-change")) out.add("git:*");
  }
  return [...out].sort();
}

export function claimsConflict(a: readonly string[], b: readonly string[]): string | null {
  for (const x of a) {
    for (const y of b) {
      if (x === y) return x === "*" ? "the whole project" : x === "git:*" ? "the Git repository state" : x;
      if (x === "*" && y !== "git:*") return y;
      if (y === "*" && x !== "git:*") return x;
      if (x.endsWith("/") && y.startsWith(x)) return y;
      if (y.endsWith("/") && x.startsWith(y)) return x;
    }
  }
  return null;
}

/** Remembers which run intends to change what. A run can start changing things only if nobody else already claimed the same. */
export class ConflictGuard {
  readonly #claims = new Map<string, string[]>();

  /** Returns a description of the conflict (and claims nothing), or null after claiming. */
  claim(runId: string, claims: readonly string[]): { other: string; what: string } | null {
    for (const [other, theirs] of this.#claims) {
      if (other === runId) continue;
      const what = claimsConflict(claims, theirs);
      if (what) return { other, what };
    }
    if (claims.length > 0) this.#claims.set(runId, [...claims]);
    return null;
  }

  release(runId: string): void {
    this.#claims.delete(runId);
  }

  holders(): Map<string, string[]> {
    return new Map(this.#claims);
  }
}
