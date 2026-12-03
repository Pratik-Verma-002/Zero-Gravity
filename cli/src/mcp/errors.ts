import { redactSecrets } from "../utils/redact";

export type McpErrorCode =
  | "disabled"
  | "internal"
  | "unknown-server"
  | "exists"
  | "invalid-config"
  | "wrong-project"
  | "not-connected"
  | "already-connecting"
  | "missing-executable"
  | "missing-credential"
  | "auth-required"
  | "auth-failed"
  | "connect-failed"
  | "timeout"
  | "cancelled"
  | "closed"
  | "protocol"
  | "invalid-input"
  | "invalid-result"
  | "denied"
  | "too-large"
  | "unsupported"
  | "unknown-tool"
  | "unsafe-uri";

/** A user-safe MCP failure. Messages never contain credentials (they are scrubbed on creation). */
export class McpError extends Error {
  readonly code: McpErrorCode;
  readonly hint: string | undefined;

  constructor(code: McpErrorCode, message: string, hint?: string) {
    super(redactSecrets(message));
    this.name = "McpError";
    this.code = code;
    this.hint = hint === undefined ? undefined : redactSecrets(hint);
  }
}

/** Turn anything thrown by the SDK, a transport or a server into a short, safe, McpError. */
export function toMcpError(err: unknown, fallback: McpErrorCode = "protocol"): McpError {
  if (err instanceof McpError) return err;
  const e = err as { name?: string; code?: unknown; message?: unknown } | null;
  const raw = typeof e?.message === "string" ? e.message : "unknown error";
  const msg = redactSecrets(raw).replace(/\s+/g, " ").slice(0, 300);
  if (e?.name === "AbortError" || /abort/i.test(msg)) return new McpError("cancelled", "The request was cancelled.");
  if (e?.name === "UnauthorizedError" || /\b401\b|unauthori[sz]ed/i.test(msg)) return new McpError("auth-required", "The server asked for authentication.", "Reconnect it with: zg mcp connect <server> (OAuth), or check the credential variable.");
  if (/\b403\b|forbidden/i.test(msg)) return new McpError("auth-failed", "The server refused access (forbidden).", "Check the account, scopes and permissions you granted.");
  if (e?.code === "ENOENT" || /ENOENT/.test(msg)) return new McpError("missing-executable", "The server program was not found.", "Install it, or check the command with: zg mcp inspect <server>");
  if (e?.code === -32001 || /timed? ?out/i.test(msg)) return new McpError("timeout", "The server did not answer in time.");
  if (/connection closed|closed/i.test(msg) && fallback !== "closed") return new McpError("closed", "The server connection closed.");
  return new McpError(fallback, msg);
}

export function describeMcpError(err: unknown): string {
  const e = err instanceof McpError ? err : toMcpError(err);
  return e.hint ? `${e.message} ${e.hint}` : e.message;
}
