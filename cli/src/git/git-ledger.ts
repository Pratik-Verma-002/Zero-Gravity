/**
 * Remembers which files Zero Gravity itself changed during this session (through the Phase 6 editing
 * engine), and whether each file already had uncommitted changes of yours BEFORE zg touched it. Review
 * uses this to tell "your changes" from "zg's changes". It lives in memory only and is never trusted to
 * authorise anything: it only labels changes for the user.
 */
export class ChangeLedger {
  readonly #entries = new Map<string, { path: string; preexisting: boolean; appliedAt: number; count: number }>();
  readonly #dirtyBefore = new Set<string>();

  /** Called just before an approved edit is applied, with the paths that were already modified in Git. */
  noteBefore(dirtyPaths: Iterable<string>): void {
    this.#dirtyBefore.clear();
    for (const p of dirtyPaths) this.#dirtyBefore.add(p);
  }

  noteApplied(paths: readonly string[], now = Date.now()): void {
    for (const p of paths) {
      const prev = this.#entries.get(p);
      this.#entries.set(p, { path: p, preexisting: prev ? prev.preexisting : this.#dirtyBefore.has(p), appliedAt: now, count: (prev?.count ?? 0) + 1 });
    }
    this.#dirtyBefore.clear();
  }

  has(path: string): boolean {
    return this.#entries.has(path);
  }

  /** The file had your own uncommitted changes when zg first edited it. */
  hadOwnChanges(path: string): boolean {
    return this.#entries.get(path)?.preexisting === true;
  }

  get size(): number {
    return this.#entries.size;
  }

  paths(): string[] {
    return [...this.#entries.keys()];
  }

  clear(): void {
    this.#entries.clear();
    this.#dirtyBefore.clear();
  }
}
