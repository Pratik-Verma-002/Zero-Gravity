/**
 * EXTENSION POINT (Phase 2+). Nothing here is implemented in Phase 1.
 *
 * Providers will implement this interface so the rest of the CLI never
 * depends on a specific vendor. No network code or credentials live here yet.
 */
export interface ProviderDescriptor {
  /** Lowercase id, matches `defaultProvider` in the config schema. */
  id: string;
  displayName: string;
}

export {};
