import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createContext } from "../src/cli/context";
import { buildProgram } from "../src/cli/program";
import { detectHost } from "../src/platform/detect";
import { fakeFetch, json } from "./helpers/fake-fetch";

const KEY = "sk-run-test-abcdefghijklmnop123456";
let dir: string;
let out: string[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "zg-run-"));
  out = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function zg(args: string[], opts: { stdin?: string; env?: Record<string, string>; fetch: ReturnType<typeof fakeFetch>["fetch"] }) {
  const input = new PassThrough();
  input.end(opts.stdin ?? "");
  const output = new Writable({ write(c, _e, cb) { out.push(c.toString()); cb(); } });
  const ctx = createContext({ platform: detectHost(), configDir: path.join(dir, "cfg"), stdout: (t) => out.push(t), stderr: (t) => out.push(t), io: { input, output }, env: opts.env ?? {}, fetch: opts.fetch });
  await buildProgram(ctx).parseAsync(["node", "zg", ...args]);
}
const failMsg = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof Error ? `${e.message} ${String((e as { hint?: string }).hint ?? "")}` : String(e);
  }
  return "";
};

describe("zg run", () => {
  it("refuses politely when no provider is set up", async () => {
    const f = fakeFetch(() => json({}));
    expect(await failMsg(zg(["run", "hi"], { fetch: f.fetch }))).toContain("zg provider setup");
    expect(f.calls.length).toBe(0);
  });
  it("sends the prompt plus piped input and prints only the reply", async () => {
    const f = fakeFetch(() => json({ choices: [{ message: { role: "assistant", content: "pong" }, finish_reason: "stop" }] }));
    await zg(["provider", "use", "openai", "--model", "m1"], { fetch: f.fetch });
    await zg(["config", "set", "streaming", "false"], { fetch: f.fetch });
    out.length = 0;
    await zg(["run", "summarize"], { stdin: "FILE BODY", env: { OPENAI_API_KEY: KEY }, fetch: f.fetch });
    expect(out.join("")).toContain("pong");
    expect(out.join("").includes(KEY)).toBe(false);
    const body = JSON.stringify(f.calls[0]!.body);
    expect(body).toContain("summarize");
    expect(body).toContain("FILE BODY");
    expect(f.calls[0]!.headers["authorization"]).toBe(`Bearer ${KEY}`);
  });
});
