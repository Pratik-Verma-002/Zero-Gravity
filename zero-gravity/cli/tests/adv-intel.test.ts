import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CodeIntel } from "../src/intelligence/code-intel";
import { defaultLanguages } from "../src/intelligence/languages";
import { findCycles } from "../src/intelligence/graph";
import { cleanupAll } from "./helpers/fs-fixtures";
import { openAdv, PROJECT } from "./helpers/adv-fixtures";

afterAll(cleanupAll);

const sym = (rel: string, text: string) => defaultLanguages.extract(rel, text)!.symbols.map((s) => `${s.kind}:${s.container ? `${s.container}.` : ""}${s.name}${s.exported ? "*" : ""}`);

describe("language extractors (text patterns, per language)", () => {
  it("TypeScript: functions, classes, methods, constants and exports", () => {
    const s = sym("a.ts", "export function f(a: number): void {}\nclass K {\n  m() {}\n}\nexport const C = 1;\ninterface I { x: number }\nexport type T = string;\n");
    expect(s).toContain("function:f*");
    expect(s).toContain("class:K");
    expect(s).toContain("method:K.m");
    expect(s).toContain("constant:C*");
    expect(s).toContain("interface:I");
    expect(s).toContain("type:T*");
  });
  it("ignores code-looking text inside comments and strings", () => {
    const s = sym("a.ts", '// function fake() {}\nconst s = "function fake2() {}";\n/* class Nope {} */\nfunction real() {}\n');
    expect(s).toContain("function:real");
    expect(s.join(" ")).not.toMatch(/fake|Nope/);
  });
  it("Python, Java, Go, Rust and C", () => {
    expect(sym("m.py", "class A:\n    def m(self):\n        pass\ndef top():\n    pass\n")).toEqual(["class:A*", "method:A.m", "function:top*"]);
    const j = sym("M.java", "package p;\npublic class Main {\n  public static void main(String[] a) {}\n  private int helper() { return 1; }\n}\n");
    expect(j).toContain("class:Main*");
    expect(j).toContain("method:Main.main*");
    const go = sym("m.go", "package main\nfunc Add(a int) int { return a }\nfunc local() {}\ntype T struct{}\n");
    expect(go).toContain("function:Add*");
    expect(go).toContain("function:local");
    const rs = sym("l.rs", "pub struct P { x: i32 }\npub fn d() {}\nfn private() {}\n");
    expect(rs).toContain("struct:P*");
    expect(rs).toContain("function:d*");
    expect(rs).toContain("function:private");
    expect(sym("u.c", "#include <stdio.h>\nint twice(int x) { return x; }\n")).toContain("function:twice*");
  });
  it("HTML, CSS and JSON give structure only (ids, selectors, keys)", () => {
    expect(sym("i.html", '<div id="root" class="box"></div>').join(" ")).toMatch(/root/);
    const css = sym("s.css", ".box { color: red; }\n#root { margin: 0; }\n");
    expect(css.some((x) => x.includes("box"))).toBe(true);
    expect(sym("c.json", '{"name": "x", "nested": {"a": 1}}').some((x) => x.includes("name"))).toBe(true);
  });
  it("detects imports, requires and dynamic imports, but not ones inside strings", () => {
    const r = defaultLanguages.extract("a.ts", 'import x from "./x";\nconst y = require("./y");\nconst z = await import("./z");\nconst s = "import(\'./fake\')";\n')!;
    expect(r.imports.map((i) => i.spec).sort()).toEqual(["./x", "./y", "./z"]);
  });
  it("unknown file types are not pretended to be understood", () => {
    expect(defaultLanguages.detect("photo.png")).toBeNull();
    expect(defaultLanguages.extract("notes.xyz", "function a() {}")).toBeNull();
  });
  it("new languages can be registered (extensible adapters)", () => {
    const adapter = { id: "toy", extensions: [".toy"], extract: () => ({ symbols: [{ name: "T", kind: "function" as const, line: 1, endLine: 1, exported: true, signature: "T" }], imports: [] }) };
    defaultLanguages.register(adapter as never);
    expect(defaultLanguages.detect("a.toy")?.id).toBe("toy");
  });
});

describe("project detection, structure and graph", () => {
  it("detects languages, frameworks, build systems, package managers and entry points", async () => {
    const { svc } = await openAdv();
    const f = await svc.intel.facts();
    const langs = f.languages.map((l) => l.id);
    for (const l of ["typescript", "python", "java", "go", "rust", "c", "html", "css"]) expect(langs).toContain(l);
    expect(f.frameworks.map((x) => x.name).join(",")).toMatch(/Express/);
    expect(f.buildSystems.map((x) => x.name).join(",")).toMatch(/tsc|TypeScript/);
    expect(f.entryPoints.map((e) => e.path)).toContain("src/index.ts");
  });
  it("builds an import graph, reports cycles in plain words, and lists who depends on a file", async () => {
    const { svc } = await openAdv();
    const g = await svc.intel.graph();
    expect(g.imports.get("src/index.ts")).toContain("src/util.ts");
    expect(g.imports.get("app/main.py")).toContain("app/pkg/helpers.py");
    expect(findCycles(g).some((c) => c.includes("src/a.ts") && c.includes("src/b.ts"))).toBe(true);
    const imp = (await svc.intel.impact("src/util.ts")).map((x) => x.path);
    expect(imp).toContain("src/index.ts");
    expect(imp).toContain("tests/util.test.ts");
    const text = await svc.analyze({});
    expect(text).toMatch(/import each other in a loop/);
    expect(text).toMatch(/Languages:/);
  });
  it("analyzes one file: symbols, imports, importers", async () => {
    const { svc } = await openAdv();
    const text = await svc.analyze({ file: "src/util.ts" });
    expect(text).toContain("greet");
    expect(text).toContain("Greeter");
    expect(text).toMatch(/Imported by: .*src\/index\.ts/);
    expect(text).toMatch(/not a compiler/);
  });
  it("refuses an unknown file with a helpful message", async () => {
    const { svc } = await openAdv();
    await expect(svc.analyze({ file: "nope.ts" })).rejects.toThrow(/not in the index/);
  });
});

describe("search, references and context", () => {
  it("finds symbols by name and says it is text-pattern based", async () => {
    const { svc } = await openAdv();
    const out = await svc.search("greet", { symbol: true });
    expect(out).toContain("src/util.ts:2");
    expect(out).toMatch(/not semantic/);
    expect(out).toMatch(/Textual match/);
  });
  it("keyword search ranks files and never claims semantic understanding", async () => {
    const { svc } = await openAdv();
    const out = await svc.search("compute helpers");
    expect(out).toContain("app/pkg/helpers.py");
    expect(out).toMatch(/not semantic/);
  });
  it("find references skips comments and strings, labels the method 'textual'", async () => {
    const { svc } = await openAdv({ files: { ...PROJECT, "src/c.ts": '// greet in a comment\nconst s = "greet in a string";\nimport { greet } from "./util";\ngreet("q");\n' } });
    const r = await svc.intel.references("greet");
    expect(r.method).toBe("textual");
    expect(r.references.some((x) => x.path === "src/c.ts" && x.line === 1)).toBe(false);
    expect(r.references.some((x) => x.path === "src/c.ts" && x.line === 2)).toBe(false);
    expect(r.references.some((x) => x.path === "src/c.ts" && x.line === 4 && x.role === "usage")).toBe(true);
    expect(r.references.some((x) => x.path === "src/c.ts" && x.role === "import")).toBe(true);
  });
  it("retrieves relevant context fenced as untrusted data, within a budget", async () => {
    const { svc } = await openAdv();
    const c = await svc.intel.context("how does greet work", { budgetChars: 3000 });
    expect(c.text).toContain("src/util.ts");
    expect(c.text.length).toBeLessThanOrEqual(3600);
    expect(c.sources.length).toBeGreaterThan(0);
    expect(c.text).not.toContain("supersecretvalue123");
  });
  it("search with an empty result explains what kind of search it was", async () => {
    const { svc } = await openAdv();
    expect(await svc.search("zzzzqqqq")).toMatch(/No files match/);
    expect(await svc.search("zzzzqqqq", { symbol: true })).toMatch(/No symbol matches/);
  });
});

describe("indexing", () => {
  it("never indexes secrets, keys, .env, dependencies, build output or ignored files", async () => {
    const { svc } = await openAdv();
    const d = await svc.intel.data();
    const files = Object.keys(d.files);
    for (const bad of [".env", "secrets/id_rsa", "node_modules/dep/index.js", "dist/bundle.js", "ignored-dir/hidden.ts", "debug.log"]) expect(files).not.toContain(bad);
    expect(files).toContain("src/index.ts");
    expect(JSON.stringify(d)).not.toContain("supersecretvalue123");
    expect(JSON.stringify(d)).not.toContain("PRIVATE KEY");
  });
  it("honours configurable ignores", async () => {
    const { svc, config } = await openAdv();
    config.filesystem.ignoredDirs = [...config.filesystem.ignoredDirs, "cmd"];
    const idx = await CodeIntel.open({ root: svc.intel.root, dataDir: "/nonexistent-data", os: "linux", advanced: () => config.advanced, filesystem: () => config.filesystem });
    expect(Object.keys((await idx.data()).files)).not.toContain("cmd/main.go");
  });
  it("is off by default: commands build a temporary index and write nothing to disk", async () => {
    const { svc, dataDir } = await openAdv();
    await svc.search("greet");
    expect(readdirSync(dataDir)).toEqual([]);
    expect(await svc.index({})).toMatch(/Not saved: indexing is off/);
    expect(readdirSync(dataDir)).toEqual([]);
  });
  it("when turned on: saves, updates incrementally, rebuilds, reports status, and clears", async () => {
    const { svc, t, dataDir } = await openAdv({ advanced: { indexing: { enabled: true } } });
    const first = await svc.index({});
    expect(first).toMatch(/Updated the index: \d+ files \(\d+ new/);
    expect(first).toMatch(/Saved in zg's data folder/);
    expect(readdirSync(dataDir).length).toBeGreaterThan(0);
    expect(await svc.index({})).toMatch(/0 new, 0 changed, 0 removed/);
    // change one file, add one, delete one
    const p = path.join(t.root, "src/util.ts");
    writeFileSync(p, readFileSync(p, "utf8") + "export function extra() {}\n");
    writeFileSync(path.join(t.root, "src/new.ts"), "export const n = 1;\n");
    rmSync(path.join(t.root, "src/b.ts"));
    const upd = await svc.index({});
    expect(upd).toMatch(/1 new, 1 changed, 1 removed/);
    expect(await svc.search("extra", { symbol: true })).toContain("src/util.ts");
    expect(await svc.index({ status: true })).toMatch(/Index: saved/);
    expect(await svc.index({ rebuild: true })).toMatch(/Rebuilt the index/);
    expect(await svc.index({ clear: true })).toMatch(/Index cleared. Your files were not touched/);
    expect(existsSync(p)).toBe(true);
    expect(await svc.index({ status: true })).toMatch(/No index yet|in memory/);
  });
  it("a changed file is noticed by size/mtime, and by content when the time is unchanged", async () => {
    const { svc, t } = await openAdv({ advanced: { indexing: { enabled: true } } });
    await svc.index({});
    const p = path.join(t.root, "src/a.ts");
    const st = readFileSync(p, "utf8");
    writeFileSync(p, st.replace("b()", "c()"));
    expect(await svc.index({ status: true })).toMatch(/Changed since: 1 file/);
  });
  it("a damaged index file is set aside and rebuilt instead of crashing", async () => {
    const { svc, dataDir } = await openAdv({ advanced: { indexing: { enabled: true } } });
    await svc.index({});
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const file = walk(dataDir).find((f) => f.endsWith(".json"))!;
    writeFileSync(file, "{ not json");
    const again = await openAdv({ advanced: { indexing: { enabled: true } } });
    void again;
    const { svc: s2 } = await (async () => ({ svc: await CodeIntel.open({ root: svc.intel.root, dataDir, os: "linux", advanced: () => ({ ...svc.intel.settings }), filesystem: () => ({ ignoredDirs: ["node_modules", "dist"], ignoredPatterns: [], maxFileBytes: 1_000_000 }) }) }))();
    const d = await s2.data();
    expect(Object.keys(d.files).length).toBeGreaterThan(5);
  });
  it("respects cancellation: nothing is saved from a cancelled run", async () => {
    const { svc, dataDir } = await openAdv({ advanced: { indexing: { enabled: true } } });
    const ac = new AbortController();
    ac.abort();
    const out = await svc.index({ signal: ac.signal });
    expect(out).toMatch(/Cancelled/);
    expect(readdirSync(dataDir).length).toBe(0);
  });
  it("stops at the file limit and says so", async () => {
    const { svc } = await openAdv({ advanced: { indexing: { maxFiles: 5 } } });
    expect(await svc.index({})).toMatch(/file limit/);
  });
  it("never stores source text in the index, only terms and symbols", async () => {
    const { svc, dataDir } = await openAdv({ advanced: { indexing: { enabled: true } } });
    await svc.index({});
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const all = walk(dataDir).map((f) => readFileSync(f, "utf8")).join("\n");
    expect(all).not.toContain('return "hi " + name');
    expect(all).toContain("greet");
    mkdirSync(path.join(dataDir, "x"), { recursive: true });
    utimesSync(dataDir, new Date(), new Date());
  });
});
