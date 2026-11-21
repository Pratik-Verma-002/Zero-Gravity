import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { readCredential, resolveCredentialStatus, shellInstructions } from "../src/providers/auth";
import { isLoopbackHost, validateDisplayName, validateEndpoint, validateEnvVarName, validateModelId } from "../src/providers/endpoint";
import { providerError, toProviderError, fail } from "../src/providers/errors";
import { redactKnown, Secret } from "../src/providers/secret";
import { parseNdjson, parseSse } from "../src/providers/sse";

const enc = new TextEncoder();
const body = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(enc.encode(x));
      c.close();
    },
  });
async function all<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe("Secret", () => {
  const s = new Secret("super-secret-value-123");
  it("never reveals itself through string, JSON or inspect output", () => {
    expect(String(s)).toBe("[REDACTED]");
    expect(`${s}`).toBe("[REDACTED]");
    expect(JSON.stringify({ key: s })).toBe('{"key":"[REDACTED]"}');
    expect(inspect(s)).toBe("Secret([REDACTED])");
    expect(JSON.stringify(s)).not.toContain("super-secret");
    expect(inspect({ nested: { s } }, { depth: 5 })).not.toContain("super-secret");
  });
  it("only reveal() returns the value", () => {
    expect(s.reveal()).toBe("super-secret-value-123");
  });
  it("redactKnown removes exact secret values even when they do not look like keys", () => {
    expect(redactKnown("bad token super-secret-value-123 here", [s])).toBe("bad token [REDACTED] here");
  });
});

describe("provider errors", () => {
  it("builds a normalized, safe error with a hint and never includes the key", () => {
    const secret = new Secret("plain-key-value-999");
    const e = providerError("openai", "auth-failed", { envVar: "OPENAI_API_KEY", status: 401, detail: "Incorrect API key provided: plain-key-value-999", secrets: [secret] });
    expect(e.code).toBe("auth-failed");
    expect(e.hint).toContain("OPENAI_API_KEY");
    expect(JSON.stringify(e)).not.toContain("plain-key-value-999");
    expect(e.detail).toContain("[REDACTED]");
  });
  it("redacts key-shaped text and truncates long detail", () => {
    const e = providerError("x", "unknown", { detail: `sk-abcdefghijklmnopqrstuvwxyz ${"a".repeat(1000)}` });
    expect(e.detail?.includes("sk-abcdefghijklmnopqrstuvwxyz")).toBe(false);
    expect((e.detail ?? "").length).toBeLessThanOrEqual(300);
  });
  it("marks only transient failures as retryable", () => {
    expect(providerError("x", "rate-limited").retryable).toBe(true);
    expect(providerError("x", "service-unavailable").retryable).toBe(true);
    expect(providerError("x", "auth-failed").retryable).toBe(false);
    expect(providerError("x", "invalid-model").retryable).toBe(false);
    expect(providerError("x", "context-length-exceeded").retryable).toBe(false);
  });
  it("covers the context-window error with advice that history is kept", () => {
    expect(providerError("x", "context-length-exceeded").hint).toContain("Nothing was removed");
  });
  it("normalizes unknown throwables without leaking stack traces", () => {
    const e = toProviderError("x", new Error("boom"));
    expect(e.code).toBe("unknown");
    expect(JSON.stringify(e)).not.toContain("at ");
    expect(toProviderError("x", Object.assign(new Error("a"), { name: "AbortError" })).code).toBe("cancelled");
    expect(toProviderError("x", fail("x", "timeout")).code).toBe("timeout");
  });
  it("Ollama unavailable explains how to start or install it without installing anything", () => {
    const e = providerError("ollama", "server-unavailable", { endpoint: "http://localhost:11434" });
    expect(e.hint).toContain("ollama serve");
    expect(e.hint).toContain("never installs");
  });
});

describe("endpoint validation", () => {
  it("accepts https and loopback http, strips trailing slashes", () => {
    expect(validateEndpoint("https://api.example.com/v1/")).toEqual({ ok: true, value: "https://api.example.com/v1" });
    expect(validateEndpoint("http://localhost:1234/v1")).toEqual({ ok: true, value: "http://localhost:1234/v1" });
    expect(validateEndpoint("http://127.0.0.1:8080")).toEqual({ ok: true, value: "http://127.0.0.1:8080" });
    expect(validateEndpoint("http://[::1]:8080/v1")).toEqual({ ok: true, value: "http://[::1]:8080/v1" });
  });
  it("rejects plain http to remote hosts unless explicitly allowed", () => {
    const r = validateEndpoint("http://api.example.com/v1");
    expect(r.ok).toBe(false);
    expect(validateEndpoint("http://192.168.1.5:11434").ok).toBe(false); // LAN is not loopback
    expect(validateEndpoint("http://192.168.1.5:11434", { allowInsecureHttp: true }).ok).toBe(true);
  });
  it("rejects embedded credentials, query strings, fragments and other schemes", () => {
    expect(validateEndpoint("https://user:pass@api.example.com").ok).toBe(false);
    expect(validateEndpoint("https://api.example.com/v1?key=abc").ok).toBe(false);
    expect(validateEndpoint("https://api.example.com/v1#x").ok).toBe(false);
    expect(validateEndpoint("ftp://example.com").ok).toBe(false);
    expect(validateEndpoint("file:///etc/passwd").ok).toBe(false);
    expect(validateEndpoint("not a url").ok).toBe(false);
    expect(validateEndpoint("").ok).toBe(false);
  });
  it("does not echo the rejected text back (it could contain a key)", () => {
    const r = validateEndpoint("https://x.example.com/v1?key=sk-abcdefghijklmnopqrstuvwx");
    expect(r.ok === false && r.reason.includes("sk-")).toBe(false);
    const bad = validateEndpoint("sk-abcdefghijklmnopqrstuvwx");
    expect(bad.ok === false && bad.reason.includes("sk-")).toBe(false);
  });
  it("only treats localhost, 127/8 and ::1 as loopback", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.5.5.5")).toBe(true);
    expect(isLoopbackHost("localhost.evil.com")).toBe(false);
    expect(isLoopbackHost("10.0.0.1")).toBe(false);
  });
});

describe("identifier validation", () => {
  it("accepts real-world model ids", () => {
    for (const id of ["gpt-4o-mini", "claude-sonnet-5-5", "gemini-2.5-flash", "llama3.2:3b", "org/model@v1", "qwen2.5-coder:7b-instruct-q4_K_M"]) {
      expect(validateModelId(id).ok).toBe(true);
    }
  });
  it("rejects spaces, shell metacharacters, control characters, path tricks and over-long ids", () => {
    for (const id of ["", "a b", "a;b", "a$(x)", "a\nb", "../x", "-leading", "a".repeat(129), "a`b`"]) {
      expect(validateModelId(id).ok).toBe(false);
    }
  });
  it("env var names must be NAMES: a pasted key is rejected and never echoed", () => {
    expect(validateEnvVarName("MY_PROVIDER_KEY").ok).toBe(true);
    const pasted = validateEnvVarName("sk-abcdefghijklmnopqrstuvwx");
    expect(pasted.ok).toBe(false);
    expect(pasted.ok === false && pasted.reason.includes("sk-abc")).toBe(false);
    expect(validateEnvVarName("1BAD").ok).toBe(false);
    expect(validateEnvVarName("has space").ok).toBe(false);
  });
  it("custom endpoints may not borrow another provider's key variable", () => {
    for (const reserved of ["OPENAI_API_KEY", "anthropic_api_key", "GEMINI_API_KEY", "GOOGLE_API_KEY"]) {
      expect(validateEnvVarName(reserved).ok).toBe(false);
    }
  });
  it("display names reject control characters", () => {
    expect(validateDisplayName("My Server").ok).toBe(true);
    expect(validateDisplayName("bad\u001b[31m").ok).toBe(false);
    expect(validateDisplayName("").ok).toBe(false);
  });
});

describe("credential resolution", () => {
  const spec = { kind: "required", envVars: ["A_KEY", "B_KEY"] } as const;
  it("reports presence without exposing the value", () => {
    const status = resolveCredentialStatus(spec, { B_KEY: "value123456" });
    expect(status).toEqual({ state: "present", envVar: "B_KEY" });
    expect(JSON.stringify(status)).not.toContain("value123456");
  });
  it("follows priority order", () => {
    expect(resolveCredentialStatus(spec, { A_KEY: "aaaaaaaa", B_KEY: "bbbbbbbb" })).toEqual({ state: "present", envVar: "A_KEY" });
  });
  it("treats empty and whitespace-only values as missing", () => {
    expect(resolveCredentialStatus(spec, { A_KEY: "   " }).state).toBe("missing");
  });
  it("flags malformed values (quotes, inner spaces, newlines) without echoing them", () => {
    for (const bad of ['"quoted-key-123"', "has space inside", "line1\nline2", "'single'"]) {
      const s = resolveCredentialStatus(spec, { A_KEY: bad });
      expect(s).toEqual({ state: "invalid", envVar: "A_KEY" });
    }
  });
  it("optional and no-auth providers are not 'missing'", () => {
    expect(resolveCredentialStatus({ kind: "optional", envVars: ["X"] }, {}).state).toBe("optional-absent");
    expect(resolveCredentialStatus({ kind: "none", envVars: [] }, {}).state).toBe("not-required");
  });
  it("readCredential returns a Secret that cannot be printed", () => {
    const c = readCredential(spec, { A_KEY: "topsecretvalue" });
    expect(c?.envVar).toBe("A_KEY");
    expect(String(c?.secret)).toBe("[REDACTED]");
    expect(readCredential(spec, {})).toBeNull();
  });
  it("shell instructions exist for Termux, Linux, macOS, PowerShell and CMD and contain only placeholders", () => {
    const all = [
      ...shellInstructions("OPENAI_API_KEY", "android"),
      ...shellInstructions("OPENAI_API_KEY", "linux"),
      ...shellInstructions("OPENAI_API_KEY", "macos"),
      ...shellInstructions("OPENAI_API_KEY", "windows"),
    ];
    const names = all.map((b) => b.shell).join(" | ");
    for (const n of ["Termux", "Linux", "macOS", "PowerShell", "CMD"]) expect(names).toContain(n);
    const text = JSON.stringify(all);
    expect(text).toContain("<your-key>");
    expect(text).toContain("$env:OPENAI_API_KEY");
    expect(text).toContain("setx OPENAI_API_KEY");
    expect(text).toContain("export OPENAI_API_KEY");
  });
});

describe("SSE parser", () => {
  it("parses events split across arbitrary network chunks", async () => {
    const events = await all(parseSse(body(["data: {\"a\"", ":1}\n", "\ndata: two\n\n"])));
    expect(events.map((e) => e.data)).toEqual(['{"a":1}', "two"]);
  });
  it("handles CRLF, CR, multi-line data, event names and comments", async () => {
    const events = await all(parseSse(body([": comment\r\nevent: ping\r\ndata: a\r\ndata: b\r\n\r\n", "data: x\r\r"])));
    expect(events).toEqual([
      { event: "ping", data: "a\nb" },
      { event: undefined, data: "x" },
    ]);
  });
  it("does not split multi-byte characters across chunks", async () => {
    const bytes = enc.encode("data: héllo 🌌\n\n");
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (const b of bytes) c.enqueue(new Uint8Array([b])); // one byte at a time
        c.close();
      },
    });
    expect((await all(parseSse(stream)))[0]?.data).toBe("héllo 🌌");
  });
  it("drops an incomplete trailing event (evidence of an interrupted stream)", async () => {
    const events = await all(parseSse(body(["data: complete\n\ndata: cut off"])));
    expect(events.map((e) => e.data)).toEqual(["complete"]);
  });
});

describe("NDJSON parser", () => {
  it("yields whole lines across chunk boundaries and drops a partial last line", async () => {
    const lines = await all(parseNdjson(body(['{"a":1}\n{"b"', ':2}\n{"c":3'])));
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });
});
