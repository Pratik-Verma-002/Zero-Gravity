import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import type { StdioClientTransport, StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { McpServerConfig } from "../config/schema";
import { McpError } from "./errors";
import { validateServerUrl } from "./config";

export interface TransportDeps {
  /** The environment credentials are read from (injected; never read from the global environment). */
  env: Readonly<Record<string, string | undefined>>;
  windows: boolean;
  termux: boolean;
  /** Working folder for local servers (the project, when there is one). */
  cwd?: string;
  /** OAuth provider for http servers that use it. */
  oauth?: OAuthClientProvider;
}

/**
 * The small, fixed set of variables a local server may inherit so that it can find programs and a temp folder.
 * Everything else in the user's environment (API keys, tokens, cloud credentials) is NOT passed unless the server's
 * own `env` setting names it.
 */
const BASE_ENV_POSIX = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TERM"];
const BASE_ENV_WINDOWS = ["PATH", "PATHEXT", "SystemRoot", "ComSpec", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "HOMEDRIVE", "HOMEPATH", "USERNAME", "PROGRAMFILES"];
const BASE_ENV_TERMUX = ["PREFIX", "TERMUX_VERSION"];

export function buildChildEnv(server: McpServerConfig, deps: Pick<TransportDeps, "env" | "windows" | "termux">): Record<string, string> {
  const out: Record<string, string> = {};
  const base = deps.windows ? BASE_ENV_WINDOWS : BASE_ENV_POSIX;
  for (const name of [...base, ...(deps.termux ? BASE_ENV_TERMUX : [])]) {
    const v = deps.env[name] ?? (deps.windows ? deps.env[name.toUpperCase()] : undefined);
    if (typeof v === "string" && v !== "") out[name] = v;
  }
  for (const [childName, hostName] of Object.entries(server.env)) {
    const v = deps.env[hostName];
    if (typeof v !== "string" || v === "") throw new McpError("missing-credential", `The environment variable ${hostName} is not set.`, `Set it in your shell (export ${hostName}=...) and try again. zg never stores its value.`);
    out[childName] = v;
  }
  return out;
}

const DEFAULT_PATHEXT = [".COM", ".EXE", ".BAT", ".CMD"];

async function usable(file: string, windows: boolean): Promise<boolean> {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return false;
    if (!windows) await fsp.access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds the program to start. Bare names are searched only in ABSOLUTE PATH entries (a relative entry such as "." would let a
 * file in the current folder win). A command given as a path must be absolute. Nothing is guessed.
 */
export async function resolveCommand(command: string, deps: Pick<TransportDeps, "env" | "windows" | "termux">): Promise<string> {
  const win = deps.windows;
  const exts = win ? (deps.env["PATHEXT"] ?? deps.env["Pathext"] ?? DEFAULT_PATHEXT.join(";")).split(";").filter(Boolean).map((e) => e.toLowerCase()) : [""];
  const pathApi = win ? path.win32 : path.posix;
  const withExt = (base: string): string[] => (!win || exts.some((e) => base.toLowerCase().endsWith(e)) ? [base] : exts.map((e) => base + e));
  const hint = deps.termux ? `Install it in Termux, for example: pkg install nodejs (for npx/node).` : `Install it and make sure it is on your PATH.`;

  if (/[\\/]/.test(command) || (win && /^[A-Za-z]:/.test(command))) {
    if (!pathApi.isAbsolute(command)) throw new McpError("invalid-config", "A command given as a path must be absolute.", "Use an absolute path, or a bare program name found on your PATH.");
    for (const c of withExt(command)) if (await usable(c, win)) return c;
    throw new McpError("missing-executable", `The program ${path.basename(command)} was not found or is not executable.`, hint);
  }
  const dirs = (deps.env[win ? "Path" : "PATH"] ?? deps.env["PATH"] ?? "").split(win ? ";" : ":").filter((d) => d !== "" && pathApi.isAbsolute(d));
  for (const d of dirs) for (const c of withExt(pathApi.join(d, command))) if (await usable(c, win)) return c;
  throw new McpError("missing-executable", `The program "${command.slice(0, 60)}" was not found on your PATH.`, hint);
}

/** Arguments for the SDK's stdio transport: an argument list (no shell), a restricted environment, stderr captured not inherited. */
export async function buildStdioParams(server: McpServerConfig, deps: TransportDeps): Promise<StdioServerParameters> {
  if (server.transport !== "stdio" || !server.command) throw new McpError("invalid-config", "This is not a local (stdio) server.");
  const file = await resolveCommand(server.command, deps);
  return { command: file, args: [...server.args], env: buildChildEnv(server, deps), stderr: "pipe", ...(deps.cwd ? { cwd: deps.cwd } : {}), maxBufferSize: 10 * 1024 * 1024 };
}

export async function createStdioTransport(server: McpServerConfig, deps: TransportDeps): Promise<StdioClientTransport> {
  const { StdioClientTransport: T } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  return new T(await buildStdioParams(server, deps));
}

/** Streamable HTTP (the current MCP transport; the deprecated SSE transport is never used). */
export async function createHttpTransport(server: McpServerConfig, deps: TransportDeps): Promise<StreamableHTTPClientTransport> {
  if (server.transport !== "http" || !server.url) throw new McpError("invalid-config", "This is not an http server.");
  const url = new URL(validateServerUrl(server.url));
  const headers: Record<string, string> = {};
  if (server.authMethod === "env") {
    const v = deps.env[server.credentialEnv ?? ""];
    if (typeof v !== "string" || v === "") throw new McpError("missing-credential", `The environment variable ${server.credentialEnv ?? "(none)"} is not set.`, `Set it in your shell and try again. zg never stores its value.`);
    headers["Authorization"] = `Bearer ${v}`;
  }
  if (server.authMethod === "oauth" && !deps.oauth) throw new McpError("auth-required", "This server uses OAuth, which needs the sign-in flow.", "Run: zg mcp connect <server>");
  const { StreamableHTTPClientTransport: T } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  return new T(url, {
    requestInit: { headers },
    // A redirect to another origin is never followed, so the Authorization header cannot leak to it.
    redirectPolicy: "same-origin",
    ...(server.authMethod === "oauth" && deps.oauth ? { authProvider: deps.oauth } : {}),
  });
}
