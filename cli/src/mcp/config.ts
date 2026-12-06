import { McpServerSchema, mcpServerName, type McpServerConfig, type McpSettings } from "../config/schema";
import { looksLikeSecretValue, redactSecrets } from "../utils/redact";
import { McpError } from "./errors";

// zg starts servers without a shell, so spaces and backslashes are harmless inside an ABSOLUTE path (for example
// C:\Program Files\nodejs\node.exe); a bare program name must still be one plain word.
const SHELL_CHARS = /[;|&$`<>(){}*?!"'\n\r]/;
const WORD_BREAKERS = /[\s\\]/;
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;
const isPlainCommand = (c: string): boolean => !SHELL_CHARS.test(c) && (!WORD_BREAKERS.test(c) || ABSOLUTE_PATH.test(c));

export function validateServerName(name: string): string {
  const r = mcpServerName.safeParse(name);
  if (!r.success) throw new McpError("invalid-config", `"${name.slice(0, 50)}" is not a valid server name: ${r.error.issues[0]?.message ?? "invalid"}.`);
  return r.data;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** URL rules for remote servers: https (or http only to this computer), no embedded credentials, no secret-looking query. */
export function validateServerUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new McpError("invalid-config", "The server URL is not a valid URL.");
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname))) {
    throw new McpError("invalid-config", "The server URL must use https (plain http is only allowed for localhost).", "Streamable HTTP servers on the internet must use TLS.");
  }
  if (u.username !== "" || u.password !== "") throw new McpError("invalid-config", "The server URL must not contain a user name or password.", "Use an environment variable for the credential instead.");
  for (const [k, v] of u.searchParams) {
    if (looksLikeSecretValue(v) || /(key|secret|token|passw|auth)/i.test(k)) throw new McpError("invalid-config", "The server URL must not carry a credential in its query string.", "Use an environment variable reference instead.");
  }
  if (u.hash !== "") u.hash = "";
  return u.toString();
}

/** Check one server definition. Never accepts literal credentials, shell strings or non-https remote URLs. */
export function validateServer(input: unknown): McpServerConfig {
  const parsed = McpServerSchema.safeParse(input);
  if (!parsed.success) throw new McpError("invalid-config", `Invalid server settings: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "server"}: ${i.message}`).join("; ")}`);
  const v = parsed.data;
  if (v.command !== undefined) {
    if (!isPlainCommand(v.command)) throw new McpError("invalid-config", "The command must be one program name or path, with no spaces or shell characters.", "Put arguments in --arg options. zg starts servers without a shell.");
  }
  for (const [k, h] of [...Object.entries(v.env), ...(v.credentialEnv ? [["credentialEnv", v.credentialEnv] as const] : [])]) {
    if (looksLikeSecretValue(h) || looksLikeSecretValue(k)) throw new McpError("invalid-config", "An environment setting holds what looks like a credential instead of a variable NAME. It was not saved.", "Give the NAME of a variable in your own environment (zg never stores values).");
  }
  for (const a of v.args) {
    if (looksLikeSecretValue(a)) throw new McpError("invalid-config", "An argument looks like a credential. It was not saved.", "Pass secrets through an environment variable reference (--env NAME=HOSTVAR).");
    if (a.includes("\0")) throw new McpError("invalid-config", "An argument contains an invalid character.");
  }
  if (v.url !== undefined) return { ...v, url: validateServerUrl(v.url) };
  return v;
}

export function addServer(s: McpSettings, name: string, server: unknown, opts: { replace?: boolean } = {}): McpSettings {
  const n = validateServerName(name);
  if (s.servers[n] && opts.replace !== true) throw new McpError("exists", `A server named "${n}" already exists. Nothing was changed.`, "Choose another name, or remove it first: zg mcp remove " + n);
  return { ...s, servers: { ...s.servers, [n]: validateServer(server) } };
}

export function getServer(s: McpSettings, name: string): McpServerConfig {
  const v = s.servers[name];
  if (!v) throw new McpError("unknown-server", `No MCP server named "${name.slice(0, 50)}".`, "List them with: zg mcp list");
  return v;
}

export function updateServer(s: McpSettings, name: string, patch: Partial<McpServerConfig>): McpSettings {
  const cur = getServer(s, name);
  return { ...s, servers: { ...s.servers, [name]: validateServer({ ...cur, ...patch }) } };
}

export function removeServer(s: McpSettings, name: string): McpSettings {
  getServer(s, name);
  const { [name]: _gone, ...rest } = s.servers;
  void _gone;
  return { ...s, servers: rest };
}

export function setToolPolicy(s: McpSettings, server: string, tool: string, policy: "ask" | "allow" | "deny" | null): McpSettings {
  const cur = getServer(s, server);
  const toolPolicy = { ...cur.toolPolicy };
  if (policy === null) delete toolPolicy[tool];
  else toolPolicy[tool] = policy;
  return updateServer(s, server, { toolPolicy });
}

/** URL for display: no user info, query values hidden. */
export function safeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    for (const k of [...u.searchParams.keys()]) u.searchParams.set(k, "…");
    return redactSecrets(u.toString());
  } catch {
    return "(invalid url)";
  }
}

/** One-line description of how a server is reached. Variable NAMES are shown, never their values. */
export function describeTarget(v: McpServerConfig): string {
  if (v.transport === "http") return safeUrl(v.url ?? "");
  return redactSecrets([v.command ?? "", ...v.args].join(" ")).slice(0, 300);
}

export function describeServerLines(name: string, v: McpServerConfig): string[] {
  const lines = [`${name}  [${v.transport}]  ${v.enabled ? "enabled" : "disabled"}${v.integration ? `  (integration: ${v.integration})` : ""}`, `  target: ${describeTarget(v)}`];
  const env = Object.entries(v.env);
  if (env.length > 0) lines.push(`  env (names only): ${env.map(([k, h]) => (k === h ? k : `${k}<-${h}`)).join(", ")}`);
  lines.push(`  auth: ${v.authMethod}${v.credentialEnv ? ` (variable ${v.credentialEnv})` : ""}`);
  if (v.projectPath) lines.push(`  only in project: ${v.projectPath}`);
  const tp = Object.entries(v.toolPolicy);
  if (tp.length > 0) lines.push(`  tool decisions: ${tp.map(([t, p]) => `${t}=${p}`).join(", ")}`);
  return lines;
}
