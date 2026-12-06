import { HOST_WINDOWS, hostBaseEnv } from "./exec-fixtures";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { defaultConfig, type McpServerConfig, type McpSettings } from "../../src/config/schema";
import { McpService } from "../../src/mcp/service";
import { addServer } from "../../src/mcp/config";

export const MOCK_SERVER = path.resolve(__dirnameOf(), "../fixtures/mock-mcp-server.mjs");
function __dirnameOf(): string {
  return path.dirname(fileURLToPath(import.meta.url)); // not URL.pathname: on Windows that is "/C:/..."
}

const made: string[] = [];
export function tmpDir(prefix = "zg-mcp-"): string {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(d);
  return d;
}
export function cleanupMcp(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

export const stdioServer = (over: Partial<McpServerConfig> = {}): unknown => ({ transport: "stdio", command: process.execPath, args: [MOCK_SERVER], env: {}, ...over });

export interface Rig {
  svc: McpService;
  dir: string;
  log: string;
  calls(): string[];
  current(): McpSettings;
}

/** A service with a mock stdio server named "mock", configured the way the CLI would. */
export async function mcpRig(opts: { settings?: Partial<McpSettings>; server?: Partial<McpServerConfig>; env?: Record<string, string | undefined>; projectRoot?: string | null; name?: string; add?: boolean } = {}): Promise<Rig> {
  const dir = tmpDir();
  const log = path.join(dir, "calls.log");
  let current: McpSettings = { ...defaultConfig().mcp, enabled: true, connectTimeoutSeconds: 10, requestTimeoutSeconds: 10, ...opts.settings };
  if (opts.add !== false) current = addServer(current, opts.name ?? "mock", stdioServer({ env: { MOCK_LOG: "MOCK_LOG", ...(opts.server?.env ?? {}) }, ...opts.server }));
  const env = { PATH: process.env["PATH"], HOME: dir, MOCK_LOG: log, ...hostBaseEnv(), ...opts.env };
  const svc = new McpService({
    settings: () => current,
    update: async (n) => void (current = n),
    configDir: path.join(dir, "cfg"),
    env,
    windows: HOST_WINDOWS,
    termux: false,
    projectRoot: () => opts.projectRoot ?? null,
  });
  return { svc, dir, log, calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []), current: () => current };
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ---- HTTP mock: Streamable HTTP MCP server, optional bearer token, optional OAuth ---------------------------

export interface HttpMock {
  url: string;
  base: string;
  requests: { path: string; auth: string | null }[];
  authCodes: string[];
  tokens: string[];
  close(): Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((r) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => r(b));
  });
}

export async function startHttpMock(opts: { bearer?: string; oauth?: boolean; redirectTo?: string } = {}): Promise<HttpMock> {
  const requests: HttpMock["requests"] = [];
  const authCodes: string[] = [];
  const tokens: string[] = [];
  const verifiers = new Map<string, string>();
  let base = "";
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    requests.push({ path: u.pathname, auth: (req.headers["authorization"] as string | undefined) ?? null });
    const json = (code: number, body: unknown, headers: Record<string, string> = {}): void => {
      res.writeHead(code, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
    };
    if (opts.oauth) {
      if (u.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
      if (u.pathname.startsWith("/.well-known/oauth-authorization-server")) return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
      if (u.pathname === "/register") {
        const meta = JSON.parse(await readBody(req)) as Record<string, unknown>;
        return json(201, { ...meta, client_id: "zg-test-client" });
      }
      if (u.pathname === "/authorize") {
        const code = `code-${authCodes.length + 1}`;
        authCodes.push(code);
        verifiers.set(code, u.searchParams.get("code_challenge") ?? "");
        const redirect = new URL(u.searchParams.get("redirect_uri") ?? "");
        redirect.searchParams.set("code", code);
        redirect.searchParams.set("state", u.searchParams.get("state") ?? "");
        res.writeHead(302, { location: redirect.toString() }).end();
        return;
      }
      if (u.pathname === "/token") {
        const form = new URLSearchParams(await readBody(req));
        if (form.get("grant_type") === "authorization_code" && (!form.get("code_verifier") || !verifiers.has(form.get("code") ?? ""))) return json(400, { error: "invalid_grant" });
        const t = `at-${tokens.length + 1}-secretvalue123456`;
        tokens.push(t);
        return json(200, { access_token: t, token_type: "Bearer", refresh_token: "rt-secretvalue123456", expires_in: 3600 });
      }
    }
    if (u.pathname === "/redirect") {
      res.writeHead(307, { location: opts.redirectTo ?? "" }).end();
      return;
    }
    if (u.pathname !== "/mcp") return void res.writeHead(404).end();
    const auth = req.headers["authorization"];
    const ok = opts.oauth ? typeof auth === "string" && tokens.some((t) => auth === `Bearer ${t}`) : opts.bearer ? auth === `Bearer ${opts.bearer}` : true;
    if (!ok) {
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` }).end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const body = req.method === "POST" ? JSON.parse(await readBody(req)) : undefined;
    const mcp = new McpServer({ name: "http-mock", version: "0.0.1" });
    mcp.registerTool("echo", { description: "Echo", inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: "text", text: `http-echo:${text}` }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void transport.close());
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  base = `http://127.0.0.1:${port}`;
  return {
    url: `${base}/mcp`,
    base,
    requests,
    authCodes,
    tokens,
    close: () =>
      new Promise<void>((r) => {
        srv.closeAllConnections();
        srv.close(() => r());
      }),
  };
}
