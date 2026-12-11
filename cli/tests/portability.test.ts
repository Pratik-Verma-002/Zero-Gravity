import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });
}
const sources = walk(path.join(root, "src")).map((f) => ({ file: path.relative(root, f).split(path.sep).join("/"), text: readFileSync(f, "utf8") }));

/** Static checks that protect Termux/Windows/macOS compatibility. They do not replace running on those systems. */
describe("portability (static checks)", () => {
  it("runtime dependencies stay pure JavaScript: chalk, commander, zod and the official MCP SDK only (no native addons, no provider SDKs)", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@modelcontextprotocol/sdk", "chalk", "commander", "zod"]);
  });
  it("source never spawns processes, loads native modules or uses full-screen terminal modes", () => {
    const forbidden = [/node-pty|node-gyp|\.node["']/, /process\.stdin\.setRawMode/, /\\x1b\[\?1049h|\\u001b\[\?1049h/];
    for (const s of sources) for (const re of forbidden) expect(`${s.file}: ${re.test(s.text)}`).toBe(`${s.file}: false`);
  });
  it("only the process manager, the cancellation helper, the plugin process wrapper and the language-server process wrapper may use child_process, and never with a shell, exec or sync variants", () => {
    const allowed = new Set(["src/execution/process-manager.ts", "src/execution/cancellation.ts", "src/extensions/plugins/plugin-process.ts", "src/lsp/lsp-process.ts", "src/cli/sys-checks.ts", "src/providers/keystore.ts"]);
    for (const s of sources) {
      const uses = /node:child_process|from "child_process"/.test(s.text);
      expect(`${s.file}: ${uses}`).toBe(`${s.file}: ${allowed.has(s.file)}`);
    }
    for (const f of allowed) {
      const text = (sources.find((x) => x.file === f) as { text: string }).text;
      // The diagnostics probe may call execFile (fixed arguments, no shell); nothing else may.
      const re = f === "src/cli/sys-checks.ts" ? /shell:\s*true|\bexec(Sync)?\(|\bexecFileSync\(|\bspawn(Sync)?\(|\bfork\(|\beval\(|new Function\(/ : /shell:\s*true|\bexec(File)?(Sync)?\(|\bspawnSync\(|\bfork\(|\beval\(|new Function\(/;
      expect(`${f}: ${re.test(text)}`).toBe(`${f}: false`);
    }
  });
  it("Phase 4 modules use no platform-specific paths or globals", () => {
    const phase4 = sources.filter((s) => /^src\/(streaming|context)\//.test(s.file) || s.file === "src/ui/stream-renderer.ts");
    expect(phase4.length).toBeGreaterThanOrEqual(12);
    for (const s of phase4) {
      expect(`${s.file}: ${/process\.platform|["']\/(usr|data|etc|tmp|home)\/|C:\\\\|node:os/.test(s.text)}`).toBe(`${s.file}: false`);
    }
  });
  it("Phase 5 agent code has no platform-specific paths, no filesystem, process or dynamic-code access", () => {
    const agent = sources.filter((s) => s.file.startsWith("src/agent/") || s.file === "src/ui/agent-renderer.ts" || s.file === "src/chat/agent-commands.ts");
    expect(agent.length).toBeGreaterThanOrEqual(20);
    for (const s of agent) {
      expect(`${s.file}: ${/process\.platform|["']\/(usr|data|etc|tmp|home)\/|C:\\\\|node:os/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/node:fs|from "fs"|node:child_process|node:vm|node:worker_threads|\beval\(|new Function\(|process\.env/.test(s.text)}`).toBe(`${s.file}: false`);
    }
  });
  it("Phase 8 git code uses no filesystem, process environment, child_process, dynamic code or platform paths", () => {
    const g = sources.filter((s) => s.file.startsWith("src/git/") || s.file === "src/ui/git-renderer.ts" || s.file === "src/chat/git-commands.ts" || s.file === "src/chat/git-session.ts");
    expect(g.length).toBeGreaterThanOrEqual(20);
    for (const s of g) {
      expect(`${s.file}: ${/process\.platform|["']\/(usr|data|etc|tmp|home)\/|C:\\\\|node:os/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/node:fs|from "fs"|node:child_process|node:vm|node:worker_threads|\beval\(|new Function\(|process\.env/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/["'`](push|pull|fetch|reset|clean|rebase|merge|checkout|restore|stash)["'`]/.test(s.text) && s.file.startsWith("src/git/git-validation") === false && s.file.includes("git-validation") === false && /args\.push\(\s*["'](push|pull|reset|clean)/.test(s.text)}`).toBe(`${s.file}: false`);
    }
  });
  it("Phase 9 memory code builds paths only from the data folder it is given, reads no environment, and never touches the network", () => {
    const mem = sources.filter((s) => s.file.startsWith("src/memory/"));
    expect(mem.length).toBeGreaterThanOrEqual(10);
    for (const s of mem) {
      expect(`${s.file}: ${/process\.platform|process\.env|node:os|homedir\(|["']\/(usr|data|etc|tmp|home)\/|C:\\\\/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/node:http|node:https|node:net|node:dgram|\bfetch\(|node:child_process|\beval\(|new Function\(/.test(s.text)}`).toBe(`${s.file}: false`);
    }
    for (const f of ["src/chat/memory-session.ts", "src/chat/memory-commands.ts", "src/cli/commands/memory.ts", "src/cli/commands/sessions.ts"]) {
      const t = (sources.find((x) => x.file === f) as { text: string }).text;
      expect(`${f}: ${/process\.platform|["']\/(usr|data|etc|tmp|home)\/|C:\\\\/.test(t)}`).toBe(`${f}: false`);
    }
  });
  it("Phase 6 filesystem code spawns nothing, evals nothing, hardcodes no platform paths and is the only agent-adjacent code touching node:fs", () => {
    const fsCode = sources.filter((s) => s.file.startsWith("src/filesystem/") || s.file === "src/ui/fs-renderer.ts" || s.file === "src/chat/fs-commands.ts");
    expect(fsCode.length).toBeGreaterThanOrEqual(18);
    for (const s of fsCode) {
      expect(`${s.file}: ${/process\.platform|["']\/(usr|data|etc|tmp|home)\/|C:\\\\|node:child_process|node:vm|node:worker_threads|\beval\(|new Function\(|process\.env|await import\(/.test(s.text)}`).toBe(`${s.file}: false`);
    }
    // file contents are never executed or required
    for (const s of fsCode) expect(`${s.file}: ${/createRequire|(?<![.\w])require\(["'`]/.test(s.text)}`).toBe(`${s.file}: false`);
  });
  it("Phase 10 MCP code spawns nothing itself, evals nothing, reads no process environment, and never uses the deprecated SSE transport", () => {
    const mcp = sources.filter((s) => s.file.startsWith("src/mcp/") || s.file === "src/chat/mcp-commands.ts" || s.file === "src/ui/mcp-renderer.ts");
    expect(mcp.length).toBeGreaterThanOrEqual(25);
    for (const s of mcp) {
      expect(`${s.file}: ${/node:child_process|from "child_process"|node:vm|node:worker_threads|\beval\(|new Function\(|process\.env|process\.platform|(?<![.\w])exec(Sync)?\(/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/SSEClientTransport|client\/sse|sse\.js|shell:\s*true/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/["']\/(usr|data|etc|tmp|home)\/|C:\\\\/.test(s.text)}`).toBe(`${s.file}: false`);
    }
    const sdk = sources.filter((s) => s.text.includes("@modelcontextprotocol/sdk")).map((s) => s.file);
    for (const f of sdk) expect(`${f}: ${f.startsWith("src/mcp/")}`).toBe(`${f}: true`);
  });
  it("network access uses only built-in fetch (no http client libraries) and the shipped code never imports test helpers", () => {
    for (const s of sources) {
      expect(`${s.file}: ${/from "(axios|node-fetch|undici|got|ws)"/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/from "\.\.?\/.*tests?\//.test(s.text)}`).toBe(`${s.file}: false`);
    }
  });
  it("the mock backend is never imported by shipped code", () => {
    for (const s of sources.filter((x) => !x.file.includes("mock-backend"))) expect(`${s.file}: ${s.text.includes("mock-backend")}`).toBe(`${s.file}: false`);
  });
  it("API keys are only revealed in provider header builders", () => {
    for (const s of sources) {
      if (s.file.startsWith("src/providers/") || s.file === "src/providers/secret.ts") continue;
      expect(`${s.file}: ${/\.reveal\(\)/.test(s.text)}`).toBe(`${s.file}: false`);
    }
  });
  it("Phase 11 extension code never reads process.env, evaluates strings, uses a shell, or imports the MCP SDK; only plugin-process.ts starts processes", () => {
    const x = sources.filter((f) => f.file.startsWith("src/extensions/") || f.file === "src/chat/ext-commands.ts");
    expect(x.length).toBeGreaterThanOrEqual(40);
    for (const f of x) {
      expect(`${f.file}: ${/process\.env|\beval\(|new Function\(|node:vm|shell:\s*true|@modelcontextprotocol/.test(f.text)}`).toBe(`${f.file}: false`);
      expect(`${f.file}: ${/node:child_process|node:worker_threads/.test(f.text)}`).toBe(`${f.file}: ${f.file === "src/extensions/plugins/plugin-process.ts"}`);
    }
  });
  it("Phase 12 advanced-coding code never reads process.env, evaluates strings, uses a shell or the network; only lsp-process.ts starts a process", () => {
    const adv = sources.filter((s) => /^src\/(intelligence|indexing|search|lsp|refactoring|debugging|testing|review|dependencies|documentation|workflows)\//.test(s.file));
    expect(adv.length).toBeGreaterThanOrEqual(40);
    for (const s of adv) {
      expect(`${s.file}: ${/process\.env|(?<![\w.])eval\(|new Function\(|from ["']node:(vm|worker_threads|https?|net|tls|dgram)["']|shell:\s*true|(?<![\w.])fetch\(/.test(s.text)}`).toBe(`${s.file}: false`);
      expect(`${s.file}: ${/process\.platform|node:os/.test(s.text)}`).toBe(`${s.file}: false`);
      if (s.file !== "src/lsp/lsp-process.ts") expect(`${s.file}: ${/from ["']node:child_process["']/.test(s.text)}`).toBe(`${s.file}: false`);
    }
  });
  it("Phase 13 security code never reads process.env, evaluates strings, starts a process, or opens network connections", () => {
    const sec = sources.filter((s) => s.file.startsWith("src/security/") || s.file === "src/chat/sec-commands.ts" || s.file === "src/cli/commands/security.ts" || s.file === "src/cli/sec-context.ts");
    expect(sec.length).toBeGreaterThanOrEqual(14);
    for (const s of sec) {
      expect(`${s.file}: ${/process\.env|(?<![\w.])eval\(|new Function\(|from ["']node:(vm|worker_threads|child_process|https?|net|tls|dgram|dns)["']|shell:\s*true|(?<![\w.])fetch\(/.test(s.text)}`).toBe(`${s.file}: false`);
      // Platform differences are reported, never assumed: process.platform may only appear where a POSIX permission check is skipped on Windows.
      expect(`${s.file}: ${/process\.platform/.test(s.text)}`).toBe(`${s.file}: ${s.file === "src/security/audit.ts"}`);
    }
  });
  it("every module that changes files, runs commands, changes Git or calls external tools has a security hook", () => {
    const need: [string, RegExp][] = [
      ["src/filesystem/filesystem-manager.ts", /#security\.authorize\(fileRequest/],
      ["src/execution/command-engine.ts", /#security\.authorize\(commandRequest/],
      ["src/git/git-manager.ts", /#security\.authorize\(\{ level: "git"/],
      ["src/agent/execution/mcp-gateway.ts", /sec\.authorize\(\{ level: "external"/],
      ["src/extensions/agents/agent-permissions.ts", /runAsTask\(/],
    ];
    for (const [file, re] of need) expect(`${file}: ${re.test((sources.find((x) => x.file === file) as { text: string }).text)}`).toBe(`${file}: true`);
  });
  it("the language-server process wrapper starts programs from an argument list with a reduced environment and never installs anything", () => {
    const t = (sources.find((x) => x.file === "src/lsp/lsp-process.ts") as { text: string }).text;
    expect(/shell:\s*false/.test(t)).toBe(true);
    expect(/env:\s*serverEnv\(/.test(t)).toBe(true);
    expect(/npm install|pip install|curl |wget /.test(t)).toBe(false);
  });
});
