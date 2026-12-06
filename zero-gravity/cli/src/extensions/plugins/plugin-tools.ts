import type { ToolSource } from "../../agent/execution/tool-source";
import { classifyTool } from "../../mcp/permissions";
import type { McpToolInfo } from "../../mcp/types";
import { describeExtensionError } from "../errors";
import type { PluginManager } from "./plugin-manager";

/**
 * Plugin tools as a tool source for the agent. They are offered under the name `plugin-<id>.<tool>` and are subject to exactly the
 * same rules as MCP tools: arguments are checked against the declared schema, a tool's risk comes from its name (a plugin's own
 * "kind" can only raise it), read-only mode blocks anything that is not read-like, and EVERY call needs the user's approval.
 */
export class PluginToolSource implements ToolSource {
  #tools: McpToolInfo[] = [];
  readonly #m: PluginManager;
  readonly #on: () => boolean;

  constructor(manager: PluginManager, pluginsEnabled: () => boolean) {
    this.#m = manager;
    this.#on = pluginsEnabled;
  }

  /** Re-read which plugins are enabled. Call after enabling, disabling or removing a plugin. */
  async refresh(): Promise<void> {
    const out: McpToolInfo[] = [];
    for (const { plugin, manifest } of await this.#m.enabledTools()) {
      for (const t of manifest.tools) {
        const annotations = t.kind === "read" ? { readOnlyHint: true } : t.kind === "destructive" ? { destructiveHint: true } : t.kind === "write" ? { readOnlyHint: false } : {};
        out.push({ id: `plugin-${plugin}.${t.name}`, server: `plugin-${plugin}`, name: t.name, description: t.description, inputSchema: t.inputSchema, annotations, sensitivity: classifyTool({ name: t.name, annotations }) });
      }
    }
    this.#tools = out.sort((a, b) => a.id.localeCompare(b.id));
  }

  active(): boolean {
    return this.#on();
  }
  tools(): McpToolInfo[] {
    return this.#tools;
  }
  find(id: string): McpToolInfo | null {
    return this.#tools.find((t) => t.id === id) ?? null;
  }
  decide(t: McpToolInfo, mode: "ask" | "auto-edit" | "read-only") {
    if (mode === "read-only" && t.sensitivity !== "read") return { status: "denied" as const, reason: "your approval mode is read-only, which does not allow tools that may change things" };
    const strong = t.sensitivity === "destructive";
    return { status: "ask" as const, strong, why: "it runs code from a plugin (plugin tools always need your approval)" };
  }
  destination(t: McpToolInfo): string {
    return `plugin "${t.server.slice("plugin-".length)}" (a separate process on this computer)`;
  }
  async call(t: McpToolInfo, args: Record<string, unknown>, signal: AbortSignal) {
    try {
      const text = await this.#m.callTool(t.server.slice("plugin-".length), t.name, args, signal);
      return { ok: true, text, truncated: false, notes: [], isError: false };
    } catch (err) {
      return { ok: false, text: describeExtensionError(err), truncated: false, notes: [], isError: true };
    }
  }
}
