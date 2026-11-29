import { afterAll, describe, expect, it } from "vitest";
import { McpError } from "../src/mcp/errors";
import { alive, cleanupMcp, mcpRig, stdioServer, tmpDir } from "./helpers/mcp-fixtures";

afterAll(cleanupMcp);

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "no-error";
  } catch (e) {
    return e instanceof McpError ? e.code : `other:${String(e)}`;
  }
};

describe("MCP manager over stdio (real SDK, mock server)", () => {
  it("connects, discovers namespaced tools with risk labels, calls one, and shuts down cleanly", async () => {
    const r = await mcpRig();
    const m = r.svc.manager;
    expect(m.status("mock").state).toBe("disconnected");
    const st = await m.connect("mock");
    expect(st.state).toBe("connected");
    expect(st.serverName).toBe("mock-server");
    expect(st.capabilities).toEqual({ tools: true, resources: true, prompts: true });
    const ids = m.tools().map((t) => t.id);
    expect(ids).toContain("mock.echo");
    expect(ids.every((i) => i.startsWith("mock."))).toBe(true);
    expect(m.findTool("mock.delete_everything")!.sensitivity).toBe("destructive");
    const out = await m.callTool("mock.echo", { text: "hi" });
    expect(out).toMatchObject({ ok: true, text: "echo:hi" });
    const pid = st.pid!;
    expect(alive(pid)).toBe(true);
    await m.shutdown();
    expect(m.status("mock").state).toBe("disconnected");
    await new Promise((x) => setTimeout(x, 100));
    expect(alive(pid)).toBe(false); // the process zg started is gone
  });

  it("never launches a second process for concurrent connects", async () => {
    const r = await mcpRig();
    const [a, b] = await Promise.all([r.svc.manager.connect("mock"), r.svc.manager.connect("mock")]);
    expect(a.pid).toBe(b.pid);
    const again = await r.svc.manager.connect("mock");
    expect(again.pid).toBe(a.pid);
    await r.svc.manager.shutdown();
  });

  it("passes only configured env variables: the host's other secrets are invisible to the server", async () => {
    const r = await mcpRig({ server: { env: { MOCK_LOG: "MOCK_LOG", ALLOWED_VAR: "HOST_ALLOWED" } }, env: { HOST_ALLOWED: "yes", SECRET_HOST_KEY: "hunter2" } });
    await r.svc.manager.connect("mock");
    expect((await r.svc.manager.callTool("mock.get_env", { name: "ALLOWED_VAR" })).text).toBe("ALLOWED_VAR=<set>");
    expect((await r.svc.manager.callTool("mock.get_env", { name: "SECRET_HOST_KEY" })).text).toBe("SECRET_HOST_KEY=<unset>");
    expect((await r.svc.manager.callTool("mock.get_env", { name: "HOST_ALLOWED" })).text).toBe("HOST_ALLOWED=<unset>");
    await r.svc.manager.shutdown();
  });

  it("reports a missing variable, a missing program and a crash on start with clear, safe errors", async () => {
    let r = await mcpRig({ server: { env: { X: "NOT_SET_ANYWHERE" } } });
    await expect(r.svc.manager.connect("mock")).rejects.toThrow(/NOT_SET_ANYWHERE is not set/);
    expect(r.svc.manager.status("mock").state).toBe("failed");
    r = await mcpRig({ server: { command: "definitely-not-a-program-zz" } });
    expect(await code(r.svc.manager.connect("mock"))).toBe("missing-executable");
    r = await mcpRig({ server: { env: { MOCK_MODE: "MOCK_MODE", MOCK_LOG: "MOCK_LOG" } }, env: { MOCK_MODE: "stderr-exit" } });
    const err = await r.svc.manager.connect("mock").catch((e: McpError) => e);
    expect(String((err as Error).message)).not.toContain("ghp_"); // the server's stderr was scrubbed
    expect(r.svc.manager.status("mock").state).toBe("failed");
    expect(r.svc.manager.status("mock").lastError).not.toContain("ghp_");
  });

  it("times out a server that never answers initialize, and stops it", async () => {
    const r = await mcpRig({ settings: { connectTimeoutSeconds: 1 }, server: { env: { MOCK_MODE: "MOCK_MODE" } }, env: { MOCK_MODE: "hang" } });
    expect(await code(r.svc.manager.connect("mock"))).toBe("timeout");
    expect(r.svc.manager.status("mock").state).toBe("failed");
  });

  it("times out a slow call, supports cancellation, and stays usable afterwards", async () => {
    const r = await mcpRig({ settings: { requestTimeoutSeconds: 1 } });
    const m = r.svc.manager;
    await m.connect("mock");
    expect(await code(m.callTool("mock.slow", {}))).toBe("timeout");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    expect(await code(m.callTool("mock.slow", {}, ac.signal))).toBe("cancelled");
    expect((await m.callTool("mock.echo", { text: "still" })).text).toBe("echo:still");
    await m.shutdown();
  });

  it("detects a server that dies, does not restart it by itself, and can be reconnected by the user", async () => {
    const r = await mcpRig();
    const m = r.svc.manager;
    const first = await m.connect("mock");
    await m.callTool("mock.crash", {}).catch(() => undefined);
    await new Promise((x) => setTimeout(x, 400));
    expect(m.status("mock").state).toBe("disconnected");
    expect(m.status("mock").lastError).toMatch(/closed/);
    expect(m.tools()).toEqual([]);
    expect(await code(m.callTool("mock.echo", { text: "x" }))).toBe("unknown-tool");
    const again = await m.reconnect("mock");
    expect(again.state).toBe("connected");
    expect(again.pid).not.toBe(first.pid);
    await m.shutdown();
  });

  it("normalizes results: error results, huge output, secrets and non-text parts", async () => {
    const r = await mcpRig({ settings: { maxResultBytes: 1024 } });
    const m = r.svc.manager;
    await m.connect("mock");
    expect(await m.callTool("mock.fail", {})).toMatchObject({ ok: false, isError: true, text: "boom" });
    const big = await m.callTool("mock.big", {});
    expect(big.truncated).toBe(true);
    expect(Buffer.byteLength(big.text)).toBeLessThanOrEqual(1024);
    expect((await m.callTool("mock.secret_leak", {})).text).not.toContain("ghp_");
    const mixed = await m.callTool("mock.mixed", {});
    expect(mixed.text).toBe("hello");
    expect(mixed.notes.join("|")).toMatch(/image/);
    expect(mixed.notes.join("|")).toMatch(/not followed/);
    await m.shutdown();
  });

  it("validates arguments before anything is sent: a bad call never reaches the server", async () => {
    const r = await mcpRig();
    const m = r.svc.manager;
    await m.connect("mock");
    expect(await code(m.callTool("mock.echo", { text: 5 }))).toBe("invalid-input");
    expect(await code(m.callTool("mock.echo", {}))).toBe("invalid-input");
    expect(await code(m.callTool("mock.nope", {}))).toBe("unknown-tool");
    expect(r.calls()).toEqual([]);
    await m.shutdown();
  });

  it("honours enable/disable, project binding and the global switch", async () => {
    let r = await mcpRig({ server: { enabled: false } });
    expect(r.svc.manager.status("mock").state).toBe("disabled");
    expect(await code(r.svc.manager.connect("mock"))).toBe("disabled");
    r = await mcpRig({ settings: { enabled: false } });
    expect(await code(r.svc.manager.connect("mock"))).toBe("disabled");
    r = await mcpRig({ server: { projectPath: "/some/other/project" }, projectRoot: "/mine" });
    expect(await code(r.svc.manager.connect("mock"))).toBe("wrong-project");
    const proj = tmpDir();
    r = await mcpRig({ server: { projectPath: proj }, projectRoot: proj });
    expect((await r.svc.manager.connect("mock")).state).toBe("connected");
    await r.svc.manager.shutdown();
    expect(await code(r.svc.manager.connect("ghost"))).toBe("unknown-server");
  });

  it("hides denied tools from the AI and refreshes the tool list", async () => {
    const r = await mcpRig();
    const m = r.svc.manager;
    await m.connect("mock");
    await r.svc.setPolicy("mock", "echo", "deny");
    expect(m.tools().map((t) => t.name)).not.toContain("echo");
    expect(r.svc.registry.get("mock.echo")).toBeNull();
    expect(m.tools({ includeDenied: true }).map((t) => t.name)).toContain("echo");
    expect((await m.refresh("mock")).toolCount).toBe(10);
    await r.svc.setServerEnabled("mock", false); // disabling disconnects first
    expect(m.status("mock").state).toBe("disabled");
    expect(m.tools()).toEqual([]);
  });
});

describe("resources and prompts", () => {
  it("lists and reads text resources, describes binary ones, and bounds size", async () => {
    const r = await mcpRig({ settings: { maxResourceBytes: 1024 } });
    await r.svc.manager.connect("mock");
    const list = await r.svc.resources.list("mock");
    expect(list.map((x) => x.uri).sort()).toEqual(["mock://docs/blob", "mock://docs/readme"]);
    const [text] = await r.svc.resources.read("mock", "mock://docs/readme");
    expect(text).toMatchObject({ kind: "text", mimeType: "text/plain" });
    expect(text!.text).toContain("Resource text");
    const [bin] = await r.svc.resources.read("mock", "mock://docs/blob");
    expect(bin).toMatchObject({ kind: "binary" });
    expect(bin!.text).toBeUndefined(); // binary content is never shown
    expect(await code(r.svc.resources.read("mock", "file:///a/../../etc/passwd"))).toBe("unsafe-uri");
    await r.svc.manager.shutdown();
  });
  it("respects allowResources/allowPrompts switches", async () => {
    const r = await mcpRig({ server: { allowResources: false, allowPrompts: false } });
    await r.svc.manager.connect("mock");
    expect(await code(r.svc.resources.list("mock"))).toBe("denied");
    expect(await code(r.svc.prompts.list("mock"))).toBe("denied");
    await r.svc.manager.shutdown();
  });
  it("shows prompt arguments, validates them, and fetches only on an explicit call", async () => {
    const r = await mcpRig();
    await r.svc.manager.connect("mock");
    const p = await r.svc.prompts.show("mock", "review");
    expect(p.arguments.map((a) => a.name)).toEqual(["file"]);
    expect(await code(r.svc.prompts.get("mock", "review", {}))).toBe("invalid-input");
    expect(await code(r.svc.prompts.get("mock", "review", { file: "a", extra: "b" }))).toBe("invalid-input");
    const got = await r.svc.prompts.get("mock", "review", { file: "a.ts" });
    expect(got.messages[0]!.text).toContain("a.ts");
    expect(await code(r.svc.prompts.show("mock", "ghost"))).toBe("unknown-tool");
    await r.svc.manager.shutdown();
  });
});

describe("diagnostics", () => {
  it("doctor reports env variable NAMES, program lookup and state without values", async () => {
    const r = await mcpRig({ server: { env: { MOCK_LOG: "MOCK_LOG", K: "SOME_UNSET_VAR" } }, env: { SECRETISH: "abc" } });
    const checks = await r.svc.doctor();
    const text = JSON.stringify(checks);
    expect(text).toMatch(/SOME_UNSET_VAR \(for K\) is not set/);
    expect(text).toMatch(/program found/);
    expect(text).not.toContain("abc");
    const bad = await (await mcpRig({ server: { command: "nope-zz-prog" } })).svc.doctor();
    expect(JSON.stringify(bad)).toMatch(/not found/);
    expect(r.svc.catalogDoctor()[0]!.status).toBe("pass");
    void stdioServer;
  });
});
