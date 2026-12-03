import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { McpServerConfig, McpSettings } from "../config/schema";
import { redactSecrets } from "../utils/redact";
import { describeTarget, getServer } from "./config";
import { McpConnection } from "./client";
import { McpError, toMcpError } from "./errors";
import { adaptTools, loadValidator, normalizeResult, validateArgs } from "./tool-adapter";
import type { CallOutcome, McpToolInfo, RemotePrompt, RemoteResource, ServerState, ServerStatus } from "./types";

export interface McpManagerDeps {
  settings: () => McpSettings;
  env: Readonly<Record<string, string | undefined>>;
  windows: boolean;
  termux: boolean;
  /** The project folder, when there is one (servers bound to another project refuse to connect). */
  projectRoot: () => string | null;
  /** OAuth credentials for a server that signed in earlier; undefined when there are none. */
  oauth?: (name: string, server: McpServerConfig) => Promise<OAuthClientProvider | undefined>;
  now?: () => Date;
}

interface Slot {
  state: ServerState;
  conn: McpConnection | null;
  tools: McpToolInfo[];
  skipped: { name: string; reason: string }[];
  lastError: string | null;
  connectedAt: string | null;
  info: McpConnection["info"] | null;
  pid: number | null;
  protocolVersion: string | null;
  connecting: Promise<void> | null;
  /** Aborts a connection attempt in progress. */
  abort: AbortController | null;
}

const emptySlot = (): Slot => ({ state: "disconnected", conn: null, tools: [], skipped: [], lastError: null, connectedAt: null, info: null, pid: null, protocolVersion: null, connecting: null, abort: null });

/**
 * Owns every MCP connection of this process. Rules:
 * - one connection per server (a second connect while one is in progress joins it; it never starts a second process);
 * - zg only ever stops processes it started itself (it holds their handles; it never kills by name);
 * - a connection that closes by itself is reported as such and is NOT reconnected automatically (no restart loops);
 * - "connected" is reported only after initialization AND tool discovery succeeded.
 */
export class McpManager {
  readonly #d: McpManagerDeps;
  readonly #slots = new Map<string, Slot>();

  constructor(deps: McpManagerDeps) {
    this.#d = deps;
  }

  #slot(name: string): Slot {
    let s = this.#slots.get(name);
    if (!s) {
      s = emptySlot();
      this.#slots.set(name, s);
    }
    return s;
  }

  get settings(): McpSettings {
    return this.#d.settings();
  }

  #check(name: string): McpServerConfig {
    const cfg = this.settings;
    if (!cfg.enabled) throw new McpError("disabled", "MCP is turned off.", "Turn it on with: zg config set mcp.enabled true");
    const server = getServer(cfg, name);
    if (!server.enabled) throw new McpError("disabled", `Server "${name}" is disabled.`, `Enable it with: zg mcp enable ${name}`);
    const root = this.#d.projectRoot();
    if (server.projectPath && server.projectPath !== root) throw new McpError("wrong-project", `Server "${name}" belongs to another project (${server.projectPath}).`, "Run zg from that project, or add the server again for this one.");
    return server;
  }

  status(name: string): ServerStatus {
    const cfg = this.settings;
    const server = getServer(cfg, name);
    const s = this.#slots.get(name) ?? emptySlot();
    const state: ServerState = !server.enabled || !cfg.enabled ? "disabled" : s.conn?.closed ? "disconnected" : s.state;
    return {
      name,
      state,
      transport: server.transport,
      enabled: server.enabled,
      integration: server.integration ?? null,
      target: describeTarget(server),
      serverName: s.info?.name ?? null,
      serverVersion: s.info?.version ?? null,
      protocolVersion: s.protocolVersion,
      capabilities: s.info?.capabilities ?? { tools: false, resources: false, prompts: false },
      toolCount: s.tools.length,
      lastError: s.lastError,
      connectedAt: s.connectedAt,
      pid: s.pid,
      authMethod: server.authMethod,
    };
  }

  statuses(): ServerStatus[] {
    return Object.keys(this.settings.servers).sort().map((n) => this.status(n));
  }

  isConnected(name: string): boolean {
    const s = this.#slots.get(name);
    return s?.state === "connected" && s.conn !== null && !s.conn.closed;
  }

  async connect(name: string, signal?: AbortSignal): Promise<ServerStatus> {
    const server = this.#check(name);
    const s = this.#slot(name);
    if (this.isConnected(name)) return this.status(name);
    if (s.connecting) {
      await s.connecting; // join the attempt in progress: never a second process
      return this.status(name);
    }
    s.state = "connecting";
    s.lastError = null;
    s.abort = new AbortController();
    const onOuter = (): void => s.abort?.abort();
    signal?.addEventListener("abort", onOuter, { once: true });
    const run = (async (): Promise<void> => {
      let conn: McpConnection | null = null;
      try {
        const cfg = this.settings;
        const oauth = server.authMethod === "oauth" ? await this.#d.oauth?.(name, server) : undefined;
        if (server.authMethod === "oauth" && !oauth) throw new McpError("auth-required", `Server "${name}" has not been signed in.`, `Run: zg mcp connect ${name}`);
        const root = this.#d.projectRoot();
        conn = await McpConnection.open(server, { env: this.#d.env, windows: this.#d.windows, termux: this.#d.termux, ...(root ? { cwd: root } : {}), ...(oauth ? { oauth } : {}) }, { connectTimeoutMs: cfg.connectTimeoutSeconds * 1000, requestTimeoutMs: cfg.requestTimeoutSeconds * 1000, signal: s.abort?.signal as AbortSignal });
        const remote = await conn.listTools(cfg.maxToolsPerServer, s.abort?.signal);
        await loadValidator();
        const adapted = adaptTools(name, remote);
        s.conn = conn;
        s.tools = adapted.tools;
        s.skipped = adapted.skipped;
        s.info = conn.info;
        s.pid = conn.pid;
        s.protocolVersion = conn.protocolVersion;
        s.connectedAt = (this.#d.now?.() ?? new Date()).toISOString();
        s.state = "connected";
        const mine = conn;
        conn.onClosed(() => {
          if (s.conn !== mine) return;
          s.state = "disconnected";
          s.lastError = "The server connection closed unexpectedly.";
          s.tools = [];
          s.pid = null;
        });
      } catch (err) {
        await conn?.close();
        const e = toMcpError(err, "connect-failed");
        s.conn = null;
        s.tools = [];
        s.state = e.code === "auth-required" ? "auth-required" : "failed";
        s.lastError = e.hint ? `${e.message} ${e.hint}` : e.message;
        throw e;
      } finally {
        signal?.removeEventListener("abort", onOuter);
        s.connecting = null;
        s.abort = null;
      }
    })();
    s.connecting = run.catch(() => undefined);
    await run;
    return this.status(name);
  }

  async disconnect(name: string): Promise<void> {
    getServer(this.settings, name);
    const s = this.#slots.get(name);
    if (!s) return;
    s.abort?.abort();
    const c = s.conn;
    s.conn = null;
    s.tools = [];
    s.pid = null;
    s.state = "disconnected";
    s.lastError = null;
    await c?.close();
  }

  async reconnect(name: string, signal?: AbortSignal): Promise<ServerStatus> {
    await this.disconnect(name);
    return this.connect(name, signal);
  }

  async refresh(name: string, signal?: AbortSignal): Promise<ServerStatus> {
    this.#check(name);
    const s = this.#slots.get(name);
    if (!s?.conn || s.conn.closed) throw new McpError("not-connected", `Server "${name}" is not connected.`, `Connect it: zg mcp connect ${name}`);
    const remote = await s.conn.listTools(this.settings.maxToolsPerServer, signal);
    await loadValidator();
    const adapted = adaptTools(name, remote);
    s.tools = adapted.tools;
    s.skipped = adapted.skipped;
    return this.status(name);
  }

  skipped(name: string): { name: string; reason: string }[] {
    return this.#slots.get(name)?.skipped ?? [];
  }

  /** Tools the AI may be offered: connected servers only, with denied tools left out. */
  tools(opts: { includeDenied?: boolean } = {}): McpToolInfo[] {
    const out: McpToolInfo[] = [];
    const cfg = this.settings;
    if (!cfg.enabled) return out;
    for (const [name, s] of this.#slots) {
      const server = cfg.servers[name];
      if (!server || !server.enabled || !this.isConnected(name)) continue;
      for (const t of s.tools) if (opts.includeDenied || server.toolPolicy[t.name] !== "deny") out.push(t);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  findTool(id: string): McpToolInfo | null {
    return this.tools({ includeDenied: true }).find((t) => t.id === id) ?? null;
  }

  /** Validate, call, normalize. The caller has ALREADY obtained any approval; nothing here decides policy. */
  async callTool(id: string, args: unknown, signal?: AbortSignal): Promise<CallOutcome> {
    const tool = this.findTool(id);
    if (!tool) throw new McpError("unknown-tool", `No connected tool "${id.slice(0, 80)}".`, "See: zg mcp tools");
    this.#check(tool.server);
    await loadValidator();
    const valid = validateArgs(tool, args);
    const conn = this.#slots.get(tool.server)?.conn;
    if (!conn || conn.closed) throw new McpError("not-connected", `Server "${tool.server}" is not connected.`);
    const raw = await conn.callTool(tool.name, valid, signal);
    return normalizeResult(raw, this.settings.maxResultBytes);
  }

  async listResources(name: string, signal?: AbortSignal): Promise<RemoteResource[]> {
    const c = this.#conn(name);
    return c.listResources(500, signal);
  }
  async readResource(name: string, uri: string, signal?: AbortSignal) {
    return this.#conn(name).readResource(uri, signal);
  }
  async listPrompts(name: string, signal?: AbortSignal): Promise<RemotePrompt[]> {
    return this.#conn(name).listPrompts(200, signal);
  }
  async getPrompt(name: string, prompt: string, args: Record<string, string>, signal?: AbortSignal) {
    return this.#conn(name).getPrompt(prompt, args, signal);
  }

  #conn(name: string): McpConnection {
    this.#check(name);
    const c = this.#slots.get(name)?.conn;
    if (!c || c.closed) throw new McpError("not-connected", `Server "${name}" is not connected.`, `Connect it: zg mcp connect ${name}`);
    return c;
  }

  /** Last lines the server wrote to its error stream (scrubbed). For diagnostics only. */
  stderrTail(name: string): string {
    return redactSecrets(this.#slots.get(name)?.conn?.stderrTail ?? "").trim().slice(-500);
  }

  /** Stops every server zg started. Safe to call more than once. */
  async shutdown(): Promise<void> {
    await Promise.all([...this.#slots.keys()].map((n) => this.disconnect(n).catch(() => undefined)));
  }
}
