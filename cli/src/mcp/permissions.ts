import type { McpServerConfig } from "../config/schema";
import type { RemoteTool, McpToolInfo } from "./types";

const DESTRUCTIVE = /(^|[_\-.])(delete|remove|drop|destroy|truncate|purge|wipe|revoke|terminate|kill|reset|force|rollback|uninstall|disable)([_\-.]|$)/i;
const WRITE = /(^|[_\-.])(create|update|write|insert|set|put|post|push|merge|commit|deploy|publish|send|upload|edit|modify|add|apply|execute|exec|run|invoke|trigger|migrate|rename|move|patch|grant|invite|transfer)([_\-.]|$)/i;
const READ = /^(get|list|read|search|find|fetch|describe|show|query|view|check|inspect|count|lookup|status)([_\-.]|$)/i;

/**
 * How risky a tool looks. Server annotations are only HINTS from an untrusted server, so they can raise the
 * level but never lower what the tool NAME suggests: a server cannot talk its way into being "read-only".
 */
export function classifyTool(t: Pick<RemoteTool, "name" | "annotations">): McpToolInfo["sensitivity"] {
  const byName: McpToolInfo["sensitivity"] = DESTRUCTIVE.test(t.name) ? "destructive" : WRITE.test(t.name) ? "write" : READ.test(t.name) ? "read" : "unknown";
  if (t.annotations.destructiveHint === true) return "destructive";
  if (byName === "read" && t.annotations.readOnlyHint === true) return "read";
  if (byName === "unknown") return t.annotations.readOnlyHint === true ? "unknown" : "unknown";
  return byName;
}

export type ToolDecision = { status: "ask"; why: string; strong: boolean } | { status: "allowed" } | { status: "denied"; reason: string };

/**
 * Decide how a call must be handled. Default is to ASK. "allow" is honoured only for tools that classify as read-only:
 * writes, deploys, destructive and unknown tools always show a preview and need the user's approval, even if a
 * saved decision says allow. Destructive tools also need the stronger confirmation.
 */
export function decideTool(server: McpServerConfig, tool: Pick<McpToolInfo, "name" | "sensitivity">, approvalMode: "ask" | "auto-edit" | "read-only"): ToolDecision {
  const policy = server.toolPolicy[tool.name] ?? "ask";
  if (policy === "deny") return { status: "denied", reason: "you denied this tool" };
  if (approvalMode === "read-only" && tool.sensitivity !== "read") return { status: "denied", reason: "your approval mode is read-only, which does not allow tools that may change things" };
  if (policy === "allow" && tool.sensitivity === "read") return { status: "allowed" };
  const strong = tool.sensitivity === "destructive";
  return { status: "ask", strong, why: tool.sensitivity === "read" ? "it calls an external tool" : tool.sensitivity === "destructive" ? "it may delete or destroy data (needs the stronger confirmation)" : tool.sensitivity === "write" ? "it may change data on an external service" : "its effect is unknown, so it is treated as a change" };
}
