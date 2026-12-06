import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { encodeMessage, MAX_MESSAGE_BYTES, MessageParser } from "../src/lsp/jsonrpc";
import { serverEnv } from "../src/lsp/lsp-process";
import { LspUnavailable } from "../src/lsp/types";
import { cleanupAll } from "./helpers/fs-fixtures";
import { openAdv, writeProgram } from "./helpers/adv-fixtures";

afterAll(cleanupAll);

// zg starts language servers without a shell (shell: false) and refuses .cmd/.bat shims, so a stand-in server needs a real
// executable. A POSIX shell script cannot be one on Windows, so the tests that start a stand-in server are skipped there.
// (This is a test limitation; real servers installed as .exe files are not affected.)
const itServer = it.skipIf(process.platform === "win32");
const MOCK = fileURLToPath(new URL("./fixtures/mock-lsp-server.mjs", import.meta.url));

/** A stand-in language server program on a PATH folder outside the project. */
async function withServer(extraArgs: string[] = [], advanced: { requestTimeoutSeconds?: number; startTimeoutSeconds?: number } = {}) {
  const fx = await openAdv({ advanced: { lsp: { enabled: true, servers: {}, ...advanced } } });
  const bin = path.join(fx.t.outside, "bin");
  writeProgram(bin, "mock-lsp", `#!/bin/sh\nexec "${process.execPath}" "${MOCK}" "$@"\n`);
  fx.config.advanced.lsp.servers = { typescript: { command: "mock-lsp", args: extraArgs } };
  const env = { PATH: bin };
  const { createAdvancedService } = await import("../src/workflows/factory");
  const { openFs } = await import("./helpers/fs-fixtures");
  const fs = await openFs(fx.t);
  const svc = await createAdvancedService({ fs, dataDir: fx.t.data, os: "linux", env, config: () => fx.config, backend: () => null, git: () => null });
  return { ...fx, svc, lsp: svc.lsp };
}

describe("JSON-RPC framing", () => {
  it("encodes with Content-Length and parses messages split across chunks", () => {
    const m = encodeMessage({ jsonrpc: "2.0", id: 1, result: "ünï" });
    const p = new MessageParser();
    expect(p.push(m.subarray(0, 7))).toEqual([]);
    expect(p.push(m.subarray(7, 30))).toEqual([]);
    const out = p.push(m.subarray(30)) as { result: string }[];
    expect(out[0]!.result).toBe("ünï");
  });
  it("parses several messages in one chunk", () => {
    const p = new MessageParser();
    const both = Buffer.concat([encodeMessage({ a: 1 }), encodeMessage({ b: 2 })]);
    expect(p.push(both)).toEqual([{ a: 1 }, { b: 2 }]);
  });
  it("rejects a missing header, invalid JSON and oversized messages", () => {
    expect(() => new MessageParser().push(Buffer.from("X: 1\r\n\r\n{}"))).toThrow(/Content-Length/);
    expect(() => new MessageParser().push(Buffer.from("Content-Length: 3\r\n\r\n{x}"))).toThrow(/invalid JSON/);
    expect(() => new MessageParser().push(Buffer.from(`Content-Length: ${MAX_MESSAGE_BYTES + 1}\r\n\r\n`))).toThrow(/larger than the limit/);
  });
});

describe("server environment", () => {
  it("passes a small allow-list and never API keys or tokens", () => {
    const e = serverEnv({ PATH: "/bin", HOME: "/h", OPENAI_API_KEY: "sk-secret", GITHUB_TOKEN: "ghp_x", ZG_SECRET: "s", LANG: "C" });
    expect(Object.keys(e).sort()).toEqual(["HOME", "LANG", "PATH"]);
  });
});

describe("availability and graceful fallback", () => {
  it("when language servers are off, answers from the index and says it is textual", async () => {
    const { svc } = await openAdv();
    const r = await svc.lsp.definition("src/index.ts", 4, 17);
    expect(r.method).toBe("textual (index, not a language server)");
    expect(r.server).toBeNull();
    expect(r.note).toMatch(/turned off/);
    expect(r.items.some((l) => l.path === "src/util.ts" && l.line === 2)).toBe(true);
  });
  it("when no server is installed, falls back and gives install text (never installs)", async () => {
    const { svc } = await openAdv({ advanced: { lsp: { enabled: true, servers: {} } }, env: { PATH: "/nonexistent-dir" } });
    const r = await svc.lsp.references("src/util.ts", 2, 18);
    expect(r.method).toMatch(/^textual/);
    expect(r.note).toMatch(/No language server was found for typescript/);
    expect(r.note).toMatch(/npm install -g typescript-language-server/);
    expect(r.items.length).toBeGreaterThan(1);
  });
  itServer("status lists installed and missing servers with install hints only", async () => {
    const { svc } = await withServer();
    const text = await svc.lspStatus();
    expect(text).toMatch(/Language servers: ON/);
    expect(text).toMatch(/typescript\s+found: configured \(mock-lsp\)/);
    expect(text).toMatch(/java\s+not installed/);
    expect(text).toMatch(/install yourself:/);
    expect(text).toMatch(/never downloads or installs/);
  });
  it("a program found only inside the project folder is never used as a server", async () => {
    const fx = await openAdv({ advanced: { lsp: { enabled: true, servers: {} } } });
    writeProgram(path.join(fx.t.root, "bin"), "typescript-language-server", "#!/bin/sh\nexit 0\n");
    const svc = fx.svc;
    const r = await svc.lsp.status(["typescript"]);
    expect(r[0]!.available).toBe(false);
  });
  itServer("a server that cannot start is reported and results fall back", async () => {
    const { lsp } = await withServer(["--crash-on-init"]);
    const r = await lsp.definition("src/index.ts", 4, 17);
    expect(r.method).toMatch(/^textual/);
    expect(r.note).toMatch(/stopped|could not/);
    await lsp.stopAll();
  });
  itServer("a server that does not answer in time falls back with a timeout note", async () => {
    const { lsp } = await withServer(["--slow"], { requestTimeoutSeconds: 1 });
    const r = await lsp.hover("src/util.ts", 2, 18);
    expect(r.method).toMatch(/^textual/);
    expect(r.note).toMatch(/did not answer textDocument\/hover/);
    expect(String(r.items)).toContain("greet");
    await lsp.stopAll();
  }, { timeout: 20000 });
});

describe("with a working server (semantic results)", () => {
  itServer("answers definition, references, hover, symbols, completion and says 'semantic'", async () => {
    const { lsp } = await withServer();
    const d = await lsp.definition("src/util.ts", 2, 17);
    expect(d.method).toBe("semantic (language server)");
    expect(d.server).toMatch(/mock-lsp/);
    expect(d.items[0]).toEqual({ path: "src/util.ts", line: 1, column: 1, endLine: 1, endColumn: 4 });
    expect((await lsp.references("src/util.ts", 2, 17)).items.length).toBe(2);
    expect((await lsp.hover("src/util.ts", 2, 17)).items).toBe("mock hover");
    const ds = await lsp.documentSymbols("src/util.ts");
    expect(ds.items.map((s) => `${s.name}/${s.kind}/${s.container ?? ""}`)).toEqual(["mockSym/function/", "inner/variable/mockSym"]);
    const ws = await lsp.workspaceSymbols("x", "typescript");
    expect(ws.method).toBe("semantic (language server)");
    expect(ws.items[0]!.name).toBe("wsSym");
    expect((await lsp.completion("src/util.ts", 2, 3)).items).toEqual(["alpha", "beta"]);
    await lsp.stopAll();
  }, { timeout: 30000 });
  itServer("returns the server's diagnostics", async () => {
    const { lsp, t } = await withServer();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path.join(t.root, "src/bad.ts"), "const x = 1;\nconst y = BUG;\n");
    const r = await lsp.diagnostics("src/bad.ts");
    expect(r.method).toBe("semantic (language server)");
    expect(r.items).toEqual([{ path: "src/bad.ts", line: 2, column: 11, severity: "error", message: "mock: found BUG", code: "M1", source: "mock-lsp" }]);
    await lsp.stopAll();
  }, { timeout: 30000 });
  it("without a server there are no diagnostics, and zg says it does not compile", async () => {
    const { svc } = await openAdv();
    const text = await svc.debug({ file: "src/util.ts" });
    expect(text).toMatch(/zg does not compile code/);
    expect(text).not.toMatch(/The language server reports no problems/);
  });
  itServer("rename preview returns the server's edits without changing any file", async () => {
    const { lsp, t } = await withServer();
    const { readFileSync } = await import("node:fs");
    const before = readFileSync(path.join(t.root, "src/util.ts"), "utf8");
    const r = await lsp.renamePreview("src/util.ts", 2, 17, "hello");
    expect(r.method).toBe("semantic (language server)");
    expect(r.items).toEqual([{ path: "src/util.ts", edits: [{ line: 2, column: 17, endLine: 2, endColumn: 20, newText: "hello" }] }]);
    expect(readFileSync(path.join(t.root, "src/util.ts"), "utf8")).toBe(before);
    await lsp.stopAll();
  }, { timeout: 30000 });
  itServer("rejects invalid new names and paths outside the project", async () => {
    const { lsp } = await withServer();
    await expect(lsp.renamePreview("src/util.ts", 2, 17, "not valid!")).rejects.toThrow(/plain identifier/);
    await expect(lsp.hover("../outside.ts", 1, 1)).rejects.toThrow(/outside the project/);
    await lsp.stopAll();
  }, { timeout: 30000 });
  itServer("cancellation stops a waiting request and is not treated as a fallback", async () => {
    const { lsp } = await withServer(["--slow"], { requestTimeoutSeconds: 15 });
    const ac = new AbortController();
    const p = lsp.hover("src/util.ts", 2, 17, ac.signal);
    setTimeout(() => ac.abort(), 400);
    const err = await p.then(() => null, (e) => e as unknown);
    expect(err instanceof LspUnavailable && err.reason).toBe("cancelled");
    await lsp.stopAll();
  }, { timeout: 30000 });
  itServer("stopAll shuts every server down and can be called twice", async () => {
    const { lsp } = await withServer();
    await lsp.hover("src/util.ts", 2, 17);
    await lsp.stopAll();
    await lsp.stopAll();
  }, { timeout: 30000 });
});
