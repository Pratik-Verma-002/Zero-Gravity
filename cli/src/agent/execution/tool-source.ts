import type { McpManager } from "../../mcp/manager";
import { decideTool, type ToolDecision } from "../../mcp/permissions";
import type { CallOutcome, McpToolInfo } from "../../mcp/types";

/**
 * Where agent "external tool" calls can come from. MCP servers and plugins are both sources, and both go through the SAME
 * gateway: schema validation, risk decision, exact preview, one approval per call. Nothing here decides policy by itself.
 */
export interface ToolSource {
  /** Tools the AI may be offered right now. */
  tools(): McpToolInfo[];
  find(id: string): McpToolInfo | null;
  /** Null when the tool is no longer known. */
  decide(tool: McpToolInfo, approvalMode: "ask" | "auto-edit" | "read-only"): ToolDecision | null;
  /** Where the data goes, for the preview ("local program ...", a host name, "plugin ..."). */
  destination(tool: McpToolInfo): string;
  /** Called only after any approval has been obtained. */
  call(tool: McpToolInfo, args: Record<string, unknown>, signal: AbortSignal): Promise<CallOutcome>;
  /** True when the source is switched on at all (MCP off, plugins off). */
  active(): boolean;
}

export function mcpManagerSource(m: McpManager): ToolSource {
  return {
    active: () => m.settings.enabled,
    tools: () => m.tools(),
    find: (id) => m.findTool(id),
    decide: (t, mode) => {
      const server = m.settings.servers[t.server];
      return server ? decideTool(server, t, mode) : null;
    },
    destination: (t) => {
      const s = m.settings.servers[t.server];
      if (!s) return t.server;
      if (s.transport === "http") {
        try {
          return new URL(s.url ?? "").host;
        } catch {
          return t.server;
        }
      }
      return `local program "${s.command ?? "?"}"`;
    },
    call: (t, args, signal) => m.callTool(t.id, args, signal),
  };
}
