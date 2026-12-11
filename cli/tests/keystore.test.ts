import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Prompter, PromptCancelled } from "../src/cli/prompter";
import { detectKeyStore, isStorableKey, readIndex, removeKey, saveKey, type KeyStore, type RunResult, type Runner } from "../src/providers/keystore";

const KEY = "sk-test-abcdefghijklmnop123456";
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "zg-ks-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "", missing: false });
function recorder(reply: (cmd: string, args: readonly string[], input?: string) => RunResult = () => ok()) {
  const calls: { cmd: string; args: readonly string[]; input?: string }[] = [];
  const run: Runner = async (cmd, args, input) => {
    calls.push({ cmd, args, ...(input !== undefined ? { input } : {}) });
    return reply(cmd, args, input);
  };
  return { calls, run };
}

describe("isStorableKey", () => {
  it("accepts normal keys and refuses spaces, quotes, backslashes, newlines and leading dashes", () => {
    expect(isStorableKey(KEY)).toBe(true);
    for (const bad of ["a b cdefg", 'ab"cdefgh', "ab\\cdefgh", "abcdef\nx", "-abcdefgh", "short", "ab'cdefgh", "x".repeat(600)]) expect(isStorableKey(bad)).toBe(false);
  });
});

describe("detectKeyStore", () => {
  it("has no store on Termux or android", async () => {
    expect(await detectKeyStore({ os: "linux", isTermux: true, dataDir: dir, run: recorder().run })).toBeNull();
    expect(await detectKeyStore({ os: "android", isTermux: false, dataDir: dir, run: recorder().run })).toBeNull();
  });
  it("has no store on Linux without secret-tool or without a keyring", async () => {
    expect(await detectKeyStore({ os: "linux", isTermux: false, dataDir: dir, run: async () => ({ code: null, stdout: "", stderr: "", missing: true }) })).toBeNull();
    expect(await detectKeyStore({ os: "linux", isTermux: false, dataDir: dir, run: async () => ({ code: 1, stdout: "", stderr: "Cannot autolaunch D-Bus", missing: false }) })).toBeNull();
  });
  it("finds the Secret Service when secret-tool answers 'no such item'", async () => {
    const s = await detectKeyStore({ os: "linux", isTermux: false, dataDir: dir, run: async () => ({ code: 1, stdout: "", stderr: "", missing: false }) });
    expect(s?.id).toBe("secret-service");
  });
});

describe("OS stores never put the key in arguments", () => {
  it("macOS: key goes through stdin of `security -i`", async () => {
    const r = recorder();
    const s = (await detectKeyStore({ os: "macos", isTermux: false, dataDir: dir, run: r.run }))!;
    r.calls.length = 0;
    await s.set("openai", KEY);
    expect(r.calls[0]!.args.join(" ").includes(KEY)).toBe(false);
    expect(r.calls[0]!.input).toContain(KEY);
  });
  it("Linux: key goes through stdin of secret-tool", async () => {
    const r = recorder();
    const s = (await detectKeyStore({ os: "linux", isTermux: false, dataDir: dir, run: r.run }))!;
    r.calls.length = 0;
    await s.set("openai", KEY);
    expect(r.calls[0]!.cmd).toBe("secret-tool");
    expect(r.calls[0]!.args.join(" ").includes(KEY)).toBe(false);
    expect(r.calls[0]!.input).toBe(KEY);
  });
  it("Windows: key goes through stdin; only the protected blob is written to disk", async () => {
    const r = recorder((_c, args) => (args.includes("-EncodedCommand") ? ok("PROTECTEDBLOB\n") : ok("5")));
    const s = (await detectKeyStore({ os: "windows", isTermux: false, dataDir: dir, run: r.run }))!;
    await s.set("openai", KEY);
    const call = r.calls.find((c) => c.input === KEY)!;
    expect(call.args.join(" ").includes(KEY)).toBe(false);
    const file = path.join(dir, "credentials", "openai.dpapi");
    expect(await readFile(file, "utf8")).toBe("PROTECTEDBLOB");
    expect((await readFile(file, "utf8")).includes(KEY)).toBe(false);
  });
  it("refuses bad account names and unstorable keys before running anything", async () => {
    const r = recorder();
    const s = (await detectKeyStore({ os: "linux", isTermux: false, dataDir: dir, run: r.run }))!;
    r.calls.length = 0;
    await expect(s.set("../x", KEY)).rejects.toThrow();
    await expect(s.set("openai", "has space in it")).rejects.toThrow();
    expect(r.calls.length).toBe(0);
  });
});

function memoryStore(): KeyStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { id: "secret-service", label: "memory", data, get: async (a) => data.get(a) ?? null, set: async (a, k) => void data.set(a, k), remove: async (a) => void data.delete(a) };
}

describe("saved-key index", () => {
  it("lists names only, is owner-only, and follows save/remove", async () => {
    const s = memoryStore();
    await saveKey(s, dir, "openai", KEY);
    await saveKey(s, dir, "groq", `${KEY}2`);
    const raw = await readFile(path.join(dir, "credentials-index.json"), "utf8");
    expect(raw.includes(KEY)).toBe(false);
    expect((await readIndex(dir))?.providers).toEqual(["openai", "groq"]);
    if (process.platform !== "win32") expect((await stat(path.join(dir, "credentials-index.json"))).mode & 0o077).toBe(0);
    await removeKey(s, dir, "openai");
    expect((await readIndex(dir))?.providers).toEqual(["groq"]);
    expect(s.data.has("openai")).toBe(false);
  });
  it("ignores a damaged index", async () => {
    await import("node:fs/promises").then((f) => f.writeFile(path.join(dir, "credentials-index.json"), "{nope"));
    expect(await readIndex(dir)).toBeNull();
  });
});

function io(text: string, tty = false) {
  const input = Object.assign(new PassThrough(), tty ? { isTTY: true, setRawMode: () => undefined } : {});
  input.end(text);
  const out: string[] = [];
  const output = new Writable({ write(c, _e, cb) { out.push(c.toString()); cb(); } });
  return { input, output, out };
}

describe("Prompter", () => {
  it("returns typed-ahead answers in order and cancels when input ends", async () => {
    const t = io("one\ntwo\n");
    const p = new Prompter({ input: t.input, output: t.output });
    expect(await p.ask("a? ")).toBe("one");
    expect(await p.ask("b? ")).toBe("two");
    let cancelled = false;
    try {
      await p.ask("c? ");
    } catch (e) {
      cancelled = e instanceof PromptCancelled;
    }
    expect(cancelled).toBe(true);
    p.close();
  });
  it("never echoes a secret", async () => {
    const t = io(`${KEY}\n`);
    const p = new Prompter({ input: t.input, output: t.output });
    expect(await p.ask("key: ", { secret: true })).toBe(KEY);
    expect(t.out.join("").includes(KEY)).toBe(false);
    p.close();
  });
});
