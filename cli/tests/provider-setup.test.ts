import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createContext } from "../src/cli/context";
import { hydrateCredentials } from "../src/cli/credentials";
import { buildProgram } from "../src/cli/program";
import { detectHost } from "../src/platform/detect";
import type { KeyStore } from "../src/providers/keystore";
import type { FetchLike } from "../src/providers/types";
import { PROVIDERS } from "../src/providers/registry";
import { fakeFetch, json } from "./helpers/fake-fetch";

const SECRET = "sk-live-zzzzzzzzzzzzzzzzzzzz1234";
let dir: string;
let out: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "zg-setup-"));
  out = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
const text = () => out.join("\n");

function memoryStore(): KeyStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { id: "secret-service", label: "the test store", data, get: async (a) => data.get(a) ?? null, set: async (a, k) => void data.set(a, k), remove: async (a) => void data.delete(a) };
}

function make(opts: { input: string; env?: Record<string, string>; fetch: FetchLike; store?: KeyStore | null }) {
  const base = detectHost();
  const platform = { ...base, terminal: { ...base.terminal, colorLevel: 0 as const } };
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
  input.end(opts.input);
  const output = Object.assign(new Writable({ write(c, _e, cb) { out.push(c.toString()); cb(); } }), { isTTY: true });
  const store = opts.store === undefined ? null : opts.store;
  const ctx = createContext({ platform, configDir: path.join(dir, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input, output }, env: opts.env ?? {}, fetch: opts.fetch, keyStore: async () => store });
  return { ctx, program: buildProgram(ctx) };
}
const cfg = async () => JSON.parse(await readFile(path.join(dir, "cfg", "config.json"), "utf8"));
const good = () => fakeFetch(() => json({ data: [{ id: "model-a" }, { id: "model-b" }] }));

describe("provider list", () => {
  it("offers the seven providers", () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(["openrouter", "groq", "openai", "anthropic", "gemini", "ollama", "openai-compatible"]);
  });
  it("OpenRouter and Groq are fixed to their own HTTPS endpoints and own variables", async () => {
    for (const [id, host, env] of [["openrouter", "https://openrouter.ai/", "OPENROUTER_API_KEY"], ["groq", "https://api.groq.com/", "GROQ_API_KEY"]] as const) {
      const p = PROVIDERS.find((x) => x.id === id)!;
      const config = { defaultProvider: id, defaultModel: "m" } as never;
      expect(p.credentialSpec(config).envVars).toEqual([env]);
      const f = fakeFetch(() => json({ data: [{ id: "m" }] }));
      const b = p.createBackend({ config, env: { [env]: SECRET, OPENAI_BASE_URL: "https://evil.example" }, fetch: f.fetch });
      expect(b.id).toBe(id);
      await b.listModels();
      expect(f.calls[0]!.url.startsWith(host)).toBe(true);
    }
  });
});

describe("zg provider setup", () => {
  it("checks the key, saves it in the key store, picks a model and saves the choice", async () => {
    const f = good();
    const store = memoryStore();
    const { program, ctx } = make({ input: `3\n${SECRET}\n2\n`, fetch: f.fetch, store });
    await program.parseAsync(["node", "zg", "provider", "setup"]);
    expect(store.data.get("openai")).toBe(SECRET);
    expect(f.calls.length).toBeGreaterThan(0);
    expect(f.calls[0]!.headers["authorization"]).toBe(`Bearer ${SECRET}`);
    expect(await cfg()).toMatchObject({ defaultProvider: "openai", defaultModel: "model-b" });
    expect(text().includes(SECRET)).toBe(false);
    expect((await readFile(path.join(dir, "cfg", "config.json"), "utf8")).includes(SECRET)).toBe(false);
    expect(ctx.savedKeyVars.has("OPENAI_API_KEY")).toBe(true);
  });
  it("does NOT save a key the provider rejects", async () => {
    const f = fakeFetch(() => json({ error: { message: "bad key" } }, 401));
    const store = memoryStore();
    const { program } = make({ input: `3\n${SECRET}\nn\n`, fetch: f.fetch, store });
    await program.parseAsync(["node", "zg", "provider", "setup"]);
    expect(store.data.size).toBe(0);
    expect(text()).toContain("not accepted");
    expect(text().includes(SECRET)).toBe(false);
  });
  it("rejects a malformed key without any request", async () => {
    const f = good();
    const { program } = make({ input: `3\nhas a space\n\n`, fetch: f.fetch, store: memoryStore() });
    await program.parseAsync(["node", "zg", "provider", "setup"]);
    expect(f.calls.length).toBe(0);
    expect(text()).toContain("does not look like an API key");
  });
  it("without a key store (Termux) the key is used for this run only and never written", async () => {
    const f = good();
    const { program } = make({ input: `3\n${SECRET}\ny\n1\n`, fetch: f.fetch, store: null });
    await program.parseAsync(["node", "zg", "provider", "setup"]);
    expect(text()).toContain("no secure key store");
    expect(text()).toContain("for this run only");
    expect(await cfg()).toMatchObject({ defaultProvider: "openai" });
    const files = await readFile(path.join(dir, "cfg", "config.json"), "utf8");
    expect(files.includes(SECRET)).toBe(false);
  });
  it("a key already in the environment is offered, not asked for again", async () => {
    const f = good();
    const store = memoryStore();
    const { program } = make({ input: `3\n\n1\n`, env: { OPENAI_API_KEY: SECRET }, fetch: f.fetch, store });
    await program.parseAsync(["node", "zg", "provider", "setup"]);
    expect(store.data.size).toBe(0);
    expect(await cfg()).toMatchObject({ defaultProvider: "openai", defaultModel: "model-a" });
  });
  it("blank choice cancels and writes nothing", async () => {
    const { program } = make({ input: "\n", fetch: good().fetch, store: memoryStore() });
    await program.parseAsync(["node", "zg", "provider", "setup"]);
    expect(text()).toContain("Cancelled");
    await expect(readFile(path.join(dir, "cfg", "config.json"), "utf8")).rejects.toThrow();
  });
});

describe("zg auth", () => {
  it("set saves, status shows 'saved' without the value, remove deletes", async () => {
    const store = memoryStore();
    const a = make({ input: `${SECRET}\n`, fetch: good().fetch, store });
    await a.program.parseAsync(["node", "zg", "auth", "set", "groq"]);
    expect(store.data.get("groq")).toBe(SECRET);
    out.length = 0;
    const b = make({ input: "", fetch: good().fetch, store });
    await b.program.parseAsync(["node", "zg", "auth", "status"]);
    expect(text()).toContain("saved with zg auth set (value hidden)");
    expect(text().includes(SECRET)).toBe(false);
    out.length = 0;
    const c = make({ input: "", fetch: good().fetch, store });
    await c.program.parseAsync(["node", "zg", "auth", "remove", "groq"]);
    expect(store.data.has("groq")).toBe(false);
  });
  it("set refuses to run without a terminal (keys are never read from arguments)", async () => {
    const base = detectHost();
    const input = new PassThrough();
    input.end("");
    const ctx = createContext({ platform: base, configDir: path.join(dir, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input, output: new Writable({ write(_c, _e, cb) { cb(); } }) }, env: {}, fetch: good().fetch });
    let msg = "";
    try {
      await buildProgram(ctx).parseAsync(["node", "zg", "auth", "set", "openai"]);
    } catch (e) {
      msg = e instanceof Error ? e.message : "";
    }
    expect(msg).toContain("interactive terminal");
  });
});

describe("hydrateCredentials", () => {
  it("fills saved keys, but an environment variable always wins, and child-process env stays clean", async () => {
    const store = memoryStore();
    const a = make({ input: `${SECRET}\n`, fetch: good().fetch, store });
    await a.program.parseAsync(["node", "zg", "auth", "set", "openai"]);
    const b = make({ input: "", fetch: good().fetch, store });
    await hydrateCredentials(b.ctx);
    expect(b.ctx.credentialEnv["OPENAI_API_KEY"]).toBe(SECRET);
    expect(b.ctx.env["OPENAI_API_KEY"]).toBeUndefined();
    const c = make({ input: "", env: { OPENAI_API_KEY: "from-env-123456" }, fetch: good().fetch, store });
    await hydrateCredentials(c.ctx);
    expect(c.ctx.credentialEnv["OPENAI_API_KEY"]).toBe("from-env-123456");
    expect(c.ctx.savedKeyVars.size).toBe(0);
  });
});
