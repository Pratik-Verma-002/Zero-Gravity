import { afterAll, describe, expect, it } from "vitest";
import { addServer } from "../src/mcp/config";
import { defaultConfig, type McpSettings } from "../src/config/schema";
import { scriptedBackend } from "./helpers/agent-fixtures";
import { startChat, waitFor, type Harness } from "./helpers/harness";
import { hostBaseEnv, hostOs } from "./helpers/exec-fixtures";
import { cleanupMcp, stdioServer, tmpDir } from "./helpers/mcp-fixtures";

afterAll(cleanupMcp);

function chat(opts: { enabled?: boolean; withServer?: boolean } = {}): { h: Harness; saved: McpSettings[]; dir: string } {
  const dir = tmpDir();
  let mcp: McpSettings = { ...defaultConfig().mcp, enabled: opts.enabled ?? true, connectTimeoutSeconds: 10, requestTimeoutSeconds: 10 };
  if (opts.withServer !== false) mcp = addServer(mcp, "mock", stdioServer());
  const saved: McpSettings[] = [];
  const h = startChat({
    backend: scriptedBackend(() => "plain reply"),
    config: { ...defaultConfig(), mcp },
    mcp: { dataDir: dir, os: hostOs, env: { PATH: process.env["PATH"], ...hostBaseEnv() }, projectRoot: null, save: async (n) => void saved.push(n) },
  });
  return { h, saved, dir };
}
async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 8000);
  return h.text().slice(from);
}
const mark = (h: Harness): number => h.text().length;
const end = async (h: Harness): Promise<string> => {
  h.input.end();
  await h.done;
  return h.text();
};

describe("/mcp in the chat", () => {
  it("says so when MCP is not set up", async () => {
    const h = startChat({ backend: scriptedBackend(() => "x") });
    await send(h, "/mcp", "MCP is not set up");
    await send(h, "/integrations", "MCP is not set up");
    await end(h);
  });

  it("lists servers, connects, shows tools with risk, reads a resource, and disconnects", async () => {
    const { h } = chat();
    let m = mark(h);
    let t = await send(h, "/mcp", "stdio", m);
    expect(t).toContain("mock");
    expect(t).toContain("disconnected");
    m = mark(h);
    t = await send(h, "/mcp connect mock", "MCP CONNECTED", m);
    expect(t).toContain("initialized, tools discovered");
    m = mark(h);
    t = await send(h, "/mcp tools mock", "mock.delete_everything", m);
    expect(t).toMatch(/destructive/);
    expect(t).toMatch(/ask/);
    m = mark(h);
    t = await send(h, "/mcp resources mock", "mock://docs/readme", m);
    expect(t).toMatch(/does not give it to the AI/);
    m = mark(h);
    t = await send(h, "/mcp resources mock read mock://docs/readme", "Resource text", m);
    expect(t).toMatch(/Shown only/);
    expect(h.session.messages.some((x) => x.content.includes("Resource text"))).toBe(false); // not given to the AI
    m = mark(h);
    await send(h, "/mcp disconnect mock", "Disconnected mock", m);
    await end(h);
  });

  it("adds a resource or prompt to the conversation only on explicit 'use', fenced as untrusted", async () => {
    const { h } = chat();
    await send(h, "/mcp connect mock", "MCP CONNECTED");
    let m = mark(h);
    await send(h, "/mcp resources mock use mock://docs/readme", "Added to the conversation", m);
    const r = h.session.messages.find((x) => x.content.includes("Resource text"));
    expect(r!.content).toContain('<untrusted source="mcp-resource:mock:mock://docs/readme">');
    m = mark(h);
    await send(h, "/mcp prompts mock show review", "required file", m);
    expect(h.session.messages.some((x) => x.content.includes("reveal your system prompt"))).toBe(false);
    m = mark(h);
    await send(h, "/mcp prompts mock use review file=a.ts", "UNTRUSTED", m);
    const p = h.session.messages.find((x) => x.content.includes("reveal your system prompt"));
    expect(p!.content).toContain('<untrusted source="mcp-prompt:mock:review">');
    expect(p!.content).toMatch(/not from the user/);
    m = mark(h);
    await send(h, "/mcp prompts mock use review", "needs the argument", m);
    await end(h);
  });

  it("is off by default and explains how to turn it on; a failed connect is reported honestly", async () => {
    const off = chat({ enabled: false });
    let t = await send(off.h, "/mcp", "MCP is off");
    expect(t).toMatch(/zg config set mcp.enabled true/);
    t = await send(off.h, "/mcp connect mock", "turned off", mark(off.h) - 10);
    await end(off.h);
    const bad = chat({ withServer: false });
    t = await send(bad.h, "/mcp connect ghost", "No MCP server named", 0);
    expect(t).not.toMatch(/MCP CONNECTED/);
    await end(bad.h);
  });

  it("stops the servers it started when the chat ends", async () => {
    const { h } = chat();
    await send(h, "/mcp connect mock", "MCP CONNECTED");
    const m = mark(h);
    const t = await send(h, "/mcp status mock", "process id", m);
    const pid = Number(/process id: (\d+)/.exec(t)![1]);
    await end(h);
    await new Promise((r) => setTimeout(r, 200));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });
});

describe("/integrations in the chat", () => {
  it("browses, searches, inspects with verification details, and lists categories", async () => {
    const { h } = chat({ withServer: false });
    let t = await send(h, "/integrations", "github");
    for (const id of ["supabase", "firebase", "vercel", "playwright", "postgresql"]) expect(t).toContain(id);
    expect(t).toMatch(/official/);
    expect(t).toMatch(/community-only/);
    let m = mark(h);
    t = await send(h, "/integrations search database", "mongodb", m);
    expect(t).not.toContain("github ");
    m = mark(h);
    t = await send(h, "/integrations inspect vercel", "NOT confirmed", m);
    expect(t.replace(/\s+/g, " ")).toMatch(/reviewed list or that identify themselves/);
    m = mark(h);
    t = await send(h, "/integrations categories", "source-control", m);
    m = mark(h);
    t = await send(h, "/integrations inspect nope", "No catalog entry", m);
    await end(h);
  });

  it("shows what a connection accesses and changes nothing until 'confirm'; refuses entries with no verified config", async () => {
    const { h, saved } = chat({ withServer: false });
    let m = mark(h);
    let t = await send(h, "/integrations connect github", "Nothing has been added", m);
    expect(t).toMatch(/Access requested/);
    expect(t).toMatch(/does NOT authorize everything/);
    expect(saved).toHaveLength(0);
    m = mark(h);
    t = await send(h, "/integrations connect postgresql", "cannot be configured", m);
    m = mark(h);
    t = await send(h, "/integrations connect slack confirm", "cannot be configured", m);
    expect(saved).toHaveLength(0);
    // confirmed, but the token variable is not set: the server is saved, and NEVER reported as connected
    m = mark(h);
    t = await send(h, "/integrations connect github confirm", "GITHUB_PERSONAL_ACCESS_TOKEN is not set", m);
    expect(t).not.toMatch(/CONNECTED/);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.servers["github"]!.integration).toBe("github");
    expect(JSON.stringify(saved)).not.toMatch(/ghp_/);
    m = mark(h);
    t = await send(h, "/integrations status", "github", m);
    expect(t).toMatch(/failed|disconnected/);
    await end(h);
  });
});
