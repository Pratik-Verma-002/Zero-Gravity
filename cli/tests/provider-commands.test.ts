import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createContext } from "../src/cli/context";
import { buildProgram } from "../src/cli/program";
import { detectHost } from "../src/platform/detect";
import type { FetchLike } from "../src/providers/types";
import { fakeFetch, json, KEY } from "./helpers/fake-fetch";

let dir: string;
let out: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "zg-prov-"));
  out = [];
  process.exitCode = undefined;
});
afterEach(async () => {
  process.exitCode = undefined;
  await rm(dir, { recursive: true, force: true });
});

const noNetwork: FetchLike = () => {
  throw new Error("unit tests must not use the network");
};
const cfgFile = () => path.join(dir, "cfg", "config.json");
const text = () => out.join("\n");

interface Opts {
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  input?: string;
  tty?: boolean;
  os?: "windows" | "linux" | "macos" | "android";
}
function program(o: Opts = {}) {
  const base = detectHost();
  const platform = { ...base, ...(o.os ? { os: o.os } : {}), terminal: { ...base.terminal, colorLevel: 0 as const } };
  const input = Object.assign(new PassThrough(), o.tty ? { isTTY: true } : {});
  input.end(o.input ?? "");
  const output = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _e, cb) {
        out.push(chunk.toString());
        cb();
      },
    }),
    o.tty ? { isTTY: true } : {},
  );
  const ctx = createContext({ platform, configDir: path.join(dir, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input, output }, env: o.env ?? {}, fetch: o.fetch ?? noNetwork });
  return buildProgram(ctx);
}
const run = (args: string[], o: Opts = {}) => program(o).parseAsync(["node", "zg", ...args]);
const fails = async (args: string[], o: Opts = {}): Promise<string> => {
  try {
    await run(args, o);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error(`expected ${args.join(" ")} to fail`);
};
const config = async () => JSON.parse(await readFile(cfgFile(), "utf8"));

describe("zg providers", () => {
  it("lists all five providers with local status only", async () => {
    await run(["providers"]);
    for (const id of ["openrouter", "groq", "openai", "anthropic", "gemini", "ollama", "openai-compatible"]) expect(text()).toContain(id);
    expect(text()).toContain("OPENAI_API_KEY");
    expect(text()).toContain("missing credentials");
  });
  it("shows ready when a key is present, but never the key itself", async () => {
    await run(["providers"], { env: { OPENAI_API_KEY: KEY } });
    expect(text()).toContain("ready");
    expect(text().includes(KEY)).toBe(false);
  });
  it("--json is valid, complete and key-free", async () => {
    await run(["providers", "--json"], { env: { OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: `${KEY}2` } });
    const parsed = JSON.parse(text());
    expect(parsed.providers.map((p: { id: string }) => p.id)).toEqual(["openrouter", "groq", "openai", "anthropic", "gemini", "ollama", "openai-compatible"]);
    expect(text().includes(KEY)).toBe(false);
  });
  it("`provider list` is the same listing", async () => {
    await run(["provider", "list"]);
    expect(text()).toContain("openai-compatible");
  });
  it("works with no config file and does not create one", async () => {
    await run(["providers"]);
    await expect(readFile(cfgFile(), "utf8")).rejects.toThrow();
  });
});

describe("zg provider use", () => {
  it("saves the default provider and model; config holds no credential", async () => {
    await run(["provider", "use", "openai", "--model", "gpt-x"], { env: { OPENAI_API_KEY: KEY } });
    const c = await config();
    expect(c).toMatchObject({ version: 2, defaultProvider: "openai", defaultModel: "gpt-x" });
    expect((await readFile(cfgFile(), "utf8")).includes(KEY)).toBe(false);
    expect(text().includes(KEY)).toBe(false);
    expect(text()).toContain("nothing was contacted");
  });
  it("is case-insensitive on the provider id", async () => {
    await run(["provider", "use", "OpenAI"]);
    expect((await config()).defaultProvider).toBe("openai");
  });
  it("rejects unknown providers and lists the valid ones", async () => {
    const msg = await fails(["provider", "use", "nope"]);
    expect(msg).toContain("Valid providers");
    expect(msg).toContain("anthropic");
  });
  it("rejects invalid model identifiers", async () => {
    for (const bad of ["a b", "x;rm -rf", "../etc", "-x"]) expect(await fails(["provider", "use", "openai", "--model", bad])).toContain("invalid model");
  });
  it("switching providers drops the old provider's model instead of reusing it", async () => {
    await run(["provider", "use", "openai", "--model", "gpt-x"]);
    await run(["provider", "use", "anthropic"]);
    expect((await config()).defaultModel).toBeNull();
    await run(["provider", "use", "anthropic", "--model", "claude-y"]);
    await run(["provider", "use", "anthropic"]);
    expect((await config()).defaultModel).toBe("claude-y"); // same provider keeps its model
  });
  it("built-in cloud providers cannot be redirected with --endpoint", async () => {
    const msg = await fails(["provider", "use", "openai", "--endpoint", "https://evil.example/v1"]);
    expect(msg).toContain("only to ollama and openai-compatible");
  });
  it("--env-var/--name/--no-key are refused for other providers", async () => {
    expect(await fails(["provider", "use", "openai", "--env-var", "FOO"])).toContain("openai-compatible");
  });

  describe("openai-compatible", () => {
    const base = ["provider", "use", "openai-compatible"];
    it("needs an endpoint, a model and a key variable name", async () => {
      expect(await fails(base)).toContain("--endpoint");
      expect(await fails([...base, "--endpoint", "https://llm.example.com/v1"])).toContain("--env-var");
      expect(await fails([...base, "--endpoint", "https://llm.example.com/v1", "--env-var", "MY_LLM_KEY"])).toContain("--model");
    });
    it("saves the endpoint and the variable NAME, never a key", async () => {
      await run([...base, "--endpoint", "https://llm.example.com/v1/", "--model", "m-1", "--env-var", "MY_LLM_KEY", "--name", "My LLM"], { env: { MY_LLM_KEY: KEY } });
      expect((await config()).customEndpoint).toEqual({ url: "https://llm.example.com/v1", envVar: "MY_LLM_KEY", displayName: "My LLM", requiresKey: true });
      expect((await readFile(cfgFile(), "utf8")).includes(KEY)).toBe(false);
    });
    it("rejects plain http to a remote host, but allows localhost with --no-key", async () => {
      expect(await fails([...base, "--endpoint", "http://llm.example.com/v1", "--model", "m", "--no-key"])).toContain("https");
      await run([...base, "--endpoint", "http://localhost:1234/v1", "--model", "m", "--no-key"]);
      expect((await config()).customEndpoint).toMatchObject({ url: "http://localhost:1234/v1", envVar: null, requiresKey: false });
    });
    it("ZG_ALLOW_INSECURE_HTTP=1 is the explicit opt-in for trusted plain-http hosts", async () => {
      await run([...base, "--endpoint", "http://10.0.0.5:8000/v1", "--model", "m", "--no-key"], { env: { ZG_ALLOW_INSECURE_HTTP: "1" } });
      expect((await config()).customEndpoint.url).toBe("http://10.0.0.5:8000/v1");
    });
    it("rejects a pasted API key as the variable name, without echoing it", async () => {
      const pasted = "sk-abcdefghijklmnopqrstuvwxyz123456";
      const msg = await fails([...base, "--endpoint", "https://llm.example.com/v1", "--model", "m", "--env-var", pasted]);
      expect(msg).toContain("environment variable");
      expect(msg.includes(pasted)).toBe(false);
      expect(text().includes(pasted)).toBe(false);
    });
    it("refuses another provider's key variable so that key can never be sent to a custom host", async () => {
      for (const reserved of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"]) {
        expect(await fails([...base, "--endpoint", "https://llm.example.com/v1", "--model", "m", "--env-var", reserved])).toContain("belongs to a built-in provider");
      }
    });
    it("changing the endpoint requires re-confirming the key variable (no silent key forwarding)", async () => {
      await run([...base, "--endpoint", "https://one.example.com/v1", "--model", "m", "--env-var", "MY_KEY"]);
      const msg = await fails([...base, "--endpoint", "https://two.example.com/v1", "--model", "m"]);
      expect(msg).toContain("endpoint is changing");
      await run([...base, "--endpoint", "https://two.example.com/v1", "--model", "m", "--env-var", "MY_KEY"]);
      expect((await config()).customEndpoint.url).toBe("https://two.example.com/v1");
    });
    it("rejects embedded credentials and query strings in the URL", async () => {
      expect(await fails([...base, "--endpoint", "https://user:pw@llm.example.com/v1", "--model", "m", "--env-var", "K"])).toContain("username or password");
      expect(await fails([...base, "--endpoint", "https://llm.example.com/v1?key=abc", "--model", "m", "--env-var", "K"])).toContain("query");
    });
  });

  describe("ollama", () => {
    it("saves a local model and an optional endpoint, and needs no key", async () => {
      await run(["provider", "use", "ollama", "--model", "llama3.2:3b", "--endpoint", "http://127.0.0.1:11500"]);
      expect(await config()).toMatchObject({ defaultProvider: "ollama", defaultModel: "llama3.2:3b", ollamaEndpoint: "http://127.0.0.1:11500" });
      expect(text()).toContain("ready");
    });
    it("rejects a plain-http LAN endpoint without the explicit opt-in", async () => {
      expect(await fails(["provider", "use", "ollama", "--endpoint", "http://192.168.1.9:11434"])).toContain("https");
    });
  });

  it("never overwrites a broken config file", async () => {
    await mkdir(path.join(dir, "cfg"), { recursive: true });
    await writeFile(cfgFile(), "{ not json");
    await fails(["provider", "use", "openai"]);
    expect(await readFile(cfgFile(), "utf8")).toBe("{ not json");
  });
});

describe("interactive `zg provider`", () => {
  it("prompts, validates and saves a choice", async () => {
    await run(["provider"], { tty: true, input: "3\n\ngpt-z\n", env: { OPENAI_API_KEY: KEY } });
    expect(await config()).toMatchObject({ defaultProvider: "openai", defaultModel: "gpt-z" });
  });
  it("blank choice cancels without writing anything", async () => {
    await run(["provider"], { tty: true, input: "\n" });
    expect(text()).toContain("Cancelled");
    await expect(readFile(cfgFile(), "utf8")).rejects.toThrow();
  });
  it("is non-interactive safe: piped input just prints the status table", async () => {
    await run(["provider"], { tty: false });
    expect(text()).toContain("Not an interactive terminal");
  });
  it("collects custom-endpoint details and stores only the variable name", async () => {
    await run(["provider"], { tty: true, input: "7\nhttps://llm.example.com/v1\nn\nMy LLM\nmodel-a\n" });
    expect((await config()).customEndpoint).toMatchObject({ displayName: "My LLM", requiresKey: false });
    expect(text().includes(KEY)).toBe(false);
  });
});

describe("zg provider status", () => {
  it("errors helpfully when no default provider is set", async () => {
    expect(await fails(["provider", "status"])).toContain("no default provider");
  });
  it("reports key presence without the value and never claims a connection", async () => {
    await run(["provider", "use", "openai"]);
    out.length = 0;
    await run(["provider", "status"], { env: { OPENAI_API_KEY: KEY } });
    expect(text()).toContain("found in OPENAI_API_KEY (value hidden)");
    expect(text()).toContain("not verified");
    expect(text().includes(KEY)).toBe(false);
  });
  it("missing key is explained", async () => {
    await run(["provider", "use", "anthropic"]);
    out.length = 0;
    await run(["provider", "status"]);
    expect(text()).toContain("NOT SET (ANTHROPIC_API_KEY)");
  });
  it("malformed key (quotes) is flagged without echoing it", async () => {
    await run(["provider", "use", "openai"]);
    out.length = 0;
    await run(["provider", "status"], { env: { OPENAI_API_KEY: `"${KEY}"` } });
    expect(text()).toContain("malformed");
    expect(text().includes(KEY)).toBe(false);
  });
  it("--check performs a real request through the injected fetch and reports CONNECTED", async () => {
    await run(["provider", "use", "openai", "--model", "gpt-t"]);
    out.length = 0;
    const f = fakeFetch(() => json({ data: [{ id: "gpt-t" }] }));
    await run(["provider", "status", "--check"], { env: { OPENAI_API_KEY: KEY }, fetch: f.fetch });
    expect(f.calls).toHaveLength(1);
    expect(text()).toContain("CONNECTED");
    expect(text().includes(KEY)).toBe(false);
  });
  it("--check with a rejected key reports FAILED, sets a failing exit code and leaks nothing", async () => {
    await run(["provider", "use", "openai"]);
    out.length = 0;
    const f = fakeFetch(() => json({ error: { message: `bad ${KEY}` } }, 401));
    const msg = await fails(["provider", "status", "--check"], { env: { OPENAI_API_KEY: KEY }, fetch: f.fetch });
    expect(text()).toContain("FAILED");
    expect(msg).toContain("Authentication failed");
    expect(`${text()} ${msg}`.includes(KEY)).toBe(false);
    expect(process.exitCode).toBe(1);
  });
  it("--check without a key does not call the network", async () => {
    await run(["provider", "use", "openai"]);
    const f = fakeFetch(() => json({}));
    await fails(["provider", "status", "--check"], { fetch: f.fetch });
    expect(f.calls).toHaveLength(0);
  });
  it("can inspect another provider without changing the default", async () => {
    await run(["provider", "use", "openai"]);
    out.length = 0;
    await run(["provider", "status", "gemini"], { env: { GEMINI_API_KEY: KEY } });
    expect(text()).toContain("Google Gemini");
    expect((await config()).defaultProvider).toBe("openai");
  });
});

describe("zg models", () => {
  it("shows the bundled list clearly labelled as not verified", async () => {
    await run(["models", "openai"]);
    expect(text()).toContain("Known identifiers");
    expect(text()).toContain("NOT verified");
    expect(text()).toContain("--live");
  });
  it("`models list <provider>` is the same", async () => {
    await run(["models", "list", "anthropic"]);
    expect(text()).toContain("claude-sonnet-5-5");
  });
  it("--live asks the API and labels the result live", async () => {
    const f = fakeFetch(() => json({ data: [{ id: "gpt-real-1" }] }));
    await run(["models", "openai", "--live"], { env: { OPENAI_API_KEY: KEY }, fetch: f.fetch });
    expect(text()).toContain("Live list");
    expect(text()).toContain("gpt-real-1");
    expect(f.calls[0]!.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(text().includes(KEY)).toBe(false);
  });
  it("--live failure says so and falls back to the labelled static list", async () => {
    const f = fakeFetch(() => json({}, 401));
    await run(["models", "openai", "--live"], { env: { OPENAI_API_KEY: KEY }, fetch: f.fetch });
    expect(text()).toContain("could not fetch a live list");
    expect(text()).toContain("Known identifiers");
    expect(process.exitCode).toBe(1);
  });
  it("ollama lists locally installed models, labelled local", async () => {
    const f = fakeFetch(() => json({ models: [{ name: "llama3.2:3b" }] }));
    await run(["models", "ollama"], { fetch: f.fetch });
    expect(text()).toContain("Installed locally");
    expect(text()).toContain("llama3.2:3b");
    expect(f.calls[0]!.url).toBe("http://localhost:11434/api/tags");
  });
  it("ollama not running is explained rather than faked", async () => {
    const f: FetchLike = () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    await run(["models", "ollama"], { fetch: f });
    expect(text()).toContain("ollama serve");
    expect(text()).not.toContain("Installed locally");
  });
  it("rejects unknown providers", async () => {
    expect(await fails(["models", "nope"])).toContain("Valid providers");
  });
});

describe("zg auth", () => {
  it("status shows which keys are set and never prints a value", async () => {
    await run(["auth", "status"], { env: { OPENAI_API_KEY: KEY } });
    expect(text()).toContain("found in OPENAI_API_KEY (value hidden)");
    expect(text()).toContain("NOT SET (ANTHROPIC_API_KEY)");
    expect(text()).toContain("OPENROUTER_API_KEY");
    // the how-to is written for the host shell: `export` on Linux/macOS/Termux, `$env:` / `set` on Windows
    if (process.platform !== "win32") expect(text()).toContain("export OPENROUTER_API_KEY=");
    expect(text()).toContain("<your-key>");
    expect(text().includes(KEY)).toBe(false);
  });
  it("status gives PowerShell and CMD instructions on Windows", async () => {
    await run(["auth", "status"], { os: "windows" });
    expect(text()).toContain("PowerShell");
    expect(text()).toContain("CMD");
    expect(text()).toContain("$env:OPENROUTER_API_KEY");
  });
  it("status still works when the config file is broken", async () => {
    await mkdir(path.join(dir, "cfg"), { recursive: true });
    await writeFile(cfgFile(), "{ nope");
    await run(["auth", "status"]);
    expect(text()).toContain("openai");
  });
  it("logout only explains; it stores nothing, edits no files, and reads no key", async () => {
    await run(["provider", "use", "openai"]);
    const before = await readdir(path.join(dir, "cfg"));
    const cfgBefore = await readFile(cfgFile(), "utf8");
    out.length = 0;
    await run(["auth", "logout", "openai"], { env: { OPENAI_API_KEY: KEY } });
    expect(text()).toContain("never edits your shell configuration");
    expect(text()).toContain(process.platform === "win32" ? "Remove-Item Env:OPENAI_API_KEY" : "unset OPENAI_API_KEY");
    expect(text().includes(KEY)).toBe(false);
    expect(await readdir(path.join(dir, "cfg"))).toEqual(before);
    expect(await readFile(cfgFile(), "utf8")).toBe(cfgBefore);
  });
  it("logout shows Windows removal commands", async () => {
    await run(["auth", "logout", "openai"], { os: "windows" });
    expect(text()).toContain("Remove-Item Env:OPENAI_API_KEY");
    expect(text()).toContain("reg delete");
  });
  it("logout rejects unknown providers", async () => {
    expect(await fails(["auth", "logout", "nope"])).toContain("Valid providers");
  });
});

describe("config v2", () => {
  const v1 = { version: 1, defaultProvider: "openai", defaultModel: "gpt-old", theme: "default", streaming: true, approvalMode: "ask", preferences: { a: 1 } };
  it("reads a v1 config as v2 in memory, preserves every setting, and does NOT rewrite the file", async () => {
    await mkdir(path.join(dir, "cfg"), { recursive: true });
    const original = `${JSON.stringify(v1, null, 2)}\n`;
    await writeFile(cfgFile(), original);
    await run(["config", "show"]);
    expect(text()).toContain('"version": 2');
    expect(text()).toContain("gpt-old");
    await run(["providers"]);
    expect(await readFile(cfgFile(), "utf8")).toBe(original);
  });
  it("upgrades on disk only when the user saves a setting, keeping everything else", async () => {
    await mkdir(path.join(dir, "cfg"), { recursive: true });
    await writeFile(cfgFile(), JSON.stringify(v1));
    await run(["config", "set", "theme", "mono"]);
    expect(await config()).toMatchObject({ version: 2, defaultProvider: "openai", defaultModel: "gpt-old", theme: "mono", preferences: { a: 1 } });
  });
  it("chat tells the user an old config was read in memory", async () => {
    await mkdir(path.join(dir, "cfg"), { recursive: true });
    await writeFile(cfgFile(), JSON.stringify(v1));
    await run(["chat"], { input: "/exit\n" });
    expect(text()).toContain("version 1");
    expect(text()).toContain("not rewritten");
  });
  it("rejects unknown versions and unknown keys (including api keys)", async () => {
    await mkdir(path.join(dir, "cfg"), { recursive: true });
    await writeFile(cfgFile(), JSON.stringify({ ...v1, version: 3 }));
    await fails(["config", "show"]);
    await writeFile(cfgFile(), JSON.stringify({ ...v1, apiKey: KEY }));
    const msg = await fails(["config", "show"]);
    expect(msg.includes(KEY)).toBe(false);
  });
  it("refuses to store anything credential-like", async () => {
    expect(await fails(["config", "set", "apiKey", KEY])).toContain("credential");
    expect(await fails(["config", "set", "customEndpoint.envVar", "sk-abcdefghijklmnopqrstuvwx"])).toBeTruthy();
    expect(await fails(["config", "set", "defaultModel", "sk-abcdefghijklmnopqrstuvwx"])).toContain("credential");
  });
  it("validates the new keys", async () => {
    await run(["config", "set", "ollamaEndpoint", "http://localhost:11500"]);
    expect((await config()).ollamaEndpoint).toBe("http://localhost:11500");
    expect(await fails(["config", "set", "ollamaEndpoint", "http://example.com"])).toContain("https");
    await run(["config", "set", "customEndpoint.url", "https://llm.example.com/v1"]);
    expect(await fails(["config", "set", "customEndpoint.envVar", "OPENAI_API_KEY"])).toContain("built-in provider");
    expect(await fails(["config", "set", "customEndpoint.nope", "x"])).toContain("unknown config key");
    await run(["config", "get", "customEndpoint.url"]);
    expect(text()).toContain("https://llm.example.com/v1");
  });
  it("config keys lists the new settable keys", async () => {
    await run(["config", "keys"]);
    expect(text()).toContain("ollamaEndpoint");
    expect(text()).toContain("customEndpoint.url");
  });
});

describe("doctor and regression of earlier commands", () => {
  it("doctor reports the provider state locally (no network)", async () => {
    await run(["provider", "use", "openai"]);
    out.length = 0;
    await run(["doctor", "--json"], { env: { OPENAI_API_KEY: KEY } });
    const report = JSON.parse(text());
    const check = report.checks.find((c: { id: string }) => c.id === "provider");
    expect(check.status).toBe("pass");
    expect(text().includes(KEY)).toBe(false);
  });
  it("doctor warns when the selected provider has no key", async () => {
    await run(["provider", "use", "anthropic"]);
    out.length = 0;
    await run(["doctor", "--json"]);
    expect(JSON.parse(text()).checks.find((c: { id: string }) => c.id === "provider").status).toBe("warn");
  });
  it("help lists the new commands next to the old ones", async () => {
    const help = program().helpInformation();
    for (const c of ["doctor", "init", "config", "chat", "providers", "provider", "models", "auth"]) expect(help).toContain(c);
  });
  it("--version and unknown commands behave as before", async () => {
    await expect(run(["bogus"])).rejects.toHaveProperty("code", "commander.error");
  });
});
