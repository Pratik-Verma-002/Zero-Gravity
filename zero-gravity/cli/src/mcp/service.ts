import type { McpServerConfig, McpSettings } from "../config/schema";
import type { Check } from "../core/diagnostics";
import { oauthProviderFor, loginOAuth, TokenStore } from "./auth";
import { CatalogManager, type ConnectPlan } from "./catalog/catalog-manager";
import { validateCatalog } from "./catalog/validation";
import { BUILT_IN_ENTRIES } from "./catalog/integrations";
import { addServer, describeTarget, getServer, removeServer, setToolPolicy, updateServer } from "./config";
import { McpError, describeMcpError, toMcpError } from "./errors";
import { McpManager } from "./manager";
import { PromptManager } from "./prompt-manager";
import { McpToolRegistry } from "./registry";
import { ResourceManager } from "./resource-manager";
import { resolveCommand } from "./transport";
import type { ServerStatus } from "./types";

export interface McpServiceDeps {
  settings: () => McpSettings;
  /** Persist new MCP settings (config file in the CLI; config file + live settings in the chat). */
  update: (next: McpSettings) => Promise<void>;
  configDir: string;
  env: Readonly<Record<string, string | undefined>>;
  windows: boolean;
  termux: boolean;
  projectRoot: () => string | null;
  catalog?: CatalogManager;
  now?: () => Date;
}

export interface SignInIo {
  onUrl: (url: string) => void;
  manualInput?: (signal: AbortSignal) => Promise<string | null>;
  signal?: AbortSignal;
}

/**
 * The one place that changes MCP configuration and lifecycle. `zg mcp`, `zg integrations`, `/mcp` and `/integrations`
 * all go through it, so an integration is just a server with catalog metadata and shares config, auth, permissions and
 * connection handling with every other server.
 */
export class McpService {
  readonly manager: McpManager;
  readonly catalog: CatalogManager;
  readonly tokens: TokenStore;
  readonly resources: ResourceManager;
  readonly prompts: PromptManager;
  readonly registry: McpToolRegistry;
  readonly #d: McpServiceDeps;

  constructor(deps: McpServiceDeps) {
    this.#d = deps;
    this.catalog = deps.catalog ?? new CatalogManager();
    this.tokens = new TokenStore(deps.configDir);
    this.manager = new McpManager({
      settings: deps.settings,
      env: deps.env,
      windows: deps.windows,
      termux: deps.termux,
      projectRoot: deps.projectRoot,
      ...(deps.now ? { now: deps.now } : {}),
      oauth: async (name, server) => ((await this.tokens.hasTokens(name)) && server.url ? oauthProviderFor(this.tokens, name, server.url) : undefined),
    });
    this.resources = new ResourceManager(this.manager);
    this.prompts = new PromptManager(this.manager);
    this.registry = new McpToolRegistry(this.manager);
  }

  get settings(): McpSettings {
    return this.#d.settings();
  }

  async setEnabled(on: boolean): Promise<void> {
    await this.#d.update({ ...this.settings, enabled: on });
    if (!on) await this.manager.shutdown();
  }

  async add(name: string, server: unknown, opts: { replace?: boolean } = {}): Promise<void> {
    await this.#d.update(addServer(this.settings, name, server, opts));
  }

  async remove(name: string): Promise<{ hadCredentials: boolean }> {
    getServer(this.settings, name);
    await this.manager.disconnect(name);
    const hadCredentials = await this.tokens.remove(name);
    await this.#d.update(removeServer(this.settings, name));
    return { hadCredentials };
  }

  async setServerEnabled(name: string, on: boolean): Promise<void> {
    if (!on) await this.manager.disconnect(name);
    await this.#d.update(updateServer(this.settings, name, { enabled: on }));
  }

  async setPolicy(server: string, tool: string, policy: "ask" | "allow" | "deny" | null): Promise<void> {
    await this.#d.update(setToolPolicy(this.settings, server, tool, policy));
  }

  /** OAuth sign-in for a server. Tokens go to the owner-only store; nothing is printed except the URL to open. */
  async signIn(name: string, io: SignInIo): Promise<void> {
    const s = getServer(this.settings, name);
    if (s.authMethod !== "oauth" || !s.url) throw new McpError("invalid-config", `Server "${name}" does not use OAuth.`);
    await loginOAuth(this.tokens, name, { serverUrl: s.url, onUrl: io.onUrl, ...(io.manualInput ? { manualInput: io.manualInput } : {}), ...(io.signal ? { signal: io.signal } : {}) });
  }

  async signOut(name: string): Promise<boolean> {
    getServer(this.settings, name);
    await this.manager.disconnect(name);
    return this.tokens.remove(name);
  }

  /**
   * Adds the server a catalog plan describes and connects it. The caller has ALREADY shown `plan.summary` and obtained the user's
   * approval. "Connected" is reported only if sign-in (when needed), initialization and tool discovery all succeeded; otherwise
   * the server stays configured but disconnected, and the error says why.
   */
  async connectPlan(plan: ConnectPlan, io: SignInIo & { replace?: boolean }): Promise<ServerStatus> {
    await this.add(plan.name, plan.server, io.replace ? { replace: true } : {});
    try {
      if (plan.server.authMethod === "oauth") await this.signIn(plan.name, io);
      return await this.manager.connect(plan.name, io.signal);
    } catch (err) {
      throw toMcpError(err);
    }
  }

  /** Read-only diagnostics. Never connects, never prints a credential. */
  async doctor(opts: { server?: string } = {}): Promise<Check[]> {
    const s = this.settings;
    const out: Check[] = [];
    out.push({ id: "mcp-enabled", label: "MCP", status: s.enabled ? "pass" : "info", detail: s.enabled ? `on, ${Object.keys(s.servers).length} server(s) configured` : "off", ...(s.enabled ? {} : { hint: "turn on with: zg config set mcp.enabled true" }) });
    const names = opts.server ? [opts.server] : Object.keys(s.servers).sort();
    for (const name of names) {
      let server: McpServerConfig;
      try {
        server = getServer(s, name);
      } catch (e) {
        out.push({ id: `mcp-${name}`, label: `mcp ${name}`.slice(0, 18), status: "fail", detail: describeMcpError(e) });
        continue;
      }
      const label = `mcp ${name}`.slice(0, 18);
      const problems: string[] = [];
      const notes: string[] = [`${server.transport}`, describeTarget(server)];
      if (server.transport === "stdio") {
        try {
          await resolveCommand(server.command ?? "", { env: this.#d.env, windows: this.#d.windows, termux: this.#d.termux });
          notes.push("program found");
        } catch (e) {
          problems.push(describeMcpError(e));
        }
      }
      for (const [child, host] of Object.entries(server.env)) if (!this.#d.env[host]) problems.push(`environment variable ${host} (for ${child}) is not set`);
      if (server.authMethod === "env" && server.credentialEnv && !this.#d.env[server.credentialEnv]) problems.push(`environment variable ${server.credentialEnv} is not set`);
      if (server.authMethod === "oauth") notes.push((await this.tokens.hasTokens(name)) ? "signed in (credentials stored locally)" : "not signed in");
      if (server.projectPath && server.projectPath !== this.#d.projectRoot()) notes.push("belongs to another project");
      const st = this.manager.status(name);
      notes.push(`state: ${st.state}`);
      if (st.lastError) problems.push(`last error: ${st.lastError}`);
      if (!server.enabled) notes.push("disabled");
      out.push({ id: `mcp-${name}`, label, status: problems.length > 0 ? (st.state === "failed" ? "fail" : "warn") : "pass", detail: [...notes, ...problems].join("; ").slice(0, 400) });
    }
    return out;
  }

  /** Checks of the built-in catalog itself (shape and safety rules, not network). */
  catalogDoctor(): Check[] {
    const problems = validateCatalog(this.catalog.all());
    const all = this.catalog.all();
    const count = (a: string): number => all.filter((e) => e.availability === a).length;
    return [
      { id: "catalog", label: "Integration catalog", status: problems.length ? "fail" : "pass", detail: problems.length ? problems.slice(0, 3).join("; ") : `${all.length} entries (${count("verified")} verified, ${count("restricted")} restricted, ${count("unverified-details")} details unverified, ${count("community-dependent")} community-dependent)` },
      { id: "catalog-date", label: "Catalog checked", status: "info", detail: `vendor docs were read on ${all.map((e) => e.verification.checked).sort().pop() ?? "?"}; services change, so re-check an entry with: zg integrations inspect <id>` },
    ];
  }
}

export { BUILT_IN_ENTRIES };
