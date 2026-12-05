import { hostBaseEnv, hostOs } from "./exec-fixtures";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultConfig, type AdvancedSettings, type Config } from "../../src/config/schema";
import { createAdvancedService } from "../../src/workflows/factory";
import type { AdvancedService } from "../../src/workflows/service";
import type { GitManager } from "../../src/git/git-manager";
import type { ChatBackend } from "../../src/providers/backend";
import { scriptedBackend } from "./agent-fixtures";
import { openFs, tmpWorkspace, type Tmp } from "./fs-fixtures";

/** A small multi-language project used by the Phase 12 tests. */
export const PROJECT: Record<string, string> = {
  "package.json": JSON.stringify({ name: "demo-app", description: "A demo", scripts: { build: "tsc", test: "vitest run" }, dependencies: { express: "^4.0.0", lodash: "^4.17.0" }, devDependencies: { vitest: "^3.0.0", typescript: "^5.0.0" } }, null, 2),
  "tsconfig.json": "{}",
  "src/index.ts": `import { greet } from "./util";\nimport express from "express";\nexport function main(): void {\n  console.log(greet("x"));\n  express();\n}\n`,
  "src/util.ts": `/** Says hello. */\nexport function greet(name: string): string {\n  return "hi " + name;\n}\nexport function unusedHelper(n: number): number {\n  return n + 1;\n}\nexport class Greeter {\n  hello(): string {\n    return greet("a");\n  }\n}\n`,
  "src/a.ts": `import { b } from "./b";\nexport const a = () => b();\n`,
  "src/b.ts": `import { a } from "./a";\nexport const b = () => a();\n`,
  "tests/util.test.ts": `import { greet } from "../src/util";\nimport { it } from "vitest";\nit("greets", () => { greet("a"); });\nit("again", () => { greet("b"); });\n`,
  "app/main.py": `import os\nfrom pkg.helpers import compute\n\nclass Service:\n    def run(self):\n        return compute(1)\n\ndef main():\n    pass\n`,
  "app/pkg/helpers.py": `def compute(x):\n    return x * 2\n`,
  "server/Main.java": `package demo;\n\npublic class Main {\n  public static void main(String[] args) {}\n  private int helper() { return 1; }\n}\n`,
  "cmd/main.go": `package main\n\nfunc Add(a int, b int) int { return a + b }\n\nfunc main() {}\n`,
  "core/lib.rs": `pub struct Point { pub x: i32 }\n\npub fn dist(p: &Point) -> i32 { p.x }\n`,
  "native/util.c": `#include <stdio.h>\n\nint twice(int x) { return x * 2; }\n`,
  "web/index.html": `<html><body><div id="root" class="box"></div></body></html>\n`,
  "web/style.css": `.box { color: red; }\n#root { margin: 0; }\n`,
  "config.json": `{"name": "demo", "nested": {"a": 1}}\n`,
  "README.md": "# demo\n",
  ".env": "API_KEY=sk-live-supersecretvalue123\n",
  "secrets/id_rsa": "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n",
  "node_modules/dep/index.js": "module.exports = 1;\n",
  "dist/bundle.js": "var x=1;\n",
  ".gitignore": "ignored-dir/\n*.log\n",
  "ignored-dir/hidden.ts": "export const hidden = 1;\n",
  "debug.log": "Error: boom\n",
};

export interface AdvFixture {
  t: Tmp;
  svc: AdvancedService;
  config: Config;
  backend: { current: ChatBackend | null };
  dataDir: string;
}

export interface AdvOptions {
  files?: Record<string, string>;
  advanced?: Partial<{ indexing: Partial<AdvancedSettings["indexing"]>; lsp: Partial<AdvancedSettings["lsp"]> }>;
  mode?: Config["approvalMode"];
  env?: Record<string, string | undefined>;
  git?: GitManager | null | (() => GitManager | null);
  reply?: (user: string, system: string) => string;
}

export async function openAdv(o: AdvOptions = {}): Promise<AdvFixture> {
  const t = tmpWorkspace(o.files ?? PROJECT);
  const config = defaultConfig();
  config.advanced = { indexing: { ...config.advanced.indexing, ...(o.advanced?.indexing ?? {}) }, lsp: { ...config.advanced.lsp, ...(o.advanced?.lsp ?? {}) } };
  const fs = await openFs(t, { mode: o.mode ?? "ask" });
  const backend: { current: ChatBackend | null } = { current: scriptedBackend((c) => (o.reply ? o.reply(c.messages[c.messages.length - 1]?.content ?? "", c.messages[0]?.content ?? "") : "ok")) };
  const svc = await createAdvancedService({ fs, dataDir: t.data, os: hostOs, env: o.env ?? { PATH: process.env["PATH"], ...hostBaseEnv() }, config: () => config, backend: () => backend.current, git: () => (typeof o.git === "function" ? o.git() : (o.git ?? null)) });
  return { t, svc, config, backend, dataDir: t.data };
}

/** Writes an executable file (a stand-in program) into a folder that can then be put on PATH. */
export function writeProgram(dir: string, name: string, script: string): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, script);
  chmodSync(file, 0o755);
  return file;
}
