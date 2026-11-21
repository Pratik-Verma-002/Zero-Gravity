export interface Release {
  version: string;
  /** ISO date, e.g. "2026-12-01". */
  date: string;
  changelog: string[];
  /** Full GitHub release URL. */
  githubUrl: string;
}

/**
 * Add an entry here only when a real GitHub release exists. Newest first.
 * Nothing has been released yet, so this is intentionally empty.
 */
export const releases: Release[] = [];
