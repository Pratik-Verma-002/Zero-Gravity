import type { McpManager } from "./manager";
import type { McpToolInfo } from "./types";

/** Names that already exist as zg's own capabilities. An MCP tool id always has a "server." prefix, so none can collide. */
export const BUILT_IN_CAPABILITY_NAMES = ["read-files", "modify-files", "run-command", "git-read", "git-change", "mcp-call"] as const;

/** MCP tools as seen by the agent layer: namespaced ids, denied tools hidden. */
export class McpToolRegistry {
  readonly #m: McpManager;
  constructor(m: McpManager) {
    this.#m = m;
  }
  list(): McpToolInfo[] {
    return this.#m.tools();
  }
  get(id: string): McpToolInfo | null {
    const t = this.#m.findTool(id);
    return t && this.#m.settings.servers[t.server]?.toolPolicy[t.name] !== "deny" ? t : null;
  }
  /** One-line facts for a model prompt (untrusted text is truncated). */
  digest(max = 60): string[] {
    return this.list().slice(0, max).map((t) => `${t.id} [${t.sensitivity}] ${t.description.slice(0, 160)}`);
  }
}
