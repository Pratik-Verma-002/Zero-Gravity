import { randomBytes } from "node:crypto";
import http from "node:http";
import path from "node:path";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { ZgError } from "../utils/errors";
import { atomicWriteFile, readTextFileIfExists } from "../utils/fs";
import { McpError, toMcpError } from "./errors";
import { rm } from "node:fs/promises";

/**
 * Where OAuth material lives: <zg data folder>/mcp/auth/<server>.json, owner-only (0600) in an owner-only folder.
 * Tokens are NEVER written to config.json, printed, logged or put in session history. One file per server entry, so
 * two projects (two server entries) never share credentials.
 */
interface StoredAuth {
  tokens?: OAuthTokens;
  clientInformation?: OAuthClientInformationMixed;
  codeVerifier?: string;
}

export class TokenStore {
  readonly #dir: string;
  constructor(configDir: string) {
    this.#dir = path.join(configDir, "mcp", "auth");
  }
  file(server: string): string {
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(server)) throw new McpError("invalid-config", "Invalid server name.");
    return path.join(this.#dir, `${server}.json`);
  }
  async read(server: string): Promise<StoredAuth> {
    try {
      const t = await readTextFileIfExists(this.file(server));
      return t ? (JSON.parse(t) as StoredAuth) : {};
    } catch {
      return {};
    }
  }
  async write(server: string, data: StoredAuth): Promise<void> {
    await atomicWriteFile(this.file(server), JSON.stringify(data));
  }
  async update(server: string, patch: Partial<StoredAuth>): Promise<void> {
    await this.write(server, { ...(await this.read(server)), ...patch });
  }
  /** Revocation locally: the credentials are deleted. (Revoking at the service itself is done in that service's settings.) */
  async remove(server: string): Promise<boolean> {
    const had = (await this.read(server)).tokens !== undefined || (await this.read(server)).clientInformation !== undefined;
    await rm(this.file(server), { force: true });
    return had;
  }
  async hasTokens(server: string): Promise<boolean> {
    return (await this.read(server)).tokens !== undefined;
  }
}

export class FileOAuthProvider implements OAuthClientProvider {
  readonly #store: TokenStore;
  readonly #server: string;
  readonly #redirect: string;
  readonly #onUrl: ((url: string) => void) | null;
  #state: string | null = null;

  constructor(store: TokenStore, server: string, redirectUrl: string, onUrl: ((url: string) => void) | null) {
    this.#store = store;
    this.#server = server;
    this.#redirect = redirectUrl;
    this.#onUrl = onUrl;
  }
  get redirectUrl(): string {
    return this.#redirect;
  }
  get clientMetadata(): OAuthClientMetadata {
    return { client_name: "ZERO GRAVITY (zg)", redirect_uris: [this.#redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }
  state(): string {
    this.#state = randomBytes(32).toString("hex");
    return this.#state;
  }
  expectedState(): string | null {
    return this.#state;
  }
  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    return (await this.#store.read(this.#server)).clientInformation;
  }
  async saveClientInformation(i: OAuthClientInformationMixed): Promise<void> {
    await this.#store.update(this.#server, { clientInformation: i });
  }
  async tokens(): Promise<OAuthTokens | undefined> {
    return (await this.#store.read(this.#server)).tokens;
  }
  async saveTokens(t: OAuthTokens): Promise<void> {
    await this.#store.update(this.#server, { tokens: t });
  }
  redirectToAuthorization(url: URL): void {
    // zg never launches a browser itself (no child process): it shows a copyable URL. Works the same in Termux and over SSH.
    this.#onUrl?.(url.toString());
  }
  async saveCodeVerifier(v: string): Promise<void> {
    await this.#store.update(this.#server, { codeVerifier: v });
  }
  async codeVerifier(): Promise<string> {
    const v = (await this.#store.read(this.#server)).codeVerifier;
    if (!v) throw new McpError("auth-failed", "The sign-in was not started from this computer.");
    return v;
  }
  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): Promise<void> {
    const cur = await this.#store.read(this.#server);
    if (scope === "all") return void (await this.#store.remove(this.#server));
    if (scope === "tokens") delete cur.tokens;
    if (scope === "client") delete cur.clientInformation;
    if (scope === "verifier") delete cur.codeVerifier;
    await this.#store.write(this.#server, cur);
  }
}

export interface LoginOptions {
  serverUrl: string;
  onUrl: (url: string) => void;
  /** Resolves with a pasted redirect URL (or code) when the browser runs on another machine. May never resolve. */
  manualInput?: (signal: AbortSignal) => Promise<string | null>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Port for the loopback callback (0 = any free port). */
  port?: number;
}

/** Parses a callback URL (or "code=..&state=.." text) and checks the state. Exported for tests. */
export function parseCallback(input: string, expectedState: string | null): { code: string } {
  let params: URLSearchParams;
  const t = input.trim();
  try {
    params = new URL(t).searchParams;
  } catch {
    params = new URLSearchParams(t.replace(/^\?/, ""));
  }
  const err = params.get("error");
  if (err) throw new McpError("auth-failed", `The service refused the sign-in (${err.replace(/[^\w.-]/g, "").slice(0, 60)}).`);
  const code = params.get("code");
  const state = params.get("state");
  if (!expectedState || state !== expectedState) throw new McpError("auth-failed", "The sign-in answer did not match this request (state check failed), so it was ignored.", "Start again: zg mcp connect <server>");
  if (!code) throw new McpError("auth-failed", "The sign-in answer had no authorization code.");
  return { code };
}

function waitForCallback(server: http.Server, expectedState: () => string | null, signal: AbortSignal): Promise<{ code: string }> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(new McpError("cancelled", "Sign-in cancelled or timed out."));
    signal.addEventListener("abort", onAbort, { once: true });
    server.on("request", (req, res) => {
      try {
        if (req.method !== "GET" || !req.url?.startsWith("/callback")) {
          res.writeHead(404).end();
          return;
        }
        const out = parseCallback(`http://127.0.0.1${req.url}`, expectedState());
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("Signed in. You can close this tab and return to zg.");
        resolve(out);
      } catch (e) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("Sign-in failed. Return to zg.");
        if (e instanceof McpError && e.message.includes("state check")) return; // a stray or forged request must not end a real sign-in
        reject(e);
      }
    });
  });
}

/**
 * The OAuth browser flow with PKCE (done by the official SDK): discover, register, show the URL, receive the code on
 * 127.0.0.1 (or a pasted URL), check `state`, exchange, store. Tokens go only to the owner-only store.
 */
export async function loginOAuth(store: TokenStore, serverName: string, opts: LoginOptions): Promise<void> {
  const srv = http.createServer();
  await new Promise<void>((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(opts.port ?? 0, "127.0.0.1", () => resolve());
  });
  const port = (srv.address() as { port: number }).port;
  const provider = new FileOAuthProvider(store, serverName, `http://127.0.0.1:${port}/callback`, opts.onUrl);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs ?? 300_000);
  const onOuter = (): void => ac.abort();
  opts.signal?.addEventListener("abort", onOuter, { once: true });
  try {
    await store.remove(serverName); // a fresh sign-in starts clean; nothing old is reused silently
    const { auth } = await import("@modelcontextprotocol/sdk/client/auth.js");
    const first = await auth(provider, { serverUrl: opts.serverUrl });
    if (first === "AUTHORIZED") return;
    const waits: Promise<{ code: string }>[] = [waitForCallback(srv, () => provider.expectedState(), ac.signal)];
    if (opts.manualInput) waits.push(opts.manualInput(ac.signal).then((t) => (t === null ? new Promise<never>(() => undefined) : parseCallback(t, provider.expectedState()))));
    const { code } = await Promise.race(waits);
    const second = await auth(provider, { serverUrl: opts.serverUrl, authorizationCode: code });
    if (second !== "AUTHORIZED") throw new McpError("auth-failed", "The sign-in did not complete.");
    await store.update(serverName, { codeVerifier: undefined });
  } catch (err) {
    throw err instanceof ZgError ? err : toMcpError(err, "auth-failed");
  } finally {
    clearTimeout(timer);
    ac.abort();
    opts.signal?.removeEventListener("abort", onOuter);
    srv.close();
    srv.closeAllConnections?.();
  }
}

export function oauthProviderFor(store: TokenStore, server: string, serverUrl: string): OAuthClientProvider {
  void serverUrl;
  // Used for already-signed-in servers: the SDK refreshes tokens through this. A new sign-in is never started implicitly.
  return new FileOAuthProvider(store, server, "http://127.0.0.1:0/callback", null);
}
