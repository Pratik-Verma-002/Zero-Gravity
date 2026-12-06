import type { McpManager } from "./manager";
import { describeMcpError, toMcpError } from "./errors";

export interface Discovery {
  server: string;
  connected: boolean;
  tools: { id: string; sensitivity: string }[];
  skipped: { name: string; reason: string }[];
  resources: number | null;
  prompts: number | null;
  instructions: boolean;
  error: string | null;
}

/** What a connected server offers (counts and names only; used by `inspect` and the doctors). Never throws. */
export async function discover(m: McpManager, server: string, signal?: AbortSignal): Promise<Discovery> {
  const st = m.status(server);
  const out: Discovery = { server, connected: st.state === "connected", tools: m.tools({ includeDenied: true }).filter((t) => t.server === server).map((t) => ({ id: t.id, sensitivity: t.sensitivity })), skipped: m.skipped(server), resources: null, prompts: null, instructions: false, error: st.lastError };
  if (!out.connected) return out;
  try {
    if (st.capabilities.resources) out.resources = (await m.listResources(server, signal)).length;
    if (st.capabilities.prompts) out.prompts = (await m.listPrompts(server, signal)).length;
  } catch (err) {
    out.error = describeMcpError(toMcpError(err));
  }
  return out;
}
