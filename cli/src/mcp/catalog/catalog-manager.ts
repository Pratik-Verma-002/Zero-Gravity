import type { McpServerConfig, McpSettings } from "../../config/schema";
import { McpError } from "../errors";
import { validateServer, validateServerName } from "../config";
import { BUILT_IN_ENTRIES } from "./integrations";
import { searchEntries } from "./search";
import type { CatalogEntry, Category } from "./types";
import { CATEGORIES } from "./types";
import { validateEntry } from "./validation";

export interface ConnectPlan {
  entry: CatalogEntry;
  name: string;
  server: McpServerConfig;
  /** Lines shown BEFORE the user approves (description, access, auth, permissions, warnings). */
  summary: string[];
}

/**
 * The built-in catalog plus entries added by code (extensible: a custom entry goes through the same validation, so a
 * broken or credential-carrying entry is rejected). Entries are read-only data: nothing here connects to anything.
 */
export class CatalogManager {
  readonly #entries = new Map<string, CatalogEntry>();

  constructor(extra: readonly CatalogEntry[] = []) {
    for (const e of BUILT_IN_ENTRIES) this.#entries.set(e.id, e);
    for (const e of extra) this.register(e);
  }

  register(e: CatalogEntry): void {
    if (this.#entries.has(e.id)) throw new McpError("exists", `A catalog entry "${e.id}" already exists.`);
    const problems = validateEntry(e);
    if (problems.length > 0) throw new McpError("invalid-config", `Catalog entry "${e.id}" is invalid: ${problems.slice(0, 3).join("; ")}`);
    this.#entries.set(e.id, e);
  }

  all(): CatalogEntry[] {
    return [...this.#entries.values()].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }

  get(id: string): CatalogEntry {
    const e = this.#entries.get(id.toLowerCase());
    if (!e) throw new McpError("unknown-server", `No catalog entry "${id.slice(0, 40)}".`, "See: zg integrations list");
    return e;
  }

  search(q: string, category?: Category): CatalogEntry[] {
    return searchEntries(this.all(), q, category ? { category } : {});
  }

  byCategory(c: Category): CatalogEntry[] {
    return this.all().filter((e) => e.category === c);
  }

  categories(): { category: Category; count: number }[] {
    return CATEGORIES.map((category) => ({ category, count: this.byCategory(category).length })).filter((c) => c.count > 0);
  }

  /** Servers in the settings that were created from this entry. */
  connectedAs(settings: McpSettings, id: string): string[] {
    return Object.entries(settings.servers).filter(([, s]) => s.integration === id).map(([n]) => n);
  }

  /**
   * Builds the configuration for an entry. Never silently replaces anything: the caller must pick a free name.
   * `projectRef` (when the entry asks for one) is placed in the URL; it is an identifier, never a secret.
   */
  plan(id: string, opts: { name?: string; projectRef?: string; projectPath?: string; settings: McpSettings }): ConnectPlan {
    const entry = this.get(id);
    if (entry.template === null) throw new McpError("unsupported", `${entry.name} cannot be configured automatically: ${entry.availability}.`, entry.warnings[0] ?? "See: zg integrations inspect " + entry.id);
    const t = entry.template;
    let url = t.url;
    if (opts.projectRef !== undefined) {
      if (!entry.prompts?.some((p) => p.name === "project_ref")) throw new McpError("invalid-config", `${entry.name} does not take a project reference.`);
      if (!/^[A-Za-z0-9_-]{4,64}$/.test(opts.projectRef)) throw new McpError("invalid-config", "The project reference may only contain letters, digits, '-' and '_'.");
      const u = new URL(url ?? "");
      u.searchParams.set("project_ref", opts.projectRef);
      url = u.toString();
    }
    const base = opts.name ?? (opts.projectRef ? `${entry.id}-${opts.projectRef.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)}` : entry.id);
    const name = validateServerName(base);
    if (opts.settings.servers[name]) throw new McpError("exists", `A server named "${name}" already exists. It was not changed.`, "Choose another name with --name, or remove the old one first.");
    const server = validateServer({ transport: t.transport, ...(t.command ? { command: t.command } : {}), args: t.args ?? [], ...(url ? { url } : {}), env: t.env ?? {}, authMethod: t.authMethod, ...(t.credentialEnv ? { credentialEnv: t.credentialEnv } : {}), integration: entry.id, ...(opts.projectPath ? { projectPath: opts.projectPath } : {}), enabled: true });
    return { entry, name, server, summary: this.describe(entry, server) };
  }

  describe(e: CatalogEntry, server?: McpServerConfig): string[] {
    const lines = [`${e.name} (${e.publisher === "official" ? "official" : e.publisher}, ${e.availability})`, e.description, "", "Access requested:", ...e.access.map((a) => `  - ${a}`)];
    lines.push("", `Authentication: ${e.auth.kinds.join(" / ") || "unknown"}`, `  ${e.auth.note}`);
    if (e.permissions.length) lines.push("Permissions needed:", ...e.permissions.map((p) => `  - ${p}`));
    if (server) lines.push("", `Will add: ${server.transport === "http" ? server.url : [server.command, ...server.args].join(" ")}`, ...(Object.keys(server.env).length ? [`  environment variables passed (names only): ${Object.values(server.env).join(", ")}`] : []));
    if (e.warnings.length) lines.push("", "Please note:", ...e.warnings.map((w) => `  ! ${w}`));
    lines.push("", "Connecting does NOT authorize everything: every tool call still asks you first.");
    return lines;
  }
}
