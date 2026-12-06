import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { addServer } from "../src/mcp/config";
import { defaultConfig } from "../src/config/schema";
import { parseCallback } from "../src/mcp/auth";
import { McpError } from "../src/mcp/errors";
import { McpService } from "../src/mcp/service";
import { cleanupMcp, startHttpMock, tmpDir } from "./helpers/mcp-fixtures";
import { HOST_WINDOWS } from "./helpers/exec-fixtures";

afterAll(cleanupMcp);

function svcFor(server: unknown, env: Record<string, string | undefined> = {}) {
  const dir = tmpDir();
  let cur = addServer({ ...defaultConfig().mcp, enabled: true, connectTimeoutSeconds: 8, requestTimeoutSeconds: 8 }, "web", server);
  const svc = new McpService({ settings: () => cur, update: async (n) => void (cur = n), configDir: path.join(dir, "cfg"), env, windows: HOST_WINDOWS, termux: false, projectRoot: () => null });
  return { svc, dir, cur: () => cur };
}

describe("Streamable HTTP", () => {
  it("connects without auth, lists tools and calls one", async () => {
    const mock = await startHttpMock();
    const { svc } = svcFor({ transport: "http", url: mock.url, env: {} });
    const st = await svc.manager.connect("web");
    expect(st).toMatchObject({ state: "connected", transport: "http", serverName: "http-mock" });
    expect((await svc.manager.callTool("web.echo", { text: "a" })).text).toBe("http-echo:a");
    await svc.manager.shutdown();
    await mock.close();
  });

  it("sends a bearer token read from the environment, never from settings, and fails clearly without it", async () => {
    const mock = await startHttpMock({ bearer: "tok-abcdef-123456" });
    const server = { transport: "http", url: mock.url, authMethod: "env", credentialEnv: "MY_TOKEN", env: {} };
    const missing = svcFor(server, {});
    await expect(missing.svc.manager.connect("web")).rejects.toThrow(/MY_TOKEN is not set/);
    const wrong = svcFor(server, { MY_TOKEN: "wrong" });
    await expect(wrong.svc.manager.connect("web")).rejects.toThrow(/./);
    expect(wrong.svc.manager.status("web").state).not.toBe("connected");
    const good = svcFor(server, { MY_TOKEN: "tok-abcdef-123456" });
    expect((await good.svc.manager.connect("web")).state).toBe("connected");
    expect(JSON.stringify(good.cur())).not.toContain("tok-abcdef-123456"); // never in settings
    expect(mock.requests.some((r) => r.auth === "Bearer tok-abcdef-123456")).toBe(true);
    await good.svc.manager.shutdown();
    await mock.close();
  });

  it("never reports 'connected' when the server demands auth zg does not have", async () => {
    const mock = await startHttpMock({ bearer: "x" });
    const { svc } = svcFor({ transport: "http", url: mock.url, env: {} });
    await expect(svc.manager.connect("web")).rejects.toThrow(/./);
    const st = svc.manager.status("web");
    expect(["failed", "auth-required"]).toContain(st.state);
    expect(st.lastError).toBeTruthy();
    await mock.close();
  });

  it("does not follow a redirect to another origin, so the Authorization header cannot leak", async () => {
    const other = await startHttpMock();
    const mock = await startHttpMock({ redirectTo: other.url });
    const { svc } = svcFor({ transport: "http", url: `${mock.base}/redirect`, authMethod: "env", credentialEnv: "T", env: {} }, { T: "leak-me-123456" });
    await expect(svc.manager.connect("web")).rejects.toThrow(/./);
    expect(other.requests.filter((r) => r.path === "/mcp")).toHaveLength(0);
    expect(other.requests.some((r) => r.auth !== null)).toBe(false);
    await mock.close();
    await other.close();
  });

  it("an unreachable server is a clean failure (and a timeout does not hang)", async () => {
    const mock = await startHttpMock();
    const url = mock.url;
    await mock.close();
    const { svc } = svcFor({ transport: "http", url, env: {} });
    await expect(svc.manager.connect("web")).rejects.toThrow(/./);
    expect(svc.manager.status("web").state).toBe("failed");
  });
});

void McpError;

describe("OAuth sign-in", () => {
  async function signIn(mock: Awaited<ReturnType<typeof startHttpMock>>, env: ReturnType<typeof svcFor>, mutate?: (cb: URL) => URL) {
    await env.svc.signIn("web", {
      onUrl: (u) => {
        void (async () => {
          const r = await fetch(u, { redirect: "manual" });
          const loc = new URL(r.headers.get("location") ?? "");
          await fetch((mutate ? mutate(loc) : loc).toString()).catch(() => undefined);
        })();
      },
    });
    void mock;
  }

  it("completes the browser flow with PKCE and state, stores tokens owner-only, and then connects", async () => {
    const mock = await startHttpMock({ oauth: true });
    const env = svcFor({ transport: "http", url: mock.url, authMethod: "oauth", env: {} });
    await expect(env.svc.manager.connect("web")).rejects.toThrow(/not been signed in/);
    await signIn(mock, env);
    expect(mock.tokens).toHaveLength(1);
    const file = env.svc.tokens.file("web");
    expect(existsSync(file)).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600); // Windows has no POSIX file modes
    const st = await env.svc.manager.connect("web");
    expect(st.state).toBe("connected");
    expect((await env.svc.manager.callTool("web.echo", { text: "z" })).text).toBe("http-echo:z");
    // the access token is never in settings, status, doctor output or the error text
    const everything = JSON.stringify([env.cur(), st, await env.svc.doctor()]);
    expect(everything).not.toContain(mock.tokens[0]!);
    expect(everything).not.toContain("rt-secretvalue");
    expect(readFileSync(file, "utf8")).toContain(mock.tokens[0]!); // only the private file holds it
    await env.svc.manager.shutdown();
    await mock.close();
  });

  it("ignores a callback whose state does not match, then completes with the right one", async () => {
    const mock = await startHttpMock({ oauth: true });
    const env = svcFor({ transport: "http", url: mock.url, authMethod: "oauth", env: {} });
    let forged = 0;
    await env.svc.signIn("web", {
      onUrl: (u) => {
        void (async () => {
          const r = await fetch(u, { redirect: "manual" });
          const loc = new URL(r.headers.get("location") ?? "");
          const bad = new URL(loc.toString());
          bad.searchParams.set("state", "forged-state");
          const resp = await fetch(bad.toString());
          if (resp.status === 400) forged++;
          await fetch(loc.toString());
        })();
      },
    });
    expect(forged).toBe(1);
    expect(mock.tokens).toHaveLength(1);
    await mock.close();
  });

  it("accepts a pasted callback address (browser on another device) and rejects a bad one", async () => {
    expect(parseCallback("http://127.0.0.1:1/callback?code=abc&state=s1", "s1")).toEqual({ code: "abc" });
    expect(parseCallback("code=abc&state=s1", "s1")).toEqual({ code: "abc" });
    expect(() => parseCallback("http://127.0.0.1:1/callback?code=abc&state=other", "s1")).toThrow(/state check/);
    expect(() => parseCallback("http://127.0.0.1:1/callback?code=abc", "s1")).toThrow(/state check/);
    expect(() => parseCallback("http://127.0.0.1:1/callback?error=access_denied&state=s1", "s1")).toThrow(/refused/);
    expect(() => parseCallback("http://127.0.0.1:1/callback?state=s1", "s1")).toThrow(/no authorization code/);
    const mock = await startHttpMock({ oauth: true });
    const env = svcFor({ transport: "http", url: mock.url, authMethod: "oauth", env: {} });
    await env.svc.signIn("web", {
      onUrl: (u) => {
        void (async () => {
          const r = await fetch(u, { redirect: "manual" });
          pasted = r.headers.get("location") ?? "";
        })();
      },
      manualInput: async () => {
        while (!pasted) await new Promise((x) => setTimeout(x, 20));
        return pasted;
      },
    });
    expect(mock.tokens).toHaveLength(1);
    await mock.close();
  });

  it("can be cancelled, and sign-out deletes the stored credentials", async () => {
    const mock = await startHttpMock({ oauth: true });
    const env = svcFor({ transport: "http", url: mock.url, authMethod: "oauth", env: {} });
    const ac = new AbortController();
    const p = env.svc.signIn("web", { onUrl: () => setTimeout(() => ac.abort(), 50), signal: ac.signal });
    await expect(p).rejects.toThrow(/cancelled/);
    await signIn(mock, env);
    expect(existsSync(env.svc.tokens.file("web"))).toBe(true);
    expect(await env.svc.signOut("web")).toBe(true);
    expect(existsSync(env.svc.tokens.file("web"))).toBe(false);
    await mock.close();
  });

  it("removing a server also deletes its credentials, and credentials are per server entry", async () => {
    const mock = await startHttpMock({ oauth: true });
    const env = svcFor({ transport: "http", url: mock.url, authMethod: "oauth", env: {} });
    await signIn(mock, env);
    await env.svc.add("web2", { transport: "http", url: mock.url, authMethod: "oauth", env: {} });
    expect(await env.svc.tokens.hasTokens("web2")).toBe(false); // a second entry (another project) does not share them
    const r = await env.svc.remove("web");
    expect(r.hadCredentials).toBe(true);
    expect(existsSync(env.svc.tokens.file("web"))).toBe(false);
    await mock.close();
  });
});

let pasted = "";
