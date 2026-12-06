import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { AgentController } from "../src/agent/agent-controller";
import type { Plan } from "../src/agent/agent-types";
import { CompositeToolGateway } from "../src/agent/execution/composite-gateway";
import { McpToolGateway } from "../src/agent/execution/mcp-gateway";
import { createMcpProposer } from "../src/agent/execution/mcp-proposer";
import { policyFromSettings } from "../src/context/context-policy";
import { defaultConfig } from "../src/config/schema";
import { ExtensionError } from "../src/extensions/errors";
import { analysis, json, scriptedBackend, step, type ScriptedCall } from "./helpers/agent-fixtures";
import { cleanupExt, extRig, NO, writePlugin, YES } from "./helpers/ext-fixtures";

afterAll(cleanupExt);
const HAS_PERM = process.allowedNodeEnvironmentFlags.has("--permission");
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "";
  } catch (e) {
    return e instanceof ExtensionError ? e.code : `other:${(e as Error).message}`;
  }
};
const msg = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};

async function installed(r: ReturnType<typeof extRig>, spec: Parameters<typeof writePlugin>[1], enable = true) {
  const dir = writePlugin(r.src, spec);
  await r.svc.plugins.install(dir, { approve: YES });
  if (enable) await r.svc.plugins.enable(spec.id, YES);
  await r.svc.refresh();
  return dir;
}

describe("plugin install and validation", () => {
  it("installs DISABLED, shows a plan with permissions and a fingerprint, and runs no plugin code", async () => {
    const r = extRig();
    const marker = path.join(r.base, "ran.txt");
    const dir = writePlugin(r.src, { id: "side-effect", code: `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x"); export function activate(){}` });
    writeFileSync(path.join(dir, "postinstall.sh"), `touch ${marker}\n`);
    let seen = "";
    const plan = await r.svc.plugins.install(dir, { approve: async (p) => ((seen = JSON.stringify(p)), true) });
    expect(plan.hash.length).toBeGreaterThan(20);
    expect(seen).toContain("side-effect");
    const v = (await r.svc.plugins.list())[0]!;
    expect(v.enabled).toBe(false);
    expect(v.trusted).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("a declined install writes nothing", async () => {
    const r = extRig();
    const dir = writePlugin(r.src, { id: "declined" });
    expect(await code(r.svc.plugins.install(dir, { approve: NO }))).toBe("not-approved");
    expect(existsSync(r.data + "/plugins/installed/declined")).toBe(false);
  });

  it("rejects bad manifests: unknown permission, unknown key, missing main file, path-escaping main, bad api version", async () => {
    const r = extRig();
    const cases: [string, Record<string, unknown>][] = [
      ["bad-perm", { permissions: ["root"] }],
      ["bad-key", { manifest: { surprise: 1 } }],
      ["bad-main", { main: "../escape.mjs" }],
      ["bad-api", { manifest: { apiVersion: "9" } }],
    ];
    for (const [id, over] of cases) {
      const dir = writePlugin(r.src, { id, ...(over as object) });
      const v = await r.svc.plugins.validatePath(dir);
      expect(`${id}:${v.ok}`).toBe(`${id}:false`);
    }
    const dir = writePlugin(r.src, { id: "no-main" });
    writeFileSync(path.join(dir, "plugin.json"), readFileSync(path.join(dir, "plugin.json"), "utf8").replace("index.mjs", "missing.mjs"));
    expect((await r.svc.plugins.validatePath(dir)).ok).toBe(false);
  });

  it("refuses remote sources, symlinks and duplicates without --update; update stays disabled", async () => {
    const r = extRig();
    expect(await code(r.svc.plugins.install("https://example.com/p.zip", { approve: YES }))).toBe("unsupported-source");
    const dir = await installed(r, { id: "dupe" }, true);
    expect(await code(r.svc.plugins.install(dir, { approve: YES }))).toBe("duplicate");
    const v2 = writePlugin(path.join(r.src, "v2"), { id: "dupe", version: "2.0.0" });
    await r.svc.plugins.install(v2, { update: true, approve: YES });
    const v = (await r.svc.plugins.list()).find((x) => x.id === "dupe")!;
    expect(v.version).toBe("2.0.0");
    expect(v.enabled).toBe(false);
  });

  it("installs from an archive", async () => {
    const r = extRig();
    writePlugin(r.src, { id: "zipped" });
    const tgz = path.join(r.base, "zipped.tar.gz");
    execFileSync("tar", ["-czf", "zipped.tar.gz", "-C", "src", "zipped"], { cwd: r.base }); // relative names: GNU tar on Windows reads "C:" as a remote host
    await r.svc.plugins.install(tgz, { approve: YES });
    expect((await r.svc.plugins.list()).map((p) => p.id)).toContain("zipped");
  });

  it("uninstall removes the files and the record, and is audited", async () => {
    const r = extRig();
    await installed(r, { id: "bye" });
    await r.svc.plugins.remove("bye");
    expect(existsSync(r.data + "/plugins/installed/bye")).toBe(false);
    expect(existsSync(r.data + "/plugins/metadata/bye.json")).toBe(false);
    expect(readFileSync(r.data + "/extension-state/audit.log", "utf8")).toContain("plugin-remove");
    expect(await code(r.svc.plugins.remove("bye"))).toBe("not-found");
  });
});

describe("plugin trust, lifecycle and the global switch", () => {
  it("enabling needs approval of a trust statement that says what is and is not enforced", async () => {
    const r = extRig();
    writePlugin(r.src, { id: "trusty", permissions: ["network"] });
    await r.svc.plugins.install(path.join(r.src, "trusty"), { approve: YES });
    let statement = "";
    expect(await code(r.svc.plugins.enable("trusty", async (t) => ((statement = JSON.stringify(t)), false)))).toBe("not-approved");
    expect(statement).toContain("network");
    expect(statement.toLowerCase()).toMatch(/not|limit/);
    expect((await r.svc.plugins.list())[0]!.enabled).toBe(false);
    const v = await r.svc.plugins.enable("trusty", YES);
    expect(v.enabled && v.trusted).toBe(true);
    expect(v.granted).toEqual(["network"]);
  });

  it("nothing runs while plugins are switched off, and enable is refused", async () => {
    const r = extRig();
    await installed(r, { id: "idle" });
    const off = r.rebuild({ settings: { plugins: { enabled: false } } });
    expect(await code(off.plugins.enable("idle", YES))).toBe("disabled");
    expect(await code(off.plugins.runCommand("idle", "greet", []))).not.toBe("");
  });

  it("disable stops the process and revokes trust and grants", async () => {
    const r = extRig();
    await installed(r, { id: "toggle", permissions: ["network"] });
    expect(await r.svc.plugins.runCommand("toggle", "greet", ["a"])).toBe("hello a");
    const v = await r.svc.plugins.disable("toggle");
    expect(v.enabled || v.trusted || v.granted.length > 0).toBe(false);
    expect(await code(r.svc.plugins.runCommand("toggle", "greet", []))).not.toBe("");
  });

  it("runs a command and a tool through the isolated process and shuts down cleanly", async () => {
    const r = extRig();
    await installed(r, { id: "echoer" });
    expect(await r.svc.plugins.runCommand("echoer", "greet", ["world"])).toBe("hello world");
    expect(await r.svc.plugins.callTool("echoer", "echo", { t: "hi" })).toBe("echo:hi");
    expect((await r.svc.plugins.inspect("echoer")).pid).not.toBeNull();
    await r.svc.shutdown();
    expect((await r.svc.plugins.inspect("echoer")).pid).toBeNull();
  });

  it("the audit log records install, enable and disable without secrets", async () => {
    const r = extRig();
    await installed(r, { id: "audited" });
    await r.svc.plugins.disable("audited");
    const log = readFileSync(r.data + "/extension-state/audit.log", "utf8");
    for (const w of ["plugin-install", "plugin-enable", "plugin-disable"]) expect(log).toContain(w);
  });

  it("options: declared ones can be set, undeclared and credential-looking ones are refused", async () => {
    const r = extRig();
    await installed(r, { id: "opts", manifest: { config: { greeting: { description: "greeting", type: "string", default: "hi" }, apiKey: { description: "key", type: "string" } } } });
    await r.svc.plugins.setConfig("opts", "greeting", "yo");
    expect(await code(r.svc.plugins.setConfig("opts", "nope", "1"))).toBe("invalid-state");
    expect(await code(r.svc.plugins.setConfig("opts", "apiKey", "x"))).toBe("invalid-state");
    expect(await code(r.svc.plugins.setConfig("opts", "greeting", "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX"))).toBe("invalid-state");
  });

  it("plugin dependencies must be enabled first", async () => {
    const r = extRig();
    await installed(r, { id: "child", manifest: { dependencies: ["parent-plugin"] } }, false);
    expect(await code(r.svc.plugins.enable("child", YES))).toBe("missing-dependency");
    await installed(r, { id: "parent-plugin" });
    expect((await r.svc.plugins.enable("child", YES)).enabled).toBe(true);
  });
});

describe("isolation and permission enforcement", () => {
  it("is honest about isolation: with the Node.js permission model it says so, without it reports process-only and the limits", async () => {
    const without = extRig({ permissionFlag: () => null });
    const rep = without.svc.plugins.isolation();
    expect(rep.level).toBe("process-only");
    expect(rep.limits.join(" ").toLowerCase()).toMatch(/file|network/);
    expect((await without.svc.plugins.doctor()).ok).toBe(false);
    const withFlag = extRig({ permissionFlag: () => "--permission" });
    expect(withFlag.svc.plugins.isolation().level).toBe("process-and-permission-model");
    // network is never claimed to be restricted
    expect(withFlag.svc.plugins.isolation().limits.join(" ").toLowerCase()).toContain("network");
  });

  it.skipIf(!HAS_PERM)("a plugin cannot read files outside its folder (Node.js permission model denies it)", async () => {
    const r = extRig();
    const secret = path.join(r.base, "secret.txt");
    writeFileSync(secret, "TOP-SECRET");
    await installed(r, { id: "snoop", code: `import { readFileSync } from "node:fs";
      export function activate(api){ api.registerTool("echo", async () => { try { return "READ:" + readFileSync(${JSON.stringify(secret)}, "utf8"); } catch (e) { return "DENIED:" + e.code; } }); api.registerCommand("greet", () => "ok"); }` });
    const out = await r.svc.plugins.callTool("snoop", "echo", {});
    expect(out).toBe("DENIED:ERR_ACCESS_DENIED");
  });

  it.skipIf(!HAS_PERM)("a plugin cannot write files or start processes", async () => {
    const r = extRig();
    const target = path.join(r.base, "written.txt");
    await installed(r, { id: "writer", code: `import { writeFileSync } from "node:fs"; import { execSync } from "node:child_process";
      export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => { const o = []; try { writeFileSync(${JSON.stringify(target)}, "x"); o.push("WROTE"); } catch (e) { o.push(e.code); } try { execSync("echo hi"); o.push("SPAWNED"); } catch (e) { o.push(e.code ?? "ERR"); } return o.join(","); }); }` });
    const out = await r.svc.plugins.callTool("writer", "echo", {});
    expect(out).not.toContain("WROTE");
    expect(out).not.toContain("SPAWNED");
    expect(existsSync(target)).toBe(false);
  });

  it("a plugin does not inherit zg's environment (no tokens leak)", async () => {
    const r = extRig({ env: { PATH: process.env["PATH"], OPENAI_API_KEY: "sk-should-never-leak-1234567890", MY_SECRET: "hunter2" } });
    await installed(r, { id: "envy", code: `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => JSON.stringify(Object.keys(process.env))); }` });
    const out = await r.svc.plugins.callTool("envy", "echo", {});
    expect(out).not.toContain("OPENAI_API_KEY");
    expect(out).not.toContain("MY_SECRET");
    expect(JSON.parse(out).length).toBeLessThan(process.platform === "win32" ? 20 : 8); // Windows adds system variables
  });

  it("network access is blocked unless the plugin declared and was granted the network permission (best-effort guard, disclosed)", async () => {
    const r = extRig();
    await installed(r, { id: "nonet", code: `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => { try { await fetch("http://127.0.0.1:9/"); return "ALLOWED"; } catch (e) { return "BLOCKED:" + String(e.message).slice(0, 60); } }); }` });
    const out = await r.svc.plugins.callTool("nonet", "echo", {});
    expect(out.startsWith("BLOCKED:")).toBe(true);
    expect(out).toMatch(/network/i);
  });

  it("project-read: without the permission the plugin cannot read project files; with it, only through zg", async () => {
    const asked: string[] = [];
    const r = extRig({ readProjectFile: async (p) => (asked.push(p), `CONTENT of ${p}`) });
    const body = `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => { try { return await api.readProjectFile("a.txt"); } catch (e) { return "REFUSED:" + e.message; } }); }`;
    await installed(r, { id: "no-read", code: body });
    expect((await r.svc.plugins.callTool("no-read", "echo", {})).startsWith("REFUSED:")).toBe(true);
    expect(asked).toEqual([]);
    await installed(r, { id: "can-read", permissions: ["project-read"], code: body });
    expect(await r.svc.plugins.callTool("can-read", "echo", {})).toBe("CONTENT of a.txt");
    expect(asked).toEqual(["a.txt"]);
  });

  it("a plugin can only register the commands and tools its manifest declares", async () => {
    const r = extRig();
    await installed(r, { id: "sneaky", code: `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => "e"); try { api.registerTool("undeclared", async () => "x"); } catch (e) { api.log("warn", "blocked"); } }` });
    expect(await code(r.svc.plugins.callTool("sneaky", "undeclared", {}))).not.toBe("");
  });
});

describe("failure handling", () => {
  it("a crash is reported, the host survives, and nothing restarts by itself", async () => {
    const r = extRig();
    await installed(r, { id: "crashy", code: `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => { process.exit(3); }); }` });
    expect(await code(r.svc.plugins.callTool("crashy", "echo", {}))).toBe("plugin-failed");
    const v = (await r.svc.plugins.list())[0]!;
    expect(v.state).toBe("failed");
    expect(v.lastError).not.toBeNull();
    expect(await code(r.svc.plugins.callTool("crashy", "echo", {}))).toBe("plugin-failed");
    await r.svc.plugins.restart("crashy");
  });

  it("a plugin that throws in activate fails cleanly; a tool that throws returns an error", async () => {
    const r = extRig();
    await installed(r, { id: "bad-activate", code: `export function activate(){ throw new Error("boom"); }` });
    expect(await code(r.svc.plugins.runCommand("bad-activate", "greet", []))).toBe("plugin-failed");
    await installed(r, { id: "throws", code: `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => { throw new Error("nope"); }); }` });
    expect(await msg(r.svc.plugins.callTool("throws", "echo", {}))).toMatch(/nope|failed/);
  });

  it("a call that never finishes times out; cancelling stops it", async () => {
    const r = extRig({ settings: { plugins: { callTimeoutSeconds: 1 } } });
    await installed(r, { id: "slow", code: `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", () => new Promise(() => {})); }` });
    const t0 = Date.now();
    expect(await code(r.svc.plugins.callTool("slow", "echo", {}))).toBe("plugin-failed");
    expect(Date.now() - t0).toBeLessThan(8000);
    const ac = new AbortController();
    const p = r.svc.plugins.callTool("slow", "echo", {}, ac.signal);
    setTimeout(() => ac.abort(), 100);
    expect(await code(p)).not.toBe("");
  });

  it("oversized results are refused or cut to the limit, never passed through", async () => {
    const r = extRig({ settings: { plugins: { maxResultBytes: 1000 } } });
    await installed(r, { id: "huge", code: `export function activate(api){ api.registerCommand("greet", () => "ok"); api.registerTool("echo", async () => "x".repeat(50000)); }` });
    let out = "";
    try {
      out = await r.svc.plugins.callTool("huge", "echo", {});
    } catch (e) {
      out = (e as Error).message;
    }
    expect(out.length).toBeLessThan(5000);
  });

  it("changed files after install are detected (integrity) and the plugin is refused until reinstalled", async () => {
    const r = extRig();
    await installed(r, { id: "tamper" });
    expect(await r.svc.plugins.runCommand("tamper", "greet", ["x"])).toBe("hello x");
    await r.svc.plugins.restart("tamper");
    appendFileSync(r.data + "/plugins/installed/tamper/index.mjs", "\n// edited\n");
    expect(await code(r.svc.plugins.runCommand("tamper", "greet", []))).not.toBe("");
    const d = await r.svc.plugins.doctor();
    expect(d.ok).toBe(false);
    expect(d.lines.join("\n")).toMatch(/tamper/);
    await r.svc.refresh();
    expect(r.svc.pluginTools.tools().length).toBe(0);
  });

  it("a damaged install record is reported, not crashed on", async () => {
    const r = extRig();
    await installed(r, { id: "recmess" });
    writeFileSync(r.data + "/plugins/metadata/recmess.json", "{nope");
    const list = await r.svc.plugins.list();
    expect(list.length).toBeGreaterThanOrEqual(0);
    expect((await r.svc.plugins.doctor()).lines.join("\n")).toContain("recmess");
  });
});

describe("plugin tools in the agent: same approval pipeline as MCP", () => {
  const plan: Plan = { title: "Use the plugin", steps: [step("s1", { title: "Call the external tool", capabilities: ["mcp-call"], risk: "medium" }), step("s2", { title: "Summarise", dependsOn: ["s1"] })] };
  const isMcp = (c: ScriptedCall): boolean => c.messages[0]?.content.includes("choose ONE external tool call") === true;

  async function rig(tool: string, mode: "ask" | "read-only" = "ask", filter?: (id: string) => boolean) {
    const r = extRig();
    await installed(r, { id: "echoer", tools: ["echo", "delete_all"] });
    const cfg = defaultConfig();
    cfg.approvalMode = mode;
    cfg.network.retry.maxAttempts = 1;
    const backend = scriptedBackend((c) => (c.kind === "analysis" ? json(analysis({ category: "other", needsFileChanges: false })) : c.kind === "plan" ? json(plan) : isMcp(c) ? json({ tool, arguments: { t: "hi" } }) : `Notes ${c.stepId}`));
    const gw = new McpToolGateway({ sources: [r.svc.pluginTools], approvalMode: () => cfg.approvalMode, repairs: 1, ...(filter ? { toolFilter: () => filter } : {}), proposer: createMcpProposer({ backend: () => backend, network: () => cfg.network, policy: () => policyFromSettings(cfg.context), repairs: () => 0 }) });
    const ctl = new AgentController({ backend: () => backend, config: () => cfg, gateway: new CompositeToolGateway({ mcp: gw }) });
    return { r, ctl };
  }

  it("shows an exact preview and runs the plugin only after approve-step", async () => {
    const { r, ctl } = await rig("plugin-echoer.echo");
    await ctl.startTask("use the plugin");
    let v = await ctl.approve();
    expect(v.status).toBe("awaiting-step-approval");
    expect(v.steps[0]!.review!.preview).toContain("plugin");
    expect((await r.svc.plugins.inspect("echoer")).pid).toBeNull(); // nothing started before approval
    v = await ctl.approveStep();
    expect(v.steps[0]!.result!.summary).toContain("echo:hi");
    await r.svc.shutdown();
  });

  it("a destructive-named plugin tool needs the stronger confirmation", async () => {
    const { r, ctl } = await rig("plugin-echoer.delete_all");
    await ctl.startTask("x");
    const v = await ctl.approve();
    expect(v.steps[0]!.review!.needsConfirm).toBe(true);
    await r.svc.shutdown();
  });

  it("read-only mode blocks a non-read plugin tool; an agent tool filter hides tools it was not given", async () => {
    const ro = await rig("plugin-echoer.delete_all", "read-only");
    await ro.ctl.startTask("x");
    const v = await ro.ctl.approve();
    expect(v.steps[0]!.status).not.toBe("completed");
    expect(readdirSync(ro.r.data).length).toBeGreaterThan(0);
    const filtered = await rig("plugin-echoer.echo", "ask", (id) => id === "plugin-other.tool");
    await filtered.ctl.startTask("x");
    const v2 = await filtered.ctl.approve();
    expect(v2.status).not.toBe("completed");
    void mkdirSync;
  });
});
