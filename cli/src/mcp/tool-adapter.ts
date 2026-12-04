import type { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { looksLikeSecretValue, redactSecrets } from "../utils/redact";
import { cleanText } from "./client";
import { McpError } from "./errors";
import { classifyTool } from "./permissions";
import type { CallOutcome, McpToolInfo, RemoteTool } from "./types";

const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
let loaded: AjvJsonSchemaValidator | null = null;

/** The schema validator is loaded on first use (it costs about 50 ms of start-up that most commands never need). Call before adaptTools / validateArgs. */
export async function loadValidator(): Promise<void> {
  if (loaded) return;
  const { AjvJsonSchemaValidator: V } = await import("@modelcontextprotocol/sdk/validation/ajv");
  loaded = new V();
}

const validator = {
  getValidator(schema: never) {
    if (!loaded) throw new McpError("internal", "The schema validator was used before it was loaded.");
    return loaded.getValidator(schema);
  },
};
const MAX_ARGS_BYTES = 100_000;

export interface AdaptResult {
  tools: McpToolInfo[];
  skipped: { name: string; reason: string }[];
}

/**
 * Turns a server's tool list into registry entries. Ids are `server.tool`, so a server can never shadow a built-in
 * capability or another server's tool. Malformed names, duplicate names and schemas that cannot be compiled are skipped
 * (and reported), never trusted.
 */
export function adaptTools(server: string, remote: readonly RemoteTool[]): AdaptResult {
  const tools: McpToolInfo[] = [];
  const skipped: AdaptResult["skipped"] = [];
  const seen = new Set<string>();
  for (const t of remote) {
    if (!TOOL_NAME.test(t.name)) {
      skipped.push({ name: t.name.slice(0, 40), reason: "invalid tool name" });
      continue;
    }
    if (seen.has(t.name)) {
      skipped.push({ name: t.name, reason: "duplicate tool name (the first one is kept)" });
      continue;
    }
    seen.add(t.name);
    try {
      validator.getValidator(t.inputSchema as never);
    } catch {
      skipped.push({ name: t.name, reason: "its input schema could not be understood" });
      continue;
    }
    tools.push({ id: `${server}.${t.name}`, server, name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations, sensitivity: classifyTool(t) });
  }
  return { tools, skipped };
}

function hasProto(v: unknown, depth = 0): boolean {
  if (depth > 20 || v === null || typeof v !== "object") return false;
  for (const k of Object.keys(v as object)) if (k === "__proto__" || k === "constructor" || k === "prototype" || hasProto((v as Record<string, unknown>)[k], depth + 1)) return true;
  return false;
}

function strings(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 20) return out;
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out, depth + 1);
  else if (v && typeof v === "object") for (const x of Object.values(v as object)) strings(x, out, depth + 1);
  return out;
}

/** Warnings shown in the preview (not blockers): path traversal and absolute paths. */
export function argWarnings(args: Record<string, unknown>): string[] {
  const w: string[] = [];
  for (const s of strings(args)) {
    if (/(^|[\\/])\.\.([\\/]|$)/.test(s)) w.push(`an argument contains a ".." path segment: ${s.slice(0, 80)}`);
    else if (/^(\/(etc|root|home|proc|sys|var)\b|~[\\/]|[A-Za-z]:\\)/.test(s)) w.push(`an argument points at a path outside any project: ${s.slice(0, 80)}`);
  }
  return [...new Set(w)].slice(0, 5);
}

/** Checks arguments against the tool's JSON schema and zg's own rules. Throws McpError("invalid-input"). */
export function validateArgs(tool: McpToolInfo, args: unknown): Record<string, unknown> {
  if (args === null || typeof args !== "object" || Array.isArray(args)) throw new McpError("invalid-input", "Tool arguments must be a JSON object.");
  const a = args as Record<string, unknown>;
  if (hasProto(a)) throw new McpError("invalid-input", "The arguments contain a forbidden key.");
  const json = JSON.stringify(a);
  if (json.length > MAX_ARGS_BYTES) throw new McpError("too-large", "The arguments are too large.");
  if (strings(a).some((s) => looksLikeSecretValue(s))) throw new McpError("invalid-input", "An argument looks like a credential, so the call was refused.", "zg does not send secrets to tools. Use the server's own credential setup instead.");
  const check = validator.getValidator(tool.inputSchema as never)(a);
  if (!check.valid) throw new McpError("invalid-input", `The arguments do not match ${tool.id}'s schema: ${redactSecrets(check.errorMessage).slice(0, 300)}`);
  return a;
}

/** Plain-text form of a server's answer: bounded and scrubbed, with non-text parts described, never embedded. */
export function normalizeResult(res: { content: unknown[]; isError: boolean; structured: unknown }, maxBytes: number): CallOutcome {
  const parts: string[] = [];
  const notes: string[] = [];
  for (const c of res.content) {
    const p = c as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown; uri?: unknown; resource?: { uri?: unknown; text?: unknown; mimeType?: unknown; blob?: unknown } };
    if (p.type === "text" && typeof p.text === "string") parts.push(p.text);
    else if (p.type === "image" || p.type === "audio") notes.push(`[${String(p.type)} ${cleanText(p.mimeType, 60)} omitted: ${typeof p.data === "string" ? Math.floor((p.data.length * 3) / 4) : 0} bytes]`);
    else if (p.type === "resource_link") notes.push(`[resource link not followed: ${cleanText(p.uri, 200)}]`);
    else if (p.type === "resource" && p.resource) {
      if (typeof p.resource.text === "string") parts.push(`[embedded resource ${cleanText(p.resource.uri, 200)}]\n${p.resource.text}`);
      else notes.push(`[binary resource ${cleanText(p.resource.uri, 200)} omitted]`);
    } else notes.push("[unsupported content part omitted]");
  }
  if (parts.length === 0 && res.structured !== undefined) {
    try {
      parts.push(JSON.stringify(res.structured, null, 2));
    } catch {
      notes.push("[structured result could not be shown]");
    }
  }
  // eslint-disable-next-line no-control-regex -- control characters are matched on purpose (sanitising untrusted text)
  let text = redactSecrets(parts.join("\n")).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  let truncated = false;
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    text = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8").replace(/�$/, "");
    truncated = true;
  }
  return { ok: !res.isError, text, truncated, notes, isError: res.isError };
}
