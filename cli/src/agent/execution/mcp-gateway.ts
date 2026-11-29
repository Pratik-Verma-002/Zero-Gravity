import { redactSecrets } from "../../utils/redact";
import { describeMcpError, McpError } from "../../mcp/errors";
import type { McpManager } from "../../mcp/manager";
import { decideTool } from "../../mcp/permissions";
import { argWarnings, validateArgs } from "../../mcp/tool-adapter";
import type { McpToolInfo } from "../../mcp/types";
import type { Capability, CapabilitySet } from "../agent-types";
import type { McpProposer } from "./mcp-proposer";
import type { ToolGateway, ToolOutcome, ToolRequest } from "./tool-gateway";

export interface McpGatewayDeps {
  mcp: McpManager;
  proposer: McpProposer;
  approvalMode: () => "ask" | "auto-edit" | "read-only";
  repairs?: number;
}

interface Pending {
  tool: string;
  args: Record<string, unknown>;
}

/** Hostname only (never a path or query) for the "data goes to" line. */
function destination(m: McpManager, t: McpToolInfo): string {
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
}

export function callPreview(m: McpManager, t: McpToolInfo, args: Record<string, unknown>, why: string): string {
  const json = redactSecrets(JSON.stringify(args, null, 2));
  const lines = [
    `Server: ${t.server}   Tool: ${t.name}`,
    `Kind: ${t.sensitivity}  (decided by zg from the tool name and server hints; hints from a server are not trusted)`,
    `Goes to: ${destination(m, t)}`,
    `Needs approval because ${why}.`,
    t.description ? `Description (from the server, untrusted): ${t.description.slice(0, 200).replace(/\s+/g, " ")}` : "",
    "Arguments:",
    json.length > 1_500 ? `${json.slice(0, 1_500)}\n… (${json.length - 1_500} more characters)` : json,
    ...argWarnings(args).map((w) => `WARNING: ${w}`),
  ];
  return lines.filter((l) => l !== "").join("\n");
}

/**
 * Executes `mcp-call` steps. The model proposes ONE tool and its arguments; zg validates them against the tool's schema,
 * decides how risky the tool is, shows the exact call and calls it only after the user approves THAT step. A read-only tool the
 * user marked "allow" runs without a preview; nothing else can skip it. It never combines with files, commands or Git.
 */
export class McpToolGateway implements ToolGateway {
  readonly #d: McpGatewayDeps;
  readonly #pending = new Map<string, Pending>();

  constructor(deps: McpGatewayDeps) {
    this.#d = deps;
  }

  available(): CapabilitySet {
    const out = new Set<Capability>();
    if (this.#d.mcp.settings.enabled && this.#d.mcp.tools().length > 0) out.add("mcp-call");
    return out;
  }

  reviewsMcp(): boolean {
    return true;
  }

  discard(taskId: string, stepId: string): void {
    this.#pending.delete(`${taskId}:${stepId}`);
  }

  async execute(req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    if (req.capabilities.length !== 1 || req.capabilities[0] !== "mcp-call") return { ok: false, summary: "", error: "An external tool step cannot be combined with files, commands or Git. Ask for separate steps (/task revise)." };
    const key = `${req.taskId}:${req.stepId}`;
    try {
      const pending = this.#pending.get(key);
      if (pending) return req.approved ? await this.#apply(key, pending, signal) : this.#review(pending);
      if (req.approved) return { ok: false, summary: "", error: "The prepared tool call is no longer available, so nothing was called. Use /task retry confirm to prepare it again." };
      return await this.#prepare(key, req, signal);
    } catch (err) {
      return { ok: false, summary: "", error: err instanceof McpError ? describeMcpError(err) : "The external tool step failed unexpectedly. Nothing was changed by zg." };
    }
  }

  #lookup(p: Pending): McpToolInfo {
    const t = this.#d.mcp.findTool(p.tool);
    if (!t) throw new McpError("unknown-tool", `The tool ${p.tool} is not connected any more.`, "Reconnect it with /mcp connect.");
    return t;
  }

  #review(p: Pending): ToolOutcome {
    const t = this.#lookup(p);
    const server = this.#d.mcp.settings.servers[t.server];
    const decision = server ? decideTool(server, t, this.#d.approvalMode()) : null;
    const strong = decision?.status === "ask" && decision.strong;
    return { ok: true, summary: "", review: { preview: callPreview(this.#d.mcp, t, p.args, decision?.status === "ask" ? decision.why : "it calls an external tool"), needsConfirm: strong, kind: "mcp" } };
  }

  async #prepare(key: string, req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    const m = this.#d.mcp;
    const tools = m.tools();
    if (tools.length === 0) return { ok: false, summary: "", error: "No MCP tools are connected. Connect one with /mcp connect <server> (or zg mcp connect)." };
    const attempts = 1 + Math.max(0, this.#d.repairs ?? 1);
    let feedback: string | undefined;
    let last = "No tool call could be prepared.";
    for (let i = 0; i < attempts; i++) {
      const res = await this.#d.proposer({ request: req.request, step: { id: req.stepId, title: req.title, description: req.description }, priorResults: req.priorResults, tools: tools.map((t) => ({ id: t.id, sensitivity: t.sensitivity, description: t.description, inputSchema: t.inputSchema })), ...(feedback ? { feedback } : {}) }, signal);
      if (res.status === "cancelled") return { ok: false, summary: "", error: "Cancelled." };
      if (res.status === "failed") return { ok: false, summary: "", error: res.message };
      if (res.action.clarify) return { ok: false, summary: "", error: `The AI needs more information before it can propose a tool call: ${res.action.clarify.slice(0, 300)}` };
      const tool = m.tools().find((t) => t.id === res.action.tool);
      if (!tool) {
        last = `"${(res.action.tool ?? "").slice(0, 80)}" is not one of the available tools.`;
        feedback = last;
        continue;
      }
      let args: Record<string, unknown>;
      try {
        args = validateArgs(tool, res.action.arguments);
      } catch (err) {
        if (!(err instanceof McpError) || (err.code !== "invalid-input")) throw err;
        last = err.message;
        if (/credential/.test(err.message)) return { ok: false, summary: "", error: err.message }; // not something the model should be coached around
        feedback = last;
        continue;
      }
      const server = m.settings.servers[tool.server];
      if (!server) return { ok: false, summary: "", error: "That server is no longer configured." };
      const decision = decideTool(server, tool, this.#d.approvalMode());
      if (decision.status === "denied") return { ok: false, summary: "", error: `${tool.id} is not allowed: ${decision.reason}.` };
      const p: Pending = { tool: tool.id, args };
      if (decision.status === "allowed") return this.#run(tool, args, signal); // read-only tool the user pre-approved
      this.#pending.set(key, p);
      return this.#review(p);
    }
    return { ok: false, summary: "", error: last };
  }

  async #apply(key: string, p: Pending, signal: AbortSignal): Promise<ToolOutcome> {
    this.#pending.delete(key); // one approval, one call
    const t = this.#lookup(p);
    return this.#run(t, p.args, signal);
  }

  async #run(t: McpToolInfo, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    const out = await this.#d.mcp.callTool(t.id, args, signal);
    const body = [`External tool ${t.id} (untrusted output):`, out.text, ...out.notes, out.truncated ? "[output was cut to the size limit]" : ""].filter((l) => l !== "").join("\n");
    if (out.isError) return { ok: false, summary: "", error: `The tool reported an error: ${redactSecrets(out.text).slice(0, 300)}` };
    return { ok: true, summary: body };
  }
}
