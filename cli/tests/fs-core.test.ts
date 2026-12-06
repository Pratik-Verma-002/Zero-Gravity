import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FsError } from "../src/filesystem/filesystem-errors";
import { PathValidator } from "../src/filesystem/path-validator";
import { IgnoreRules } from "../src/filesystem/ignore-manager";
import { sensitiveReason } from "../src/filesystem/sensitive-files";
import { detectProject, findProjectRoot } from "../src/filesystem/project-scanner";
import { UserApproval } from "../src/filesystem/fs-permissions";
import { cleanupAll, openFs, tmpWorkspace } from "./helpers/fs-fixtures";

afterAll(cleanupAll);

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return e instanceof FsError ? e.code : `other:${String(e)}`;
  }
};
const readF = (t: { root: string }, rel: string) => readFileSync(path.join(t.root, rel), "utf8");
const approve = (id: string, del = false) => UserApproval.grant(id, del);

describe("path validation (traversal, absolute paths, symlinks)", () => {
  it("accepts relative paths, normalises them and strips ./", async () => {
    const t = tmpWorkspace({ "src/a.ts": "x" });
    const v = await PathValidator.create(t.root);
    expect(v.lexical("./src//a.ts")).toBe("src/a.ts");
    expect(v.lexical("src\\a.ts")).toBe("src/a.ts");
    expect(v.lexical(path.join(t.root, "src", "a.ts"))).toBe("src/a.ts");
    expect((await v.resolveExisting("src/a.ts")).rel).toBe("src/a.ts");
  });
  it("rejects traversal, outside absolute paths, ~, URLs, drives, control chars and device names", async () => {
    const t = tmpWorkspace();
    const v = await PathValidator.create(t.root);
    const bad: [string, string][] = [["../outside/outside.txt", "outside-workspace"], ["a/../../x", "outside-workspace"], [path.join(t.outside, "outside.txt"), "outside-workspace"], ["/etc/passwd", "outside-workspace"], ["~/x", "outside-workspace"], ["https://x.y/z", "invalid-path"], ["C:foo", "invalid-path"], ["a\u0000b", "invalid-path"], ["", "invalid-path"], ["src/CON", "invalid-path"], ["a/b.", "invalid-path"]];
    for (const [p, c] of bad) {
      let got = "none";
      try {
        v.lexical(p);
      } catch (e) {
        got = (e as FsError).code;
      }
      expect(`${JSON.stringify(p)} -> ${got}`).toBe(`${JSON.stringify(p)} -> ${c}`);
    }
  });
  it("is not fooled by a sibling folder whose name starts with the root's name", async () => {
    const t = tmpWorkspace();
    mkdirSync(`${t.root}-evil`, { recursive: true });
    writeFileSync(path.join(`${t.root}-evil`, "x.txt"), "no");
    const v = await PathValidator.create(t.root);
    expect(await code(v.resolveExisting(path.join(`${t.root}-evil`, "x.txt")))).toBe("outside-workspace");
  });
  it("refuses the filesystem root and a missing folder as the workspace", async () => {
    expect(await code(PathValidator.create(path.parse(process.cwd()).root))).toBe("unusable-root");
    expect(await code(PathValidator.create("/definitely/not/here"))).toBe("unusable-root");
  });
  it("does not follow a symlink that leaves the workspace (file and folder)", async () => {
    const t = tmpWorkspace({ "ok.txt": "fine" });
    symlinkSync(path.join(t.outside, "outside.txt"), path.join(t.root, "link.txt"));
    symlinkSync(t.outside, path.join(t.root, "linkdir"));
    const v = await PathValidator.create(t.root);
    expect(await code(v.resolveExisting("link.txt"))).toBe("symlink");
    expect(await code(v.resolveExisting("linkdir/outside.txt"))).toBe("symlink");
    expect(await code(v.resolveForWrite("linkdir/new.txt", { mustExist: false }))).toBe("symlink");
    expect(await code(v.resolveExisting("ok.txt"))).toBe("no error");
  });
  it("allows an internal symlink for reading but never writes through a link", async () => {
    const t = tmpWorkspace({ "real.txt": "r" });
    symlinkSync(path.join(t.root, "real.txt"), path.join(t.root, "alias.txt"));
    const v = await PathValidator.create(t.root);
    expect(await code(v.resolveExisting("alias.txt"))).toBe("no error");
    expect(await code(v.resolveForWrite("alias.txt", { mustExist: true }))).toBe("symlink");
  });
  it("a link to a sensitive file inside the project is still refused", async () => {
    const t = tmpWorkspace({ ".env": "SECRET=1" });
    symlinkSync(path.join(t.root, ".env"), path.join(t.root, "innocent.txt"));
    const v = await PathValidator.create(t.root);
    expect(await code(v.resolveExisting("innocent.txt"))).toBe("sensitive");
  });
});

describe("sensitive files", () => {
  it("flags secrets and allows ordinary and example files", () => {
    for (const p of [".env", ".env.local", ".env.production", "a/b/.env", "server.pem", "x/tls.key", "id_rsa", "home/.ssh/config", "credentials.json", "secrets.yaml", ".npmrc", "svc/service-account-prod.json", "terraform.tfstate", "app.keystore", ".aws/credentials", "prod.env"]) expect(`${p}:${sensitiveReason(p) !== null}`).toBe(`${p}:true`);
    for (const p of [".env.example", ".env.sample", "src/app.ts", "README.md", "keyboard.ts", "environment.ts", "docs/credentials-guide.md".replace("credentials-guide", "guide")]) expect(`${p}:${sensitiveReason(p) !== null}`).toBe(`${p}:false`);
    expect(sensitiveReason("ID_RSA")).not.toBeNull();
  });
});

describe("ignore rules", () => {
  const r = (lines: string, defaults = true) => {
    const x = new IgnoreRules(defaults);
    x.addFile("", lines);
    return x;
  };
  it("always ignores .git and node_modules, even if negated", () => {
    const x = r("!node_modules\n!.git");
    expect(x.ignored("node_modules", true)).toBe(true);
    expect(x.ignored("a/node_modules/x.js", false)).toBe(true);
    expect(x.ignored(".git/config", false)).toBe(true);
  });
  it("applies defaults (dist, build, coverage) and gitignore syntax", () => {
    const x = r("*.log\n/secret-dir/\n!keep.log\ntmp/\n**/gen/*.ts\n# comment\n\n");
    expect(x.ignored("dist/a.js", false)).toBe(true);
    expect(x.ignored("build", true)).toBe(true);
    expect(x.ignored("coverage/lcov.info", false)).toBe(true);
    expect(x.ignored("a/b/debug.log", false)).toBe(true);
    expect(x.ignored("keep.log", false)).toBe(false);
    expect(x.ignored("secret-dir/x", false)).toBe(true);
    expect(x.ignored("a/secret-dir/x", false)).toBe(false);
    expect(x.ignored("tmp", true)).toBe(true);
    expect(x.ignored("tmp", false)).toBe(false);
    expect(x.ignored("src/gen/out.ts", false)).toBe(true);
    expect(x.ignored("src/app.ts", false)).toBe(false);
  });
  it("scopes nested ignore files to their folder", () => {
    const x = new IgnoreRules(false);
    x.addFile("pkg", "*.tmp");
    expect(x.ignored("pkg/a.tmp", false)).toBe(true);
    expect(x.ignored("other/a.tmp", false)).toBe(false);
  });
});

describe("project discovery and tree", () => {
  it("recognises project types, source dirs and config files", async () => {
    const t = tmpWorkspace({ "package.json": "{}", "tsconfig.json": "{}", "src/index.ts": "", "pyproject.toml": "", "Cargo.toml": "", "go.mod": "", "requirements.txt": "", "settings.gradle": "", "app/build.gradle": "", "tests/a.test.ts": "" });
    const p = await detectProject(t.root);
    for (const ty of ["Node.js", "TypeScript", "Python", "Rust", "Go", "Android (Gradle)"]) expect(p.types).toContain(ty);
    expect(p.sourceDirs).toContain("src");
    expect(p.configFiles).toContain("tsconfig.json");
    expect(p.recognized).toBe(true);
  });
  it("does not call an arbitrary folder a project", async () => {
    const t = tmpWorkspace({ "notes/a.txt": "hi" });
    const p = await detectProject(t.root);
    expect(p.recognized).toBe(false);
    expect(p.types).toEqual([]);
  });
  it("finds the nearest project root and never climbs to home or /", async () => {
    const t = tmpWorkspace({ "package.json": "{}", "src/deep/x.ts": "" });
    const r = await findProjectRoot(path.join(t.root, "src", "deep"), path.dirname(path.dirname(t.root)));
    expect(r).toEqual({ root: t.root, detected: true });
    const none = tmpWorkspace({ "a/b/c.txt": "" });
    const r2 = await findProjectRoot(path.join(none.root, "a"), "/nonexistent-home");
    expect(r2.detected).toBe(false);
    expect(r2.root).toBe(path.join(none.root, "a"));
    // a marker in the home directory itself is not treated as a project
    const home = tmpWorkspace({ "package.json": "{}", "docs/x.md": "" });
    expect((await findProjectRoot(path.join(home.root, "docs"), home.root)).detected).toBe(false);
  });
  it("renders a deterministic tree that skips ignored folders, marks links and protected files, and never follows links", async () => {
    const t = tmpWorkspace({ "package.json": "{}", "src/b.ts": "", "src/a.ts": "", "node_modules/x/i.js": "", "dist/o.js": "", ".env": "S=1", ".gitignore": "ignored.txt\n", "ignored.txt": "" });
    symlinkSync(t.outside, path.join(t.root, "out-link"));
    const fs = await openFs(t);
    const tree = await fs.tree({ unicode: true });
    const text = tree.lines.join("\n");
    expect(text).toContain("src/");
    expect(text.indexOf("a.ts")).toBeLessThan(text.indexOf("b.ts"));
    expect(text).not.toContain("node_modules");
    expect(text).not.toContain("dist");
    expect(text).not.toContain("ignored.txt");
    expect(text).toContain(".env (protected)");
    expect(text).toContain("out-link (link, not followed)");
    expect(text).not.toContain("outside.txt");
    expect((await fs.tree({ unicode: false })).lines.join("\n")).toContain("|--");
    expect((await fs.tree({ unicode: true })).lines).toEqual(tree.lines);
  });
  it("limits entries and depth", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`d/f${String(i).padStart(2, "0")}.txt`] = "";
    files["a/b/c/d/e/deep.txt"] = "";
    const fs = await openFs(tmpWorkspace(files));
    const small = await fs.tree({ unicode: true, maxEntries: 10 });
    expect(small.truncated).toBe(true);
    const shallow = await fs.tree({ unicode: true, maxDepth: 2 });
    expect(shallow.lines.join("\n")).not.toContain("deep.txt");
  });
  it("lists a sub-folder with paths relative to it", async () => {
    const fs = await openFs(tmpWorkspace({ "src/a.ts": "", "src/lib/b.ts": "", "x.txt": "" }));
    const t = await fs.tree({ unicode: true, under: "src" });
    expect(t.lines[0]).toBe("src/");
    expect(t.lines.join("\n")).toContain("lib/");
    expect(t.lines.join("\n")).not.toContain("x.txt");
  });
});

describe("reading files", () => {
  it("reads whole files and line ranges with line numbers", async () => {
    const t = tmpWorkspace({ "a.txt": "one\ntwo\nthree\nfour\n" });
    const fs = await openFs(t);
    const all = await fs.read("a.txt");
    expect(all.totalLines).toBe(4);
    expect(all.content).toContain("1  one");
    const r = await fs.read("a.txt", { range: { start: 2, end: 3 } });
    expect(r.content).toBe("2  two\n3  three");
    expect([r.startLine, r.endLine]).toEqual([2, 3]);
    expect(await code(fs.read("a.txt", { range: { start: 9, end: 10 } }))).toBe("invalid-operation");
    expect(await code(fs.read("a.txt", { range: { start: 3, end: 2 } }))).toBe("invalid-operation");
  });
  it("refuses files over the size limit but allows a range of them without loading the whole file", async () => {
    const big = Array.from({ length: 5_000 }, (_, i) => `line ${i + 1}`).join("\n");
    const t = tmpWorkspace({ "big.txt": big });
    const fs = await openFs(t, { fs: { maxFileBytes: 1_024 } });
    expect(await code(fs.read("big.txt"))).toBe("too-large");
    const r = await fs.read("big.txt", { range: { start: 4_000, end: 4_002 } });
    expect(r.content).toContain("line 4000");
    expect(r.hash).toBeNull();
  });
  it("detects binary files and invalid UTF-8, and handles missing files and directories", async () => {
    const t = tmpWorkspace({ "bin.dat": Buffer.from([1, 2, 0, 3, 4]), "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]), "dir/x.txt": "x" });
    const fs = await openFs(t);
    expect(await code(fs.read("bin.dat"))).toBe("binary");
    expect(await code(fs.read("latin1.txt"))).toBe("invalid-encoding");
    expect(await code(fs.read("nope.txt"))).toBe("not-found");
    expect(await code(fs.read("dir"))).toBe("is-directory");
  });
  // Unix file permissions: chmod 000 does not block reading on Windows
  it.skipIf(process.platform === "win32")("reports permission errors clearly (when not running as root)", async () => {
    if (process.getuid?.() === 0) return;
    const t = tmpWorkspace({ "locked.txt": "x" });
    chmodSync(path.join(t.root, "locked.txt"), 0o000);
    expect(await code((await openFs(t)).read("locked.txt"))).toBe("permission");
  });
  it("handles CRLF files and BOMs when reading", async () => {
    const t = tmpWorkspace({ "w.txt": "a\r\nb\r\n", "bom.txt": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("hi\n")]) });
    const fs = await openFs(t);
    const w = await fs.read("w.txt");
    expect([w.eol, w.totalLines, w.content]).toEqual(["crlf", 2, "1  a\n2  b"]);
    expect((await fs.read("bom.txt")).bom).toBe(true);
  });
  it("protects sensitive files by default and only an explicit user flag allows reading", async () => {
    const t = tmpWorkspace({ ".env": "API_KEY=abc", "keys/server.pem": "-----BEGIN-----" });
    const fs = await openFs(t);
    expect(await code(fs.read(".env"))).toBe("sensitive");
    expect(await code(fs.readForModel(".env"))).toBe("sensitive");
    expect(await code(fs.read("keys/server.pem"))).toBe("sensitive");
    expect((await fs.read(".env", { allowSensitive: true })).content).toContain("API_KEY");
  });
  it("cannot read outside the workspace", async () => {
    const t = tmpWorkspace();
    const fs = await openFs(t);
    expect(await code(fs.read("../outside/outside.txt"))).toBe("outside-workspace");
    expect(await code(fs.read(path.join(t.outside, "outside.txt")))).toBe("outside-workspace");
  });
  it("read permission can be switched off", async () => {
    const fs = await openFs(tmpWorkspace({ "a.txt": "x" }), { fs: { permissions: { ...(await import("../src/config/schema")).defaultConfig().filesystem.permissions, read: "deny" } } });
    expect(await code(fs.read("a.txt"))).toBe("denied");
  });
});

describe("searching", () => {
  const files = { "src/app.ts": "const Hello = 1;\nconsole.log('hello');\n", "src/util.ts": "export const x = 1;\n", "docs/readme.md": "Hello docs\n", "bin.dat": Buffer.from([0, 1, 2, 104, 101, 108, 108, 111]), ".env": "HELLO=secret", "node_modules/p/i.js": "hello", "dist/o.js": "hello", "src/big.ts": "hello ".repeat(2_000), "keys/a.pem": "hello" };
  it("finds text with path and line, case-insensitive by default and case-sensitive on request", async () => {
    const fs = await openFs(tmpWorkspace(files));
    const r = await fs.search("hello", { mode: "text" });
    const hits = r.matches.map((m) => `${m.path}:${m.line}`);
    expect(hits).toEqual(["docs/readme.md:1", "src/app.ts:1", "src/app.ts:2", "src/big.ts:1"]);
    const cs = await fs.search("Hello", { mode: "text", caseSensitive: true });
    expect(cs.matches.map((m) => `${m.path}:${m.line}`)).toEqual(["docs/readme.md:1", "src/app.ts:1"]);
  });
  it("skips binary, protected, ignored and oversized files and says so", async () => {
    const fs = await openFs(tmpWorkspace(files), { fs: { maxFileBytes: 5_000 } });
    const r = await fs.search("hello", { mode: "text" });
    expect(r.matches.some((m) => /env|node_modules|dist|bin\.dat|pem/.test(m.path))).toBe(false);
    expect(r.skipped.binary).toBe(1);
    expect(r.skipped.protected).toBeGreaterThanOrEqual(2);
    expect(r.skipped.tooLarge).toBe(1);
  });
  it("searches by filename, glob and extension", async () => {
    const fs = await openFs(tmpWorkspace(files));
    expect((await fs.search("util", { mode: "name" })).matches.map((m) => m.path)).toEqual(["src/util.ts"]);
    expect((await fs.search("*.md", { mode: "name" })).matches.map((m) => m.path)).toEqual(["docs/readme.md"]);
    expect((await fs.search("ts", { mode: "ext" })).matches.map((m) => m.path)).toEqual(["src/app.ts", "src/big.ts", "src/util.ts"]);
    expect((await fs.search(".md", { mode: "ext" })).matches).toHaveLength(1);
  });
  it("honours result limits, folder scope and exclusions", async () => {
    const fs = await openFs(tmpWorkspace(files));
    const limited = await fs.search("hello", { mode: "text", maxResults: 1 });
    expect(limited.matches).toHaveLength(1);
    expect(limited.truncated).toBe(true);
    expect((await fs.search("hello", { mode: "text", under: "docs" })).matches.map((m) => m.path)).toEqual(["docs/readme.md"]);
    expect((await fs.search("hello", { mode: "text", exclude: ["*.md"] })).matches.map((m) => m.path)).not.toContain("docs/readme.md");
  });
  it("respects .gitignore, .zgignore and configured exclusions", async () => {
    const t = tmpWorkspace({ ".gitignore": "gen/\n", ".zgignore": "*.snap\n", "gen/a.ts": "needle", "t.snap": "needle", "extra/b.ts": "needle", "pat.tmp": "needle", "ok.ts": "needle" });
    const fs = await openFs(t, { fs: { ignoredDirs: ["extra"], ignoredPatterns: ["*.tmp"] } });
    expect((await fs.search("needle", { mode: "text" })).matches.map((m) => m.path)).toEqual(["ok.ts"]);
  });
  it("does not follow symlinks out of the workspace and redacts secrets in results", async () => {
    const t = tmpWorkspace({ "a.ts": "const k = 'sk-abcdefghijklmnopqrstuvwx'; // TOP SECRET" });
    symlinkSync(t.outside, path.join(t.root, "out"));
    const fs = await openFs(t);
    const r = await fs.search("TOP SECRET", { mode: "text" });
    expect(r.matches.map((m) => m.path)).toEqual(["a.ts"]);
    expect(JSON.stringify(r)).not.toContain("sk-abcdefghijklmnopqrstuvwx");
  });
  it("rejects empty or huge queries and treats regex characters literally", async () => {
    const fs = await openFs(tmpWorkspace({ "a.txt": "a.*b (c) [d]\n" }));
    expect(await code(fs.search("  ", { mode: "text" }))).toBe("invalid-operation");
    expect(await code(fs.search("x".repeat(201), { mode: "text" }))).toBe("invalid-operation");
    expect((await fs.search("a.*b (c) [d]", { mode: "text" })).matches).toHaveLength(1);
  });
  it("search permission can be switched off", async () => {
    const base = (await import("../src/config/schema")).defaultConfig().filesystem.permissions;
    const fs = await openFs(tmpWorkspace({ "a.txt": "x" }), { fs: { permissions: { ...base, search: "deny" } } });
    expect(await code(fs.search("x", { mode: "text" }))).toBe("denied");
  });
});

describe("creating files", () => {
  it("previews first (nothing on disk), then creates only after approval and reports it", async () => {
    const t = tmpWorkspace({ "src/a.ts": "x" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "create", path: "src/new.ts", content: "export const a = 1;\n" }]);
    expect(existsSync(path.join(t.root, "src/new.ts"))).toBe(false);
    expect(set.changes[0]?.diff).toContain("+export const a = 1;");
    expect(set.totals).toMatchObject({ created: 1, added: 1 });
    expect(await code(fs.apply(set, undefined as never))).toBe("not-approved");
    expect(await code(fs.apply(set, approve("cs-other")))).toBe("not-approved");
    expect(existsSync(path.join(t.root, "src/new.ts"))).toBe(false);
    const res = await fs.apply(set, approve(set.id));
    expect(readF(t, "src/new.ts")).toBe("export const a = 1;\n");
    expect(res.applied).toEqual([{ kind: "create", path: "src/new.ts", added: 1, removed: 0, bytes: 20 }]);
  });
  it("never overwrites an existing file", async () => {
    const t = tmpWorkspace({ "a.txt": "keep" });
    const fs = await openFs(t);
    expect(await code(fs.plan([{ op: "create", path: "a.txt", content: "new" }]))).toBe("exists");
    expect(readF(t, "a.txt")).toBe("keep");
  });
  it("detects a file that appeared between preview and apply", async () => {
    const t = tmpWorkspace();
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "create", path: "race.txt", content: "mine" }]);
    writeFileSync(path.join(t.root, "race.txt"), "theirs");
    expect(await code(fs.apply(set, approve(set.id)))).toBe("stale");
    expect(readF(t, "race.txt")).toBe("theirs");
  });
  it("creates parent folders only when asked, shows them, and undoes them on restore", async () => {
    const t = tmpWorkspace();
    const fs = await openFs(t);
    expect(await code(fs.plan([{ op: "create", path: "a/b/c.txt", content: "x" }]))).toBe("invalid-operation");
    const set = await fs.plan([{ op: "create", path: "a/b/c.txt", content: "x", createParents: true }]);
    expect(set.changes[0]).toMatchObject({ parentsToCreate: ["a", "a/b"] });
    const res = await fs.apply(set, approve(set.id));
    expect(readF(t, "a/b/c.txt")).toBe("x");
    const restored = await fs.restore(res.backup!.id, true);
    expect(restored.restored).toBe(true);
    expect(existsSync(path.join(t.root, "a"))).toBe(false);
  });
  it("blocks paths outside the workspace, protected folders, sensitive names, NUL content and oversize content", async () => {
    const t = tmpWorkspace();
    const fs = await openFs(t, { fs: { maxFileBytes: 1_024 } });
    const c = (p: string, content = "x") => code(fs.plan([{ op: "create", path: p, content }]));
    expect(await c("../outside/x.txt")).toBe("outside-workspace");
    expect(await c(path.join(t.outside, "x.txt"))).toBe("outside-workspace");
    expect(await c(".env")).toBe("sensitive");
    expect(await c("keys/id_rsa")).toBe("sensitive");
    expect(["protected", "sensitive"]).toContain(await c(".git/x"));
    expect(await c("node_modules/x/i.js")).toBe("protected");
    expect(await c("a.txt", "bin\u0000ary")).toBe("binary");
    expect(await c("a.txt", "x".repeat(2_000))).toBe("too-large");
  });
  it("cannot create through a symlinked folder that points outside", async () => {
    const t = tmpWorkspace();
    symlinkSync(t.outside, path.join(t.root, "escape"));
    const fs = await openFs(t);
    expect(await code(fs.plan([{ op: "create", path: "escape/pwned.txt", content: "x" }]))).toBe("symlink");
    expect(existsSync(path.join(t.outside, "pwned.txt"))).toBe(false);
  });
  it("revalidates at apply time: a link swapped in after the preview is refused", async () => {
    const t = tmpWorkspace({ "dir/keep.txt": "k" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "create", path: "dir/new.txt", content: "x" }]);
    const { rmSync, renameSync } = await import("node:fs");
    renameSync(path.join(t.root, "dir"), path.join(t.root, "dir-moved"));
    symlinkSync(t.outside, path.join(t.root, "dir"));
    expect(await code(fs.apply(set, approve(set.id)))).toBe("symlink");
    expect(existsSync(path.join(t.outside, "new.txt"))).toBe(false);
    rmSync(path.join(t.root, "dir"));
  });
});

describe("editing files", () => {
  const base = "line1\nline2\nline3\nline2\n";
  const edit = (path_: string, edits: unknown[]) => [{ op: "edit", path: path_, edits }];
  it("targeted replacement, with a correct unified diff and exact counts", async () => {
    const t = tmpWorkspace({ "a.txt": base });
    const fs = await openFs(t);
    const set = await fs.plan(edit("a.txt", [{ type: "replace-text", find: "line3", replace: "THREE\nextra" }]));
    expect(set.changes[0]?.diff).toBe(["--- a/a.txt", "+++ b/a.txt", "@@ -1,4 +1,5 @@", " line1", " line2", "-line3", "+THREE", "+extra", " line2"].join("\n"));
    expect(set.totals).toMatchObject({ modified: 1, added: 2, removed: 1 });
    await fs.apply(set, approve(set.id));
    expect(readF(t, "a.txt")).toBe("line1\nline2\nTHREE\nextra\nline2\n");
  });
  it("rejects ambiguous replacements, missing text, and no-op edits", async () => {
    const fs = await openFs(tmpWorkspace({ "a.txt": base }));
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-text", find: "line2", replace: "X" }])))).toBe("ambiguous");
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-text", find: "nothere", replace: "X" }])))).toBe("no-match");
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-text", find: "line1", replace: "line1" }])))).toBe("no-change");
    const all = await fs.plan(edit("a.txt", [{ type: "replace-text", find: "line2", replace: "X", all: true }]));
    expect(all.totals.added).toBe(2);
  });
  it("line edits: replace, insert, delete, several at once against the original numbering", async () => {
    const t = tmpWorkspace({ "a.txt": "a\nb\nc\nd\ne\n" });
    const fs = await openFs(t);
    const set = await fs.plan(edit("a.txt", [{ type: "replace-lines", startLine: 2, endLine: 2, expected: "b", text: "B1\nB2" }, { type: "delete-lines", startLine: 4, endLine: 4, expected: "d" }, { type: "insert-lines", afterLine: 0, text: "top" }, { type: "insert-lines", afterLine: 5, text: "bottom" }]));
    await fs.apply(set, approve(set.id));
    expect(readF(t, "a.txt")).toBe("top\na\nB1\nB2\nc\ne\nbottom\n");
  });
  it("line edits reject wrong expected text, overlap, out-of-range lines and mixing with text edits", async () => {
    const fs = await openFs(tmpWorkspace({ "a.txt": "a\nb\nc\n" }));
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-lines", startLine: 2, endLine: 2, expected: "zzz", text: "x" }])))).toBe("no-match");
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-lines", startLine: 1, endLine: 2, expected: "a\nb", text: "x" }, { type: "delete-lines", startLine: 2, endLine: 3, expected: "b\nc" }])))).toBe("invalid-operation");
    expect(await code(fs.plan(edit("a.txt", [{ type: "delete-lines", startLine: 3, endLine: 9, expected: "c" }])))).toBe("no-match");
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-text", find: "a", replace: "x" }, { type: "insert-lines", afterLine: 1, text: "y" }])))).toBe("unsupported");
  });
  it("full replacement works but an empty replacement of a non-empty file is refused", async () => {
    const t = tmpWorkspace({ "a.txt": "old\n" });
    const fs = await openFs(t);
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-file", content: "" }])))).toBe("invalid-operation");
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-file", content: "  \n" }])))).toBe("empty-replacement");
    expect(await code(fs.plan(edit("a.txt", [{ type: "replace-lines", startLine: 1, endLine: 1, expected: "old", text: "" }])))).toBe("empty-replacement");
    const set = await fs.plan(edit("a.txt", [{ type: "replace-file", content: "new\n" }]));
    await fs.apply(set, approve(set.id));
    expect(readF(t, "a.txt")).toBe("new\n");
  });
  it("detects stale edits: the file changed after the preview is never overwritten", async () => {
    const t = tmpWorkspace({ "a.txt": base });
    const fs = await openFs(t);
    const set = await fs.plan(edit("a.txt", [{ type: "replace-text", find: "line3", replace: "X" }]));
    writeFileSync(path.join(t.root, "a.txt"), "user changed this\n");
    expect(await code(fs.apply(set, approve(set.id)))).toBe("stale");
    expect(readF(t, "a.txt")).toBe("user changed this\n");
    expect(readdirSync(t.root).filter((n) => n.startsWith(".zg-tmp"))).toEqual([]);
  });
  it("preserves CRLF line endings, a BOM, the file mode and a missing final newline", async () => {
    const t = tmpWorkspace({ "w.txt": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a\r\nb\r\nc")]), "run.sh": "echo 1\n" });
    chmodSync(path.join(t.root, "run.sh"), 0o755);
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "edit", path: "w.txt", edits: [{ type: "replace-text", find: "b", replace: "B\nB2" }] }, { op: "edit", path: "run.sh", edits: [{ type: "replace-text", find: "echo 1", replace: "echo 2" }] }]);
    await fs.apply(set, approve(set.id));
    const raw = readFileSync(path.join(t.root, "w.txt"));
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(raw.subarray(3).toString()).toBe("a\r\nB\r\nB2\r\nc");
    if (process.platform !== "win32") expect(statSync(path.join(t.root, "run.sh")).mode & 0o777).toBe(0o755);
  });
  it("refuses binary and non-UTF-8 files, protected targets and missing files", async () => {
    const t = tmpWorkspace({ "b.bin": Buffer.from([0, 1, 2]), "l.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x61, 0x75, 0x20, 0x6c, 0x61, 0x69, 0x74, 0x0a]), ".env": "A=1" });
    const fs = await openFs(t);
    const e = (p: string) => code(fs.plan(edit(p, [{ type: "replace-text", find: "a", replace: "b" }])));
    expect(await e("b.bin")).toBe("binary");
    expect(await e("l.txt")).toBe("invalid-encoding");
    expect(await e(".env")).toBe("sensitive");
    expect(await e("missing.txt")).toBe("not-found");
    expect(await e("../outside/outside.txt")).toBe("outside-workspace");
  });
  it("refuses a second operation on the same file in one change set, and malformed operations", async () => {
    const fs = await openFs(tmpWorkspace({ "a.txt": "a\n" }));
    expect(await code(fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "a", replace: "b" }] }, { op: "delete", path: "a.txt" }]))).toBe("invalid-operation");
    expect(await code(fs.plan([{ op: "format-disk" }]))).toBe("invalid-operation");
    expect(await code(fs.plan([]))).toBe("invalid-operation");
    expect(await code(fs.plan("rm -rf /"))).toBe("invalid-operation");
    expect(await code(fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "a", replace: "b", extra: 1 }] }]))).toBe("invalid-operation");
  });
  it("write permissions: read-only mode and per-category deny block planning", async () => {
    const t = tmpWorkspace({ "a.txt": "a\n" });
    const ro = await openFs(t, { mode: "read-only" });
    expect(await code(ro.plan(edit("a.txt", [{ type: "replace-text", find: "a", replace: "b" }])))).toBe("denied");
    const perms = (await import("../src/config/schema")).defaultConfig().filesystem.permissions;
    const noEdit = await openFs(t, { fs: { permissions: { ...perms, edit: "deny" } } });
    expect(await code(noEdit.plan(edit("a.txt", [{ type: "replace-text", find: "a", replace: "b" }])))).toBe("denied");
    expect(await code(noEdit.plan([{ op: "create", path: "n.txt", content: "x" }]))).toBe("no error");
    expect(noEdit.permissions.decide("read_file").status).toBe("allow");
    expect(ro.permissions.decide("read_file").status).toBe("allow");
    expect(ro.permissions.decide("delete_file").status).toBe("deny");
  });
});

describe("delete, rename and move", () => {
  it("deleting needs the stronger confirmation, backs up the file and can be restored", async () => {
    const t = tmpWorkspace({ "old.txt": "precious\n" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "delete", path: "old.txt" }]);
    expect(set.needsDeleteConfirmation).toBe(true);
    expect(set.changes[0]?.diff).toContain("-precious");
    expect(await code(fs.apply(set, approve(set.id, false)))).toBe("not-approved");
    expect(existsSync(path.join(t.root, "old.txt"))).toBe(true);
    const res = await fs.apply(set, approve(set.id, true));
    expect(existsSync(path.join(t.root, "old.txt"))).toBe(false);
    expect(res.backup?.id).toMatch(/^op-/);
    const preview = await fs.restore(res.backup!.id, false);
    expect(preview).toMatchObject({ restored: false, conflicts: 0 });
    expect(existsSync(path.join(t.root, "old.txt"))).toBe(false);
    await fs.restore(res.backup!.id, true);
    expect(readF(t, "old.txt")).toBe("precious\n");
  });
  it("never deletes folders, symlinks, protected files or files outside the workspace", async () => {
    const t = tmpWorkspace({ "d/x.txt": "x", ".env": "S=1", "node_modules/a.js": "x" });
    symlinkSync(path.join(t.outside, "outside.txt"), path.join(t.root, "l.txt"));
    const fs = await openFs(t);
    const d = (p: string) => code(fs.plan([{ op: "delete", path: p }]));
    expect(await d("d")).toBe("is-directory");
    expect(await d("l.txt")).toBe("symlink");
    expect(await d(".env")).toBe("sensitive");
    expect(await d("node_modules/a.js")).toBe("protected");
    expect(await d("../outside/outside.txt")).toBe("outside-workspace");
    expect(await d("missing.txt")).toBe("not-found");
    expect(existsSync(path.join(t.outside, "outside.txt"))).toBe(true);
  });
  it("detects a file edited after the delete preview", async () => {
    const t = tmpWorkspace({ "a.txt": "v1" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "delete", path: "a.txt" }]);
    writeFileSync(path.join(t.root, "a.txt"), "v2 (user work)");
    expect(await code(fs.apply(set, approve(set.id, true)))).toBe("stale");
    expect(readF(t, "a.txt")).toBe("v2 (user work)");
  });
  it("renames and moves with preview, conflict checks and restore", async () => {
    const t = tmpWorkspace({ "a.txt": "A", "src/b.txt": "B", "src/c.txt": "C" });
    const fs = await openFs(t);
    expect(await code(fs.plan([{ op: "rename", from: "a.txt", to: "src/a.txt" }]))).toBe("invalid-operation");
    expect(await code(fs.plan([{ op: "move", from: "src/b.txt", to: "src/z.txt" }]))).toBe("invalid-operation");
    expect(await code(fs.plan([{ op: "rename", from: "src/b.txt", to: "src/c.txt" }]))).toBe("exists");
    expect(await code(fs.plan([{ op: "move", from: "a.txt", to: "nodir/a.txt" }]))).toBe("invalid-operation");
    expect(await code(fs.plan([{ op: "move", from: "a.txt", to: "../outside/a.txt" }]))).toBe("outside-workspace");
    expect(await code(fs.plan([{ op: "move", from: "a.txt", to: "node_modules/a.txt" }]))).toBe("protected");
    expect(await code(fs.plan([{ op: "rename", from: "a.txt", to: ".env" }]))).toBe("sensitive");
    const set = await fs.plan([{ op: "rename", from: "src/b.txt", to: "src/b2.txt" }, { op: "move", from: "a.txt", to: "moved/a.txt", createParents: true }]);
    expect(set.changes.map((c) => c.diff)).toEqual(["rename src/b.txt -> src/b2.txt", "move a.txt -> moved/a.txt"]);
    expect(existsSync(path.join(t.root, "a.txt"))).toBe(true);
    const res = await fs.apply(set, approve(set.id));
    expect(readF(t, "src/b2.txt")).toBe("B");
    expect(readF(t, "moved/a.txt")).toBe("A");
    expect(res.applied.map((a) => a.kind)).toEqual(["rename", "move"]);
    await fs.restore(res.backup!.id, true);
    expect(readF(t, "a.txt")).toBe("A");
    expect(readF(t, "src/b.txt")).toBe("B");
    expect(existsSync(path.join(t.root, "moved"))).toBe(false);
  });
  it("rename and move permissions are separate categories", async () => {
    const perms = (await import("../src/config/schema")).defaultConfig().filesystem.permissions;
    const t = tmpWorkspace({ "a.txt": "A", "d/x": "" });
    const fs = await openFs(t, { fs: { permissions: { ...perms, move: "deny" } } });
    expect(await code(fs.plan([{ op: "move", from: "a.txt", to: "d/a.txt" }]))).toBe("denied");
    expect(await code(fs.plan([{ op: "rename", from: "a.txt", to: "b.txt" }]))).toBe("no error");
  });
});

describe("backups, rollback and restore", () => {
  it("backs up originals under the data folder (not the project), with owner-only permissions and no overwrite", async () => {
    const t = tmpWorkspace({ "a.txt": "original\n" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "original", replace: "changed" }] }]);
    const res = await fs.apply(set, approve(set.id));
    expect(res.backup!.location.startsWith(t.data)).toBe(true);
    expect(res.backup!.location.startsWith(t.root)).toBe(false);
    const files = readdirSync(res.backup!.location);
    expect(files).toContain("manifest.json");
    expect(readFileSync(path.join(res.backup!.location, "0001.bak"), "utf8")).toBe("original\n");
    if (process.platform !== "win32") expect(statSync(res.backup!.location).mode & 0o777).toBe(0o700);
    expect(await code(fs.backups.begin(res.backup!.id).then(() => undefined))).toBe("backup-failed");
    expect(readFileSync(path.join(res.backup!.location, "0001.bak"), "utf8")).toBe("original\n");
    const list = await fs.backups.list();
    expect(list[0]).toMatchObject({ id: res.backup!.id, status: "applied", files: ["a.txt"] });
    expect(JSON.stringify(list)).not.toContain("original");
  });
  it("can restore the original content, once, and refuses if the file changed afterwards", async () => {
    const t = tmpWorkspace({ "a.txt": "v1\n", "b.txt": "b1\n" });
    const fs = await openFs(t);
    const s1 = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "v1", replace: "v2" }] }]);
    const r1 = await fs.apply(s1, approve(s1.id));
    const s2 = await fs.plan([{ op: "edit", path: "b.txt", edits: [{ type: "replace-text", find: "b1", replace: "b2" }] }]);
    const r2 = await fs.apply(s2, approve(s2.id));
    writeFileSync(path.join(t.root, "b.txt"), "user edit after\n");
    const conflict = await fs.restore(r2.backup!.id, true);
    expect(conflict).toMatchObject({ restored: false, conflicts: 1 });
    expect(readF(t, "b.txt")).toBe("user edit after\n");
    const ok = await fs.restore(r1.backup!.id, true);
    expect(ok.restored).toBe(true);
    expect(readF(t, "a.txt")).toBe("v1\n");
    expect(await code(fs.restore(r1.backup!.id, true))).toBe("invalid-operation");
    expect(await code(fs.restore("op-bogus-id", true))).toBe("not-found");
    expect(await code(fs.restore("../../etc", true))).toBe("invalid-operation");
  });
  it("rolls back everything when a later step fails midway (all-or-nothing)", async () => {
    const t = tmpWorkspace({ "a.txt": "A1\n", "b.txt": "B1\n" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "A1", replace: "A2" }] }, { op: "edit", path: "b.txt", edits: [{ type: "replace-text", find: "B1", replace: "B2" }] }]);
    // Make the second step fail at apply time without changing the file content hash: a directory takes the place of the temp location.
    const realRename = (await import("node:fs")).promises.rename;
    const fsp = (await import("node:fs")).promises;
    let calls = 0;
    (fsp as { rename: typeof realRename }).rename = (async (from: string, to: string) => {
      if (String(to).endsWith("b.txt") && String(from).includes(".zg-tmp")) {
        calls++;
        throw Object.assign(new Error("boom"), { code: "EIO" });
      }
      return realRename(from, to);
    }) as typeof realRename;
    try {
      const err = await fs.apply(set, approve(set.id)).catch((e: unknown) => e as FsError);
      expect(err).toBeInstanceOf(FsError);
      expect((err as FsError).message).toContain("put back");
    } finally {
      (fsp as { rename: typeof realRename }).rename = realRename;
    }
    expect(calls).toBe(1);
    expect(readF(t, "a.txt")).toBe("A1\n");
    expect(readF(t, "b.txt")).toBe("B1\n");
    expect(readdirSync(t.root).filter((n) => n.startsWith(".zg-tmp"))).toEqual([]);
    const list = await fs.backups.list();
    expect(list[0]?.status).toBe("rolled-back");
  });
  it("applies changes with backups disabled, reporting no backup", async () => {
    const t = tmpWorkspace({ "a.txt": "x\n" });
    const fs = await openFs(t, { fs: { backups: false } });
    const set = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "x", replace: "y" }] }]);
    const res = await fs.apply(set, approve(set.id));
    expect(res.backup).toBeNull();
    expect(readdirSync(t.data)).toEqual([]);
  });
  it("a backup failure stops everything before any file is touched", async () => {
    const t = tmpWorkspace({ "a.txt": "x\n" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "x", replace: "y" }] }]);
    writeFileSync(path.join(t.data, "backups"), "i am a file, not a folder");
    expect(await code(fs.apply(set, approve(set.id)))).toBe("backup-failed");
    expect(readF(t, "a.txt")).toBe("x\n");
  });
  it("restore needs write permission and refuses in read-only mode", async () => {
    const t = tmpWorkspace({ "a.txt": "x\n" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "x", replace: "y" }] }]);
    const res = await fs.apply(set, approve(set.id));
    const ro = await openFs(t, { mode: "read-only" });
    expect(await code(ro.restore(res.backup!.id, true))).toBe("denied");
  });
});

describe("temp-file hygiene and Termux-style conditions", () => {
  it("uses only relative, forward-slash paths in results and tolerates a root with spaces", async () => {
    const t = tmpWorkspace({ "my dir/file name.txt": "hello\n" });
    const fs = await openFs(t);
    const r = await fs.read("my dir/file name.txt");
    expect(r.path).toBe("my dir/file name.txt");
    const set = await fs.plan([{ op: "edit", path: "my dir/file name.txt", edits: [{ type: "replace-text", find: "hello", replace: "bye" }] }]);
    await fs.apply(set, approve(set.id));
    expect(readF(t, "my dir/file name.txt")).toBe("bye\n");
  });
  it("works when chmod is not supported (files are still written)", async () => {
    const t = tmpWorkspace({ "a.txt": "x\n" });
    const fs = await openFs(t);
    const fsp = (await import("node:fs")).promises;
    const real = fsp.chmod;
    (fsp as { chmod: unknown }).chmod = async () => {
      throw Object.assign(new Error("nope"), { code: "EPERM" });
    };
    try {
      const set = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "x", replace: "y" }] }]);
      await fs.apply(set, approve(set.id));
      expect(readF(t, "a.txt")).toBe("y\n");
    } finally {
      (fsp as { chmod: unknown }).chmod = real;
    }
  });
  it("no leftover temp files after successful operations", async () => {
    const t = tmpWorkspace({ "a.txt": "x\n" });
    const fs = await openFs(t);
    const set = await fs.plan([{ op: "edit", path: "a.txt", edits: [{ type: "replace-text", find: "x", replace: "y" }] }]);
    await fs.apply(set, approve(set.id));
    expect(readdirSync(t.root)).toEqual(["a.txt"]);
    expect(lstatSync(path.join(t.root, "a.txt")).isFile()).toBe(true);
  });
});
