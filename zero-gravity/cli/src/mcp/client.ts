import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig } from "../config/schema";
import { redactSecrets } from "../utils/redact";
import { VERSION } from "../core/version";
import { McpError, toMcpError } from "./errors";
import { createHttpTransport, createStdioTransport, type TransportDeps } from "./transport";
import type { RemotePrompt, RemoteResource, RemoteTool } from "./types";

const CLIENT_INFO = { name: "zero-gravity", version: VERSION } as const;
const MAX_PAGES = 20;

export interface ConnectOptions {
  connectTimeoutMs: number;
  requestTimeoutMs: number;
  signal?: AbortSignal;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

/** Cap the length of a server-written text so a hostile server cannot flood the screen or the model. */
// eslint-disable-next-line no-control-regex -- control characters are matched on purpose (sanitising untrusted text)
export const cleanText = (v: unknown, max: number): string => redactSecrets(str(v, max)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");

/**
 * One live connection to one server, built on the official SDK client. This client declares NO optional client capabilities
 * (no sampling, no roots, no elicitation), so a server cannot ask zg to run a model, list folders or prompt the user.
 */
export class McpConnection {
  readonly #client: Client;
  readonly #transport: Transport;
  readonly #requestTimeoutMs: number;
  #closed = false;
  #stderr = "";
  #onClose: (() => void) | null = null;
  #lastError: string | null = null;

  private constructor(client: Client, transport: Transport, requestTimeoutMs: number) {
    this.#client = client;
    this.#transport = transport;
    this.#requestTimeoutMs = requestTimeoutMs;
  }

  static async open(server: McpServerConfig, deps: TransportDeps, opts: ConnectOptions): Promise<McpConnection> {
    const transport = server.transport === "stdio" ? await createStdioTransport(server, deps) : await createHttpTransport(server, deps);
    const { Client: SdkClient } = await import("@modelcontextprotocol/sdk/client/index.js");
    const client = new SdkClient(CLIENT_INFO, { capabilities: {} });
    const conn = new McpConnection(client, transport, opts.requestTimeoutMs);
    if (server.transport === "stdio") {
      const err = (transport as StdioClientTransport).stderr;
      err?.on("data", (b: Buffer) => {
        conn.#stderr = (conn.#stderr + redactSecrets(b.toString("utf8"))).slice(-4_000);
      });
    }
    client.onclose = () => {
      const was = conn.#closed;
      conn.#closed = true;
      if (!was) conn.#onClose?.();
    };
    client.onerror = (e) => {
      conn.#lastError = toMcpError(e).message;
    };
    try {
      await client.connect(transport, { timeout: opts.connectTimeoutMs, ...(opts.signal ? { signal: opts.signal } : {}) });
    } catch (err) {
      conn.#closed = true;
      await transport.close().catch(() => undefined);
      const e = toMcpError(err, "connect-failed");
      const tail = conn.#stderr.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !/^Node\.js v\d/.test(l)).slice(-2).join(" ").slice(0, 200);
      throw tail && e.code !== "auth-required" ? new McpError(e.code, `${e.message} Server said: ${tail}`, e.hint) : e;
    }
    return conn;
  }

  onClosed(cb: () => void): void {
    this.#onClose = cb;
    if (this.#closed) cb();
  }

  get closed(): boolean {
    return this.#closed;
  }
  get lastError(): string | null {
    return this.#lastError;
  }
  get stderrTail(): string {
    return this.#stderr;
  }
  get pid(): number | null {
    return "pid" in this.#transport ? ((this.#transport as StdioClientTransport).pid ?? null) : null;
  }
  get protocolVersion(): string | null {
    return (this.#transport as { protocolVersion?: string }).protocolVersion ?? null;
  }
  get info(): { name: string | null; version: string | null; instructions: string | null; capabilities: { tools: boolean; resources: boolean; prompts: boolean } } {
    const caps = this.#client.getServerCapabilities() ?? {};
    const v = this.#client.getServerVersion();
    return { name: v ? cleanText(v.name, 100) : null, version: v ? cleanText(v.version, 50) : null, instructions: this.#client.getInstructions() ? cleanText(this.#client.getInstructions(), 2_000) : null, capabilities: { tools: caps.tools !== undefined, resources: caps.resources !== undefined, prompts: caps.prompts !== undefined } };
  }

  #opts(signal?: AbortSignal): { timeout: number; signal?: AbortSignal } {
    return { timeout: this.#requestTimeoutMs, ...(signal ? { signal } : {}) };
  }

  #live(): void {
    if (this.#closed) throw new McpError("closed", "The server connection is closed.", "Reconnect with: zg mcp connect <server>");
  }

  async listTools(max: number, signal?: AbortSignal): Promise<RemoteTool[]> {
    this.#live();
    if (!this.info.capabilities.tools) return [];
    const out: RemoteTool[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MAX_PAGES && out.length < max; page++) {
        const res = await this.#client.listTools(cursor ? { cursor } : {}, this.#opts(signal));
        if (!Array.isArray(res.tools)) throw new McpError("protocol", "The server returned a malformed tool list.");
        for (const t of res.tools) {
          if (out.length >= max) break;
          if (typeof t?.name !== "string" || t.name === "") continue; // malformed entry: skipped, reported by the caller as a count
          const schema = t.inputSchema && typeof t.inputSchema === "object" ? (t.inputSchema as Record<string, unknown>) : { type: "object" };
          out.push({ name: t.name.slice(0, 128), description: cleanText(t.description, 1_000), inputSchema: schema, annotations: { ...(typeof t.annotations?.readOnlyHint === "boolean" ? { readOnlyHint: t.annotations.readOnlyHint } : {}), ...(typeof t.annotations?.destructiveHint === "boolean" ? { destructiveHint: t.annotations.destructiveHint } : {}), ...(typeof t.annotations?.idempotentHint === "boolean" ? { idempotentHint: t.annotations.idempotentHint } : {}), ...(typeof t.annotations?.openWorldHint === "boolean" ? { openWorldHint: t.annotations.openWorldHint } : {}), ...(t.annotations?.title ? { title: cleanText(t.annotations.title, 100) } : {}) } });
        }
        cursor = res.nextCursor;
        if (!cursor) break;
      }
    } catch (err) {
      throw toMcpError(err);
    }
    return out;
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ content: unknown[]; isError: boolean; structured: unknown }> {
    this.#live();
    try {
      const res = (await this.#client.callTool({ name, arguments: args }, undefined, this.#opts(signal))) as { content?: unknown; isError?: unknown; structuredContent?: unknown };
      if (res.content !== undefined && !Array.isArray(res.content)) throw new McpError("invalid-result", "The server returned a malformed tool result.");
      return { content: (res.content as unknown[] | undefined) ?? [], isError: res.isError === true, structured: res.structuredContent };
    } catch (err) {
      throw toMcpError(err);
    }
  }

  async listResources(max: number, signal?: AbortSignal): Promise<RemoteResource[]> {
    this.#live();
    if (!this.info.capabilities.resources) return [];
    const out: RemoteResource[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MAX_PAGES && out.length < max; page++) {
        const res = await this.#client.listResources(cursor ? { cursor } : {}, this.#opts(signal));
        for (const r of res.resources ?? []) {
          if (out.length >= max) break;
          if (typeof r?.uri !== "string" || r.uri === "") continue;
          out.push({ uri: r.uri.slice(0, 2_000), name: cleanText(r.name, 200), description: cleanText(r.description, 500), mimeType: typeof r.mimeType === "string" ? r.mimeType.slice(0, 100) : null, size: typeof r.size === "number" ? r.size : null });
        }
        cursor = res.nextCursor;
        if (!cursor) break;
      }
    } catch (err) {
      throw toMcpError(err);
    }
    return out;
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<{ uri: string; mimeType: string | null; text: string | null; blobBytes: number | null }[]> {
    this.#live();
    try {
      const res = await this.#client.readResource({ uri }, this.#opts(signal));
      return (res.contents ?? []).map((c) => {
        const x = c as { uri?: unknown; mimeType?: unknown; text?: unknown; blob?: unknown };
        return { uri: str(x.uri, 2_000), mimeType: typeof x.mimeType === "string" ? x.mimeType.slice(0, 100) : null, text: typeof x.text === "string" ? x.text : null, blobBytes: typeof x.blob === "string" ? Math.floor((x.blob.length * 3) / 4) : null };
      });
    } catch (err) {
      throw toMcpError(err);
    }
  }

  async listPrompts(max: number, signal?: AbortSignal): Promise<RemotePrompt[]> {
    this.#live();
    if (!this.info.capabilities.prompts) return [];
    const out: RemotePrompt[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MAX_PAGES && out.length < max; page++) {
        const res = await this.#client.listPrompts(cursor ? { cursor } : {}, this.#opts(signal));
        for (const p of res.prompts ?? []) {
          if (out.length >= max) break;
          if (typeof p?.name !== "string" || p.name === "") continue;
          out.push({ name: p.name.slice(0, 128), description: cleanText(p.description, 500), arguments: (p.arguments ?? []).slice(0, 30).map((a) => ({ name: cleanText(a.name, 64), description: cleanText(a.description, 300), required: a.required === true })) });
        }
        cursor = res.nextCursor;
        if (!cursor) break;
      }
    } catch (err) {
      throw toMcpError(err);
    }
    return out;
  }

  async getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<{ description: string; messages: { role: string; text: string }[] }> {
    this.#live();
    try {
      const res = await this.#client.getPrompt({ name, arguments: args }, this.#opts(signal));
      return { description: cleanText(res.description, 500), messages: (res.messages ?? []).slice(0, 50).map((m) => ({ role: str(m.role, 20), text: m.content && (m.content as { type?: string }).type === "text" ? cleanText((m.content as { text?: unknown }).text, 20_000) : "[non-text content omitted]" })) };
    } catch (err) {
      throw toMcpError(err);
    }
  }

  /** Close politely, then force-end the process zg started (the SDK transport escalates to a kill). Safe to call twice. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.#client.close();
    } catch {
      /* closing never throws to the caller */
    }
  }
}
