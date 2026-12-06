export const CATEGORIES = ["source-control", "cloud", "database", "browser", "monitoring", "project-management", "productivity"] as const;
export type Category = (typeof CATEGORIES)[number];

/** Who publishes the server. "community" entries are never presented as official. */
export type Publisher = "official" | "community" | "none";

/**
 * How far zg can take this entry today.
 * - verified: a documented server whose endpoint/command was read in the vendor's docs and that zg's generic client can use.
 * - restricted: documented, but the service limits which clients may connect, so zg may be refused (the reason is in `warnings`).
 * - unverified-details: the vendor offers a server, but the endpoint/command was NOT confirmed, so zg ships no config for it.
 * - community-dependent: no maintained official server was found; only community servers exist, and zg does not endorse one.
 * - unavailable: no server could be verified.
 */
export type Availability = "verified" | "restricted" | "unverified-details" | "community-dependent" | "unavailable";

export type AuthKind = "oauth" | "pat" | "api-token" | "cli-login" | "iam" | "connection-string" | "none";

export interface ServerTemplate {
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  /** child variable -> default NAME of the host variable (the user may rename it). */
  env?: Record<string, string>;
  authMethod: "none" | "env" | "oauth";
  credentialEnv?: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  category: Category;
  description: string;
  publisher: Publisher;
  availability: Availability;
  docs: string[];
  repo?: string;
  /** What connecting gives the AI access to (shown BEFORE approval). */
  access: string[];
  auth: { kinds: AuthKind[]; note: string };
  /** Permissions / scopes the documentation says are needed. */
  permissions: string[];
  /** Capabilities read in the vendor's documentation (not discovered by zg). */
  capabilities: string[];
  requires: string[];
  /** Config zg would create. null when availability says zg ships none. */
  template: ServerTemplate | null;
  /** What the user must provide, e.g. a project reference. Never a secret. */
  prompts?: { name: string; description: string; placeholder: string }[];
  warnings: string[];
  platforms: { linux: string; macos: string; windows: string; termux: string };
  verification: { checked: string; sources: string[]; verified: string[]; unverified: string[] };
}

export const PLATFORM_NOTE = "not tested by zg";
