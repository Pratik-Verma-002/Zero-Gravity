import type { McpServerConfig } from "../config/schema";

export type { McpServerConfig };

export type ServerState = "disabled" | "disconnected" | "connecting" | "connected" | "failed" | "auth-required";

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  title?: string;
}

/** A tool as a server reported it (untrusted text). */
export interface RemoteTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
}

/** A tool in the registry: namespaced, with the decision about how it may be used. */
export interface McpToolInfo {
  /** `server.tool` (the namespace makes a collision with a built-in or another server impossible). */
  id: string;
  server: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: ToolAnnotations;
  sensitivity: "read" | "write" | "destructive" | "unknown";
}

export interface RemoteResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string | null;
  size: number | null;
}

export interface RemotePromptArg {
  name: string;
  description: string;
  required: boolean;
}

export interface RemotePrompt {
  name: string;
  description: string;
  arguments: RemotePromptArg[];
}

export interface ServerStatus {
  name: string;
  state: ServerState;
  transport: "stdio" | "http";
  enabled: boolean;
  integration: string | null;
  /** Safe one-line target: the command line or URL with credentials stripped. */
  target: string;
  serverName: string | null;
  serverVersion: string | null;
  protocolVersion: string | null;
  capabilities: { tools: boolean; resources: boolean; prompts: boolean };
  toolCount: number;
  lastError: string | null;
  connectedAt: string | null;
  pid: number | null;
  authMethod: McpServerConfig["authMethod"];
}

export interface CallOutcome {
  ok: boolean;
  /** Plain text, bounded and scrubbed. Untrusted: it came from a server. */
  text: string;
  truncated: boolean;
  /** Non-text parts that were not inlined (images, audio, binary), described not embedded. */
  notes: string[];
  isError: boolean;
}
