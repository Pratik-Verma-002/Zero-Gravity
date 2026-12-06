import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/git/git-diff";
import { detectRepository, parseGitVersion } from "../src/git/git-detection";
import { findConflictRegions } from "../src/git/git-conflicts";
import { GitError, explainGitFailure } from "../src/git/git-errors";
import { parseLog } from "../src/git/git-log";
import { parseRemotes } from "../src/git/git-remote";
import { parseStatus } from "../src/git/git-status";
import { sanitizeRemoteUrl, unquoteGitPath } from "../src/git/git-text";
import { assertReadArgs, assertWriteArgs, parseRange, validateBranchName, validateCommitMessage, validateRelPath, validateRevision } from "../src/git/git-validation";
import { cleanupAll, tmpWorkspace } from "./helpers/fs-fixtures";
import { approveOp, git, gitCode, gitRig, initRepo, mgrRig, write } from "./helpers/git-fixtures";
import { GitApproval } from "../src/git/git-approval";

afterAll(cleanupAll);

const repo = (files: Record<string, string> = { "a.txt": "one\n", "src/b.ts": "const b = 1;\n" }) => {
  const t = tmpWorkspace();
  initRepo(t.root, files);
  return t;
};

describe("validation", () => {
  it("accepts ordinary branch names and refuses options, traversal and odd characters", () => {
    for (const ok of ["main", "feature/login", "fix-1.2", "release/v1.0.0"]) expect(validateBranchName(ok)).toBe(ok);
    for (const bad of ["", "-x", "--force", "a..b", "a b", "a;rm", "a/../b", "x.lock", "a//b", "/a", "a/", "HEAD", "$(id)", "a`b`", "é"]) expect(`${bad}:${(() => { try { validateBranchName(bad); return "ok"; } catch (e) { return (e as GitError).code; } })()}`).toBe(`${bad}:invalid-argument`);
  });
  it("revisions and ranges never become options", () => {
    for (const ok of ["HEAD", "HEAD~2", "abcd123", "main", "feature/x", "HEAD^"]) expect(validateRevision(ok)).toBe(ok);
    for (const bad of ["-p", "--output=x", "a b", "", "a..b", "$(x)", ":/x", "@{u}", "--"]) expect(() => validateRevision(bad)).toThrow();
    expect(parseRange("main..feature/x")).toEqual({ from: "main", to: "feature/x", dots: ".." });
    expect(parseRange("a1b2...c3d4")).toEqual({ from: "a1b2", to: "c3d4", dots: "..." });
    expect(parseRange("main")).toBe(null);
    expect(() => parseRange("--x..main")).toThrow();
  });
  it("paths must stay inside the project and cannot be pathspec magic, options or inside .git", () => {
    expect(validateRelPath("src/app.ts")).toBe("src/app.ts");
    expect(validateRelPath("./src\\app.ts")).toBe("src/app.ts");
    expect(validateRelPath("pages/[slug].tsx")).toBe("pages/[slug].tsx");
    for (const bad of ["", ".", "/etc/passwd", "C:/x", "~/x", "../x", "a/../../x", ":(top)x", ":/x", "-rf", "--all", ".git/config", "a/.git/x", "a\u0000b", "a//b"]) expect(`${JSON.stringify(bad)}:${(() => { try { validateRelPath(bad); return "ok"; } catch { return "refused"; } })()}`).toBe(`${JSON.stringify(bad)}:refused`);
  });
  it("commit messages: trimmed, bounded, no control characters, warnings for long subjects", () => {
    const m = validateCommitMessage("  feat: add thing  \n\n\nbody line\n");
    expect(m.subject).toBe("feat: add thing");
    expect(m.body).toBe("body line");
    expect(m.full).toBe("feat: add thing\n\nbody line");
    expect(validateCommitMessage("x".repeat(90)).warnings.length).toBe(1);
    for (const bad of ["", "   ", "a\u0007b", "x".repeat(201), "/leading slash", "~home", "y\n".repeat(2600)]) expect(() => validateCommitMessage(bad)).toThrow();
  });
  it("read-argument guard allows inspection and refuses helpers, writes and unknown subcommands", () => {
    assertReadArgs(["status", "--porcelain=v2", "--", "."]);
    assertReadArgs(["diff", "--no-ext-diff", "--", "."]);
    assertReadArgs(["rev-parse", "--show-toplevel"]);
    assertReadArgs(["branch", "--list", "-r"]);
    for (const bad of [["push"], ["commit", "-m", "x"], ["reset", "--hard"], ["clean", "-fd"], ["checkout", "--", "x"], ["config", "--list"], ["diff", "--ext-diff"], ["diff", "--output=x"], ["log", "-c", "x"], ["branch", "-D", "x"], ["branch"], ["remote", "add", "o", "u"], ["status", "--git-dir=/x"], ["rev-parse", "--exec-path"], ["-c", "core.pager=x", "status"]]) expect(() => assertReadArgs(bad)).toThrow();
  });
  it("write shapes are fixed: no -A, ., --amend, --force, -a, --hard or free-form arguments", () => {
    assertWriteArgs("add", ["add", "--", "a.txt"]);
    assertWriteArgs("unstage", ["restore", "--staged", "--", "a.txt"]);
    assertWriteArgs("commit", ["commit", "-m", "msg"]);
    assertWriteArgs("commit", ["commit", "-m", "msg", "-m", "body"]);
    assertWriteArgs("switch-create", ["switch", "-c", "feature/x"]);
    assertWriteArgs("switch", ["switch", "main"]);
    const bad: [Parameters<typeof assertWriteArgs>[0], string[]][] = [
      ["add", ["add", "-A"]], ["add", ["add", "."]], ["add", ["add", "--", "."]], ["add", ["add", "--all"]], ["add", ["add", "--", "../x"]],
      ["unstage", ["reset", "--hard"]], ["unstage", ["restore", "--", "a"]], ["unstage", ["restore", "--staged", "--worktree", "--", "a"]],
      ["commit", ["commit", "--amend", "-m", "x"]], ["commit", ["commit", "-a", "-m", "x"]], ["commit", ["commit", "-m", "x", "--no-verify"]], ["commit", ["commit", "--allow-empty", "-m", "x"]],
      ["switch", ["switch", "-f", "main"]], ["switch", ["switch", "--discard-changes", "main"]], ["switch", ["switch", "--force", "x"]], ["switch-create", ["switch", "-C", "x"]], ["switch", ["switch", "-x"]],
    ];
    for (const [shape, args] of bad) expect(`${shape} ${args.join(" ")}:${(() => { try { assertWriteArgs(shape, args); return "ok"; } catch { return "refused"; } })()}`).toBe(`${shape} ${args.join(" ")}:refused`);
  });
});

describe("text helpers", () => {
  it("removes credentials from remote URLs (passwords, tokens, query secrets) and keeps ordinary ones", () => {
    expect(sanitizeRemoteUrl("https://user:pa55w0rd@github.com/o/r.git").url).toBe("https://github.com/o/r.git");
    expect(sanitizeRemoteUrl("https://ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.com/o/r.git").url).toBe("https://github.com/o/r.git");
    expect(sanitizeRemoteUrl("https://github.com/o/r.git?access_token=abc123&x=1").url).toBe("https://github.com/o/r.git?access_token=[hidden]&x=1");
    expect(sanitizeRemoteUrl("ssh://git@github.com/o/r.git")).toEqual({ url: "ssh://git@github.com/o/r.git", changed: false });
    expect(sanitizeRemoteUrl("ssh://deploy:secret@host/r.git").url).toBe("ssh://host/r.git");
    expect(sanitizeRemoteUrl("git@github.com:o/r.git").url).toBe("git@github.com:o/r.git");
    expect(sanitizeRemoteUrl("/srv/git/repo.git").url).toBe("/srv/git/repo.git");
    expect(sanitizeRemoteUrl("https://x-access-token:ghs_1234567890abcdefghijklmnop@host/r").url).toBe("https://host/r");
  });
  it("undoes Git's C-style path quoting", () => {
    expect(unquoteGitPath('"a b\\tc"')).toBe("a b\tc");
    expect(unquoteGitPath('"caf\\303\\251"')).toBe("café");
    expect(unquoteGitPath('"say \\"hi\\""')).toBe('say "hi"');
    expect(unquoteGitPath("plain.txt")).toBe("plain.txt");
  });
  it("explains common Git failures in plain words and never echoes raw text", () => {
    expect(explainGitFailure("fatal: not a git repository (or any of the parent directories): .git").message).toContain("not inside a Git repository");
    expect(explainGitFailure("Author identity unknown\n*** Please tell me who you are.").message).toContain("who you are");
    expect(explainGitFailure("fatal: Unable to create '/r/.git/index.lock': File exists.").message).toContain("lock");
    expect(explainGitFailure("error: gpg failed to sign the data").message).toContain("sign");
    const unknown = explainGitFailure("zzz secret-token-123 weird");
    expect(unknown.message + unknown.hint).not.toContain("secret-token-123");
  });
});

describe("parsers", () => {
  it("parses porcelain v2 status including renames, spaces, conflicts and branch headers", () => {
    const text = [
      "# branch.oid 1111111111111111111111111111111111111111",
      "# branch.head feature/x",
      "# branch.upstream origin/feature/x",
      "# branch.ab +2 -1",
      "1 .M N... 100644 100644 100644 aaa bbb src/app.ts",
      "1 A. N... 000000 100644 100644 000 ccc tests/new file.ts",
      "2 R. N... 100644 100644 100644 aaa bbb R100 new name.ts\told name.ts",
      "u UU N... 100644 100644 100644 100644 a b c conflicted.ts",
      '? "odd\\tname.txt"',
      "? untracked.txt",
    ].join("\n");
    const { entries, header } = parseStatus(text, "");
    expect(header).toEqual({ branch: "feature/x", detached: false, oid: "1111111111111111111111111111111111111111", unborn: false, upstream: "origin/feature/x", ahead: 2, behind: 1 });
    expect(entries.map((e) => `${e.kind}:${e.path}${e.origPath ? `<-${e.origPath}` : ""}:${e.staged ? "S" : ""}${e.unstaged ? "U" : ""}`)).toEqual([
      "modified:src/app.ts:U", "added:tests/new file.ts:S", "renamed:new name.ts<-old name.ts:S", "conflicted:conflicted.ts:U", "untracked:odd\tname.txt:U", "untracked:untracked.txt:U",
    ]);
    expect(entries[3]?.conflict).toBe("UU");
  });
  it("strips the project prefix, detects detached and unborn headers", () => {
    const d = parseStatus("# branch.oid abc\n# branch.head (detached)\n1 .M N... 1 1 1 a b app/src/x.ts\n", "app/");
    expect(d.header.detached).toBe(true);
    expect(d.header.branch).toBe(null);
    expect(d.entries[0]?.path).toBe("src/x.ts");
    const u = parseStatus("# branch.oid (initial)\n# branch.head main\n", "");
    expect(u.header).toMatchObject({ unborn: true, branch: "main", oid: null });
  });
  it("parses git version strings", () => {
    expect(parseGitVersion("git version 2.43.0\n")).toMatchObject({ major: 2, minor: 43 });
    expect(parseGitVersion("git version 2.39.3 (Apple Git-146)")).toMatchObject({ version: "2.39.3" });
    expect(parseGitVersion("hello")).toBe(null);
  });
  it("parses unified diffs: counts, renames, binary and secret files, limits", () => {
    const diff = [
      "diff --git a/src/app.ts b/src/app.ts", "index 1..2 100644", "--- a/src/app.ts", "+++ b/src/app.ts", "@@ -1,2 +1,2 @@", " keep", "-old", "+new",
      "diff --git a/.env b/.env", "index 1..2 100644", "--- a/.env", "+++ b/.env", "@@ -1 +1 @@", "-SECRET=aaa", "+SECRET=bbb",
      "diff --git a/img.png b/img.png", "index 1..2 100644", "Binary files a/img.png and b/img.png differ",
      "diff --git a/old.ts b/new.ts", "similarity index 90%", "rename from old.ts", "rename to new.ts",
      "diff --git a/gone.txt b/gone.txt", "deleted file mode 100644", "index 1..0", "--- a/gone.txt", "+++ /dev/null", "@@ -1 +0,0 @@", "-bye",
    ].join("\n");
    const p = parseUnifiedDiff(diff, { maxLines: 100, maxFiles: 10 });
    expect(p.totalFiles).toBe(5);
    expect([p.insertions, p.deletions]).toEqual([2, 3]);
    const by = Object.fromEntries(p.files.map((f) => [f.path, f]));
    expect(by["src/app.ts"]?.lines.map((l) => `${l.type}:${l.text}`)).toEqual(["note:@@ -1,2 +1,2 @@", "context:keep", "del:old", "add:new"]);
    expect(by[".env"]?.hidden).toContain("environment file");
    expect(by[".env"]?.lines.length).toBe(0);
    expect(by["img.png"]).toMatchObject({ binary: true });
    expect(by["new.ts"]).toMatchObject({ status: "renamed", oldPath: "old.ts" });
    expect(by["gone.txt"]?.status).toBe("deleted");
    const limited = parseUnifiedDiff(diff, { maxLines: 1, maxFiles: 2 });
    expect(limited.files.length).toBe(2);
    expect(limited.omittedFiles).toBe(3);
    expect(limited.files[0]?.truncated).toBe(true);
    expect(limited.insertions).toBe(2);
  });
  it("parses log records without e-mail addresses", () => {
    const rec = `\u001e${"a".repeat(40)}\u001fabcdefg\u001fAda Lovelace\u001f2026-01-02T03:04:05+00:00\u001ffix: thing\n\n 2 files changed, 3 insertions(+), 1 deletion(-)\n`;
    const [c] = parseLog(rec);
    expect(c).toMatchObject({ shortHash: "abcdefg", author: "Ada Lovelace", date: "2026-01-02 03:04", subject: "fix: thing", filesChanged: 2, insertions: 3, deletions: 1 });
    expect(JSON.stringify(c)).not.toContain("@");
  });
  it("parses remotes with fetch and push URLs and hides credentials", () => {
    const r = parseRemotes("origin\thttps://me:tok3n@host/o/r.git (fetch)\norigin\thttps://me:tok3n@host/o/r.git (push)\nup\tgit@host:o/r.git (fetch)\n");
    expect(r).toEqual([
      { name: "origin", fetchUrl: "https://host/o/r.git", pushUrl: "https://host/o/r.git", sanitized: true },
      { name: "up", fetchUrl: "git@host:o/r.git", pushUrl: null, sanitized: false },
    ]);
    expect(JSON.stringify(r)).not.toContain("tok3n");
  });
  it("finds conflict regions, diff3 bases, unbalanced markers and applies limits", () => {
    const text = ["a", "<<<<<<< HEAD", "ours1", "ours2", "||||||| base", "orig", "=======", "theirs1", ">>>>>>> feature", "b", "<<<<<<< HEAD", "x", "=======", "y", ">>>>>>> feature", "c"].join("\n");
    const f = findConflictRegions(text, 10, 12);
    expect(f.total).toBe(2);
    expect(f.regions[0]).toMatchObject({ startLine: 2, endLine: 9, ours: ["ours1", "ours2"], theirs: ["theirs1"], base: ["orig"], oursLabel: "HEAD", theirsLabel: "feature" });
    expect(findConflictRegions(text, 1, 12).regions.length).toBe(1);
    expect(findConflictRegions("<<<<<<< a\nx\n", 5, 5).problem).toContain("not closed");
    expect(findConflictRegions("plain\ntext", 5, 5).total).toBe(0);
    expect(findConflictRegions(["<<<<<<< a", "1", "2", "3", "4", "=======", "z", ">>>>>>> b"].join("\n"), 5, 2).regions[0]?.ours).toEqual(["1", "2", "... (2 more lines)"]);
  });
});

describe("repository detection (real Git in temporary repositories)", () => {
  it("detects a repository, its root, branch and HEAD", async () => {
    const t = repo();
    const g = await gitRig(t);
    const d = await detectRepository(g.runner, t.root);
    expect(d.state).toBe("ok");
    if (d.state !== "ok") return;
    expect(path.resolve(d.repo.root)).toBe(path.resolve(t.root)); // Git reports forward slashes on Windows
    expect(d.repo).toMatchObject({ prefix: "", branch: "main", detached: false, unborn: false, worktree: false });
    expect(d.repo.headOid).toBe(git(t.root, "rev-parse", "HEAD").trim());
  });
  it("reports a plain folder as not a repository, without creating anything", async () => {
    const t = tmpWorkspace({ "a.txt": "x" });
    const g = await gitRig(t);
    // a parent repository would be found; make sure the temp base is not inside one
    expect((await detectRepository(g.runner, t.root)).state).toBe("not-a-repo");
    expect(existsSync(path.join(t.root, ".git"))).toBe(false);
  });
  it("finds the root of a repository above the project folder (nested project directory)", async () => {
    const t = tmpWorkspace();
    const base = path.dirname(t.root);
    initRepo(base, { "top.txt": "t\n", "project/inner.txt": "i\n" });
    const g = await gitRig(t);
    const d = await detectRepository(g.runner, t.root);
    expect(d.state).toBe("ok");
    if (d.state === "ok") {
      expect(d.repo.prefix).toBe("project/");
      expect(path.resolve(d.repo.root)).toBe(path.resolve(base)); // Git reports forward slashes on Windows
    }
    const m = await mgrRig(t);
    write(base, "top.txt", "changed outside\n");
    write(t, "inner.txt", "changed inside\n");
    const s = await m.mgr.status();
    expect(s.entries.map((e) => e.path)).toEqual(["inner.txt"]);
  });
  it("detects detached HEAD, an unborn branch and linked worktrees", async () => {
    const t = repo();
    const sha = git(t.root, "rev-parse", "HEAD").trim();
    git(t.root, "checkout", "-q", "--detach", sha);
    const g = await gitRig(t);
    const d = await detectRepository(g.runner, t.root);
    expect(d.state === "ok" && d.repo.detached && d.repo.branch === null).toBe(true);
    const u = tmpWorkspace();
    initRepo(u.root, { "x.txt": "1" }, false);
    const d2 = await detectRepository((await gitRig(u)).runner, u.root);
    expect(d2.state === "ok" && d2.repo.unborn && d2.repo.branch === "main" && d2.repo.headOid === null).toBe(true);
    const w = tmpWorkspace();
    const main = path.join(path.dirname(w.root), "main-repo");
    initRepo(main);
    git(main, "worktree", "add", "-q", w.root, "-b", "wt");
    const d3 = await detectRepository((await gitRig(w)).runner, w.root);
    expect(d3.state === "ok" && d3.repo.worktree && d3.repo.branch === "wt").toBe(true);
  });
  it("detects bare repositories and repositories with a missing git program", async () => {
    const t = tmpWorkspace();
    git(t.root, "init", "-q", "--bare");
    expect((await detectRepository((await gitRig(t)).runner, t.root)).state).toBe("bare");
    const t2 = repo();
    const g = await gitRig(t2, { env: { PATH: "/nonexistent-dir" } });
    const d = await detectRepository(g.runner, t2.root);
    expect(d.state).toBe("git-missing");
  });
  it("never modifies the repository while detecting or reading status", async () => {
    const t = repo();
    write(t, "a.txt", "changed\n");
    const before = git(t.root, "status", "--porcelain=v2");
    const idx = readFileSync(path.join(t.root, ".git", "index"));
    const m = await mgrRig(t);
    await m.mgr.status();
    await m.mgr.diff({ kind: "working" });
    expect(git(t.root, "status", "--porcelain=v2")).toBe(before);
    expect(readFileSync(path.join(t.root, ".git", "index")).equals(idx)).toBe(true);
  });
  it("reads a repository with a hostile fsmonitor and hook configuration without running them", async () => {
    const t = repo();
    const marker = path.join(t.outside, "pwned.txt");
    git(t.root, "config", "core.fsmonitor", `touch ${marker}; true`);
    mkdirSync(path.join(t.root, ".git", "hooks"), { recursive: true });
    writeFileSync(path.join(t.root, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch ${marker}\n`);
    chmodSync(path.join(t.root, ".git", "hooks", "pre-commit"), 0o755);
    write(t, "a.txt", "edit\n");
    const m = await mgrRig(t);
    await m.mgr.status();
    await m.mgr.diff({ kind: "working" });
    const st = await m.mgr.prepareStage(["a.txt"]);
    await m.mgr.apply(st, approveOp(st));
    const c = await m.mgr.prepareCommit("test: hostile config");
    const res = await m.mgr.apply(c, approveOp(c));
    expect(res.lines[0]).toContain("created");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("status", () => {
  it("lists modified, staged, untracked, deleted and renamed files from real Git data", async () => {
    const t = repo({ "a.txt": "1\n", "b.txt": "2\n", "c.txt": "3\n", "d.txt": "4\n" });
    write(t, "a.txt", "1 changed\n");
    git(t.root, "rm", "-q", "b.txt");
    git(t.root, "mv", "c.txt", "c2.txt");
    write(t, "new one.ts", "x\n");
    write(t, "staged.ts", "y\n");
    git(t.root, "add", "--", "staged.ts");
    const m = await mgrRig(t);
    const s = await m.mgr.status();
    const by = Object.fromEntries(s.entries.map((e) => [e.path, e.kind]));
    expect(by).toEqual({ "a.txt": "modified", "b.txt": "deleted", "c2.txt": "renamed", "new one.ts": "untracked", "staged.ts": "added" });
    expect(s.counts).toMatchObject({ untracked: 1, renamed: 1, deleted: 1 });
    expect(s.staged.map((e) => e.path).sort()).toEqual(["b.txt", "c2.txt", "staged.ts"]);
    expect(s.unstaged.map((e) => e.path)).toEqual(["a.txt"]);
    expect(s.untracked.map((e) => e.path)).toEqual(["new one.ts"]);
    expect(s.repo.branch).toBe("main");
    expect(s.operation).toBe(null);
  });
  it("applies the display limit but keeps full counts", async () => {
    const t = repo();
    for (let i = 0; i < 12; i++) write(t, `f${i}.txt`, "x");
    const m = await mgrRig(t, { git: { statusMaxFiles: 10 } });
    const s = await m.mgr.status();
    expect(s.entries.length).toBe(10);
    expect(s.truncated).toBe(true);
    expect(s.totalEntries).toBe(12);
    expect(s.counts.untracked).toBe(12);
  });
  it("reports a clean repository, an unborn branch and ahead/behind when an upstream exists", async () => {
    const t = repo();
    const m = await mgrRig(t);
    expect((await m.mgr.status()).entries).toEqual([]);
    const remote = path.join(t.outside, "remote.git");
    git(t.outside, "init", "-q", "--bare", remote);
    git(t.root, "remote", "add", "origin", remote);
    git(t.root, "push", "-q", "-u", "origin", "main");
    write(t, "n.txt", "1\n");
    git(t.root, "add", "--", "n.txt");
    git(t.root, "commit", "-q", "-m", "second");
    const s = await m.mgr.status();
    expect(s).toMatchObject({ upstream: "origin/main", ahead: 1, behind: 0 });
  });
  it("detects merge conflicts and the merge in progress", async () => {
    const t = repo({ "f.txt": "base\n" });
    git(t.root, "checkout", "-q", "-b", "side");
    write(t, "f.txt", "side\n");
    git(t.root, "commit", "-q", "-am", "side");
    git(t.root, "checkout", "-q", "main");
    write(t, "f.txt", "main\n");
    git(t.root, "commit", "-q", "-am", "main");
    try { git(t.root, "merge", "side"); } catch { /* conflict expected */ }
    const m = await mgrRig(t, { deps: { readFile: async (p: string) => readFileSync(path.join(t.root, p), "utf8") } });
    const c = await m.mgr.conflicts();
    expect(c.status.operation).toBe("merge");
    expect(c.status.conflicted.map((e) => e.path)).toEqual(["f.txt"]);
    expect(c.report.files[0]).toMatchObject({ path: "f.txt", code: "UU", description: "both modified", hidden: null });
    expect(c.report.files[0]?.regions[0]).toMatchObject({ ours: ["main"], theirs: ["side"] });
    expect(await gitCode(m.mgr.prepareCommit("merge"))).toBe("conflicts");
    expect(await gitCode(m.mgr.prepareStage(["f.txt"]))).toBe("conflicts");
  });
  it("explains why there is no status outside a repository", async () => {
    const t = tmpWorkspace({ "a.txt": "x" });
    const m = await mgrRig(t);
    expect(await gitCode(m.mgr.status())).toBe("not-a-repo");
  });
});

describe("diff", () => {
  it("shows working and staged diffs with real additions and deletions, and never changes files", async () => {
    const t = repo({ "a.txt": "line1\nline2\nline3\n" });
    write(t, "a.txt", "line1\nCHANGED\nline3\nline4\n");
    const m = await mgrRig(t);
    const before = readFileSync(path.join(t.root, "a.txt"), "utf8");
    const w = await m.mgr.diff({ kind: "working" });
    expect(w).toMatchObject({ filesChanged: 1, insertions: 2, deletions: 1 });
    expect(w.files[0]?.lines.filter((l) => l.type !== "note").map((l) => `${l.type}:${l.text}`)).toEqual(["context:line1", "del:line2", "add:CHANGED", "context:line3", "add:line4"]);
    expect((await m.mgr.diff({ kind: "staged" })).filesChanged).toBe(0);
    git(t.root, "add", "--", "a.txt");
    expect((await m.mgr.diff({ kind: "staged" })).insertions).toBe(2);
    expect((await m.mgr.diff({ kind: "working" })).filesChanged).toBe(0);
    expect(readFileSync(path.join(t.root, "a.txt"), "utf8")).toBe(before);
  });
  it("diffs one file, commit comparisons, branch comparisons, renames and binary files", async () => {
    const t = repo({ "a.txt": "1\n", "b.txt": "2\n" });
    git(t.root, "checkout", "-q", "-b", "feat");
    write(t, "a.txt", "1\nmore\n");
    write(t, "bin.dat", Buffer.from([0, 1, 2, 3, 0, 255]));
    git(t.root, "mv", "b.txt", "b-renamed.txt");
    git(t.root, "add", "-A");
    git(t.root, "commit", "-q", "-m", "feature work");
    const m = await mgrRig(t);
    const range = await m.mgr.diff({ kind: "compare", range: "main..feat" });
    expect(range.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual(["added:bin.dat", "modified:a.txt", "renamed:b-renamed.txt"]);
    expect(range.files.find((f) => f.path === "bin.dat")?.binary).toBe(true);
    expect((await m.mgr.diff({ kind: "compare", range: "main...feat" })).filesChanged).toBe(3);
    expect((await m.mgr.diff({ kind: "commit", rev: "HEAD" })).filesChanged).toBe(3);
    const one = await m.mgr.diff({ kind: "commit", rev: "HEAD", paths: ["a.txt"] });
    expect(one.files.map((f) => f.path)).toEqual(["a.txt"]);
    expect(await gitCode(m.mgr.diff({ kind: "compare", range: "--output=x..main" }))).toBe("invalid-argument");
    expect(await gitCode(m.mgr.diff({ kind: "working", paths: ["../x"] }))).toBe("invalid-argument");
  });
  it("hides the contents of secret files and redacts secret-looking values in diffs", async () => {
    const t = repo({ ".env": "TOKEN=old\n", "config.ts": "export const a = 1;\n" });
    write(t, ".env", "TOKEN=hunter2hunter2\n");
    write(t, "config.ts", "export const key = 'sk-abcdefghijklmnopqrstuvwxyz123456';\nAPI_KEY=abcdef123456\n");
    const m = await mgrRig(t);
    const d = await m.mgr.diff({ kind: "working" });
    const env = d.files.find((f) => f.path === ".env");
    expect(env?.hidden).toContain("environment file");
    expect(env?.lines).toEqual([]);
    const all = JSON.stringify(d);
    expect(all).not.toContain("hunter2hunter2");
    expect(all).not.toContain("sk-abcdefghijklmnopqrstuvwxyz123456");
    expect(all).not.toContain("abcdef123456");
    expect(all).toContain("[REDACTED]");
  });
  it("truncates large diffs with clear notices and keeps real totals", async () => {
    const t = repo({ "big.txt": "x\n" });
    write(t, "big.txt", Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n") + "\n");
    for (let i = 0; i < 4; i++) write(t, `small${i}.txt`, "s\n");
    git(t.root, "add", "-N", "--", "small0.txt", "small1.txt", "small2.txt", "small3.txt");
    const m = await mgrRig(t, { git: { diffMaxLines: 100, diffMaxFiles: 3 } });
    const d = await m.mgr.diff({ kind: "working" });
    expect(d.insertions).toBeGreaterThan(3000);
    expect(d.files.length).toBe(3);
    expect(d.notices.join(" ")).toContain("first 3 files");
    expect(d.notices.join(" ")).toContain("first 100 changed lines");
    expect(d.files.reduce((n, f) => n + f.lines.filter((l) => l.type === "add" || l.type === "del").length, 0)).toBeLessThanOrEqual(100);
    const byBytes = await mgrRig(t, { git: { diffMaxBytes: 10_000 } });
    expect((await byBytes.mgr.diff({ kind: "working" })).notices.join(" ")).toContain("was cut");
  });
  it("terminal escape sequences in file names and contents cannot reach the screen", async () => {
    const t = repo({ "a.txt": "x\n" });
    write(t, "a.txt", "x\n\u001b[2Jevil\u001b]0;title\u0007 text\n");
    const m = await mgrRig(t);
    const d = await m.mgr.diff({ kind: "working" });
    const text = JSON.stringify(d);
    expect(text).not.toContain("\\u001b");
    expect(text).toContain("evil");
  });
});

describe("history, branches and remotes", () => {
  it("lists recent commits with limits and inspects one commit, without e-mail addresses", async () => {
    const t = repo();
    for (let i = 0; i < 4; i++) {
      write(t, `f${i}.txt`, "x\n");
      git(t.root, "add", "--", `f${i}.txt`);
      git(t.root, "commit", "-q", "-m", `commit number ${i}\n\nbody ${i}`);
    }
    const m = await mgrRig(t, { git: { logLimit: 3 } });
    const l = await m.mgr.log();
    expect(l.commits.length).toBe(3);
    expect(l.commits[0]).toMatchObject({ subject: "commit number 3", author: "Test User", filesChanged: 1, insertions: 1 });
    expect((await m.mgr.log({ limit: 100 })).commits.length).toBe(5);
    expect((await m.mgr.log({ limit: 2, path: "f1.txt" })).commits.map((c) => c.subject)).toEqual(["commit number 1"]);
    expect(JSON.stringify(l)).not.toContain("test@example.com");
    const c = await m.mgr.commit("HEAD~1");
    expect(c).toMatchObject({ subject: "commit number 2", filesChanged: 1 });
    expect(c.body).toBe("body 2");
    expect(c.files?.[0]?.path).toBe("f2.txt");
    expect(await gitCode(m.mgr.commit("nonexistent-branch"))).toBe("failed");
    expect(await gitCode(m.mgr.log({ rev: "--all" }))).toBe("invalid-argument");
  });
  it("lists branches with the current one marked, and no network access", async () => {
    const t = repo();
    git(t.root, "branch", "feature/x");
    const m = await mgrRig(t);
    const b = await m.mgr.branches();
    expect(b.map((x) => `${x.current ? "*" : ""}${x.name}`).sort()).toEqual(["*main", "feature/x"]);
    expect(b[0]?.shortHash).toMatch(/^[0-9a-f]{7,}$/);
  });
  it("lists remotes with credentials removed and reports missing remotes", async () => {
    const t = repo();
    const m = await mgrRig(t);
    expect(await m.mgr.remotes()).toEqual([]);
    git(t.root, "remote", "add", "origin", "https://alice:s3cr3tT0ken@example.com/o/r.git");
    git(t.root, "remote", "add", "ssh", "git@example.com:o/r.git");
    const r = await m.mgr.remotes();
    expect(r.map((x) => x.name).sort()).toEqual(["origin", "ssh"]);
    expect(JSON.stringify(r)).not.toContain("s3cr3tT0ken");
    expect(r.find((x) => x.name === "origin")).toMatchObject({ fetchUrl: "https://example.com/o/r.git", sanitized: true });
  });
});

describe("staging and unstaging (approval-gated)", () => {
  it("previews exactly the named files, runs nothing until approved, then stages only those", async () => {
    const t = repo({ "a.txt": "1\n", "b.txt": "2\n" });
    write(t, "a.txt", "1 edited\n");
    write(t, "b.txt", "2 edited\n");
    write(t, "new.ts", "n\n");
    const m = await mgrRig(t);
    const op = await m.mgr.prepareStage(["a.txt", "new.ts"]);
    expect(op.command).toBe("git add -- a.txt new.ts");
    expect(op.lines.join("\n")).toContain("a.txt");
    expect(op.lines.join("\n")).toContain("new file (untracked)");
    expect(op.lines.join("\n")).not.toContain("b.txt");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
    const res = await m.mgr.apply(op, approveOp(op));
    expect(res.lines[0]).toContain("Staged 2 of 2");
    expect(git(t.root, "diff", "--cached", "--name-only").split("\n").filter(Boolean).sort()).toEqual(["a.txt", "new.ts"]);
    expect(git(t.root, "status", "--porcelain")).toContain(" M b.txt");
  });
  it("refuses wrong approvals, repeated use and discarded operations", async () => {
    const t = repo();
    write(t, "a.txt", "x\n");
    write(t, "n.txt", "y\n");
    const m = await mgrRig(t);
    const op = await m.mgr.prepareStage(["a.txt"]);
    const other = await m.mgr.prepareStage(["n.txt"]);
    expect(await gitCode(m.mgr.apply(op, approveOp(other)))).toBe("not-approved");
    expect(await gitCode(m.mgr.apply(op, { operationId: op.id } as unknown as GitApproval))).toBe("not-approved");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
    await m.mgr.apply(op, approveOp(op));
    expect(await gitCode(m.mgr.apply(op, approveOp(op)))).toBe("stale");
    m.mgr.discard(other.id);
    expect(await gitCode(m.mgr.apply(other, approveOp(other)))).toBe("stale");
  });
  it("never stages everything: '.', folders, globs, -A, outside paths and unknown files are refused", async () => {
    const t = repo();
    write(t, "src/x.ts", "x\n");
    write(t, "src/y.ts", "y\n");
    const m = await mgrRig(t);
    for (const bad of [".", "src", "src/", "*", "src/*", "-A", "--all", "../x", "/etc/passwd", ":(top)src/x.ts", "nope.txt"]) expect(`${bad}:${await gitCode(m.mgr.prepareStage([bad]))}`).toBe(`${bad}:${(await gitCode(m.mgr.prepareStage([bad]))).startsWith("other") ? "x" : "invalid-argument"}`);
    expect(await gitCode(m.mgr.prepareStage([]))).toBe("invalid-argument");
    expect(await gitCode(m.mgr.prepareStage(Array.from({ length: 101 }, (_, i) => `f${i}`)))).toBe("invalid-argument");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
  });
  it("never stages secret files", async () => {
    const t = repo();
    write(t, ".env", "KEY=1\n");
    write(t, "server.pem", "-----BEGIN\n");
    const m = await mgrRig(t);
    expect(await gitCode(m.mgr.prepareStage([".env"]))).toBe("protected-path");
    expect(await gitCode(m.mgr.prepareStage(["server.pem"]))).toBe("protected-path");
  });
  it("detects a file that changed between review and approval and stages nothing", async () => {
    const t = repo({ "a.txt": "1\n" });
    write(t, "a.txt", "reviewed\n");
    write(t, "u.txt", "untracked reviewed\n");
    const m = await mgrRig(t, { deps: { fileHash: async (p: string) => readFileSync(path.join(t.root, p), "utf8") } });
    const op = await m.mgr.prepareStage(["a.txt", "u.txt"]);
    write(t, "a.txt", "SNEAKY change after review\n");
    expect(await gitCode(m.mgr.apply(op, approveOp(op)))).toBe("stale");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
    const op2 = await m.mgr.prepareStage(["a.txt", "u.txt"]);
    write(t, "u.txt", "changed untracked\n");
    expect(await gitCode(m.mgr.apply(op2, approveOp(op2)))).toBe("stale");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
  });
  it("stages deletions and handles files with spaces and brackets", async () => {
    const t = repo({ "gone.txt": "bye\n", "my file.txt": "a\n", "pages/[id].tsx": "p\n" });
    git(t.root, "config", "core.quotepath", "true");
    rmSync(path.join(t.root, "gone.txt"));
    write(t, "my file.txt", "b\n");
    write(t, "pages/[id].tsx", "q\n");
    const m = await mgrRig(t);
    const op = await m.mgr.prepareStage(["gone.txt", "my file.txt", "pages/[id].tsx"]);
    await m.mgr.apply(op, approveOp(op));
    expect(git(t.root, "diff", "--cached", "--name-status").split("\n").filter(Boolean).sort()).toEqual(["D\tgone.txt", "M\tmy file.txt", "M\tpages/[id].tsx"]);
  });
  it("unstages selected files (keeping edits), including both halves of a staged rename", async () => {
    const t = repo({ "a.txt": "1\n", "b.txt": "2\n", "c.txt": "3\n" });
    write(t, "a.txt", "1 edit\n");
    git(t.root, "add", "--", "a.txt");
    git(t.root, "mv", "b.txt", "b2.txt");
    const m = await mgrRig(t);
    const op = await m.mgr.prepareUnstage(["a.txt"]);
    expect(op.command).toBe("git restore --staged -- a.txt");
    await m.mgr.apply(op, approveOp(op));
    expect(git(t.root, "status", "--porcelain")).toContain(" M a.txt");
    expect(readFileSync(path.join(t.root, "a.txt"), "utf8")).toBe("1 edit\n");
    const rn = await m.mgr.prepareUnstage(["b2.txt"]);
    expect(rn.command).toBe("git restore --staged -- b2.txt b.txt");
    await m.mgr.apply(rn, approveOp(rn));
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
    expect(existsSync(path.join(t.root, "b2.txt"))).toBe(true);
    expect(await gitCode(m.mgr.prepareUnstage(["c.txt"]))).toBe("invalid-argument");
  });
  it("respects read-only mode and git.staging=deny", async () => {
    const t = repo();
    write(t, "a.txt", "x\n");
    const ro = await mgrRig(t, { mode: "read-only" });
    expect(await gitCode(ro.mgr.prepareStage(["a.txt"]))).toBe("denied");
    expect((await ro.mgr.status()).entries.length).toBe(1);
    const off = await mgrRig(t, { git: { staging: "deny" } });
    expect(await gitCode(off.mgr.prepareStage(["a.txt"]))).toBe("denied");
    const dead = await mgrRig(t, { git: { permission: "deny" } });
    expect(await gitCode(dead.mgr.status())).toBe("denied");
  });
});

describe("commits (approval-gated)", () => {
  const staged = async (files: Record<string, string> = { "a.txt": "1\n" }) => {
    const t = repo(files);
    write(t, "a.txt", "edited\n");
    write(t, "extra.txt", "unstaged extra\n");
    git(t.root, "add", "--", "a.txt");
    const m = await mgrRig(t);
    return { t, m };
  };
  it("shows a preview from the real staged state and creates the commit only after approval", async () => {
    const { t, m } = await staged();
    const head = git(t.root, "rev-parse", "HEAD").trim();
    const op = await m.mgr.prepareCommit("feat: add things\n\nlonger body");
    const text = op.lines.join("\n");
    expect(text).toContain("feat: add things");
    expect(text).toContain("longer body");
    expect(text).toContain("Files: 1 changed");
    expect(text).toContain("Not included: 1 file(s)");
    expect(op.command).toContain("git commit -m");
    expect(git(t.root, "rev-parse", "HEAD").trim()).toBe(head);
    const res = await m.mgr.apply(op, approveOp(op));
    const newHead = git(t.root, "rev-parse", "HEAD").trim();
    expect(newHead).not.toBe(head);
    expect(res.lines.join("\n")).toContain(newHead);
    expect(git(t.root, "log", "-1", "--format=%B").trim()).toBe("feat: add things\n\nlonger body");
    expect(git(t.root, "show", "--name-only", "--format=", "HEAD").trim()).toBe("a.txt");
    expect(git(t.root, "status", "--porcelain")).toContain("?? extra.txt");
  });
  it("never includes unstaged files and never amends, pushes or rewrites history", async () => {
    const { t, m } = await staged();
    const before = git(t.root, "rev-list", "--count", "HEAD").trim();
    const op = await m.mgr.prepareCommit("chore: one commit");
    await m.mgr.apply(op, approveOp(op));
    expect(Number(git(t.root, "rev-list", "--count", "HEAD").trim())).toBe(Number(before) + 1);
    expect(git(t.root, "show", "--name-only", "--format=", "HEAD").trim()).not.toContain("extra.txt");
    expect(op.command).not.toMatch(/--amend|--all| -a |push|--force/);
  });
  it("refuses empty stages, bad messages, secrets and in-progress rebase/conflict states", async () => {
    const t = repo();
    const m = await mgrRig(t);
    expect(await gitCode(m.mgr.prepareCommit("feat: nothing"))).toBe("nothing-to-do");
    write(t, "a.txt", "x\n");
    git(t.root, "add", "--", "a.txt");
    expect(await gitCode(m.mgr.prepareCommit(""))).toBe("invalid-argument");
    expect(await gitCode(m.mgr.prepareCommit("x\u0007y"))).toBe("invalid-argument");
    write(t, ".env", "S=1\n");
    git(t.root, "add", "-f", "--", ".env");
    expect(await gitCode(m.mgr.prepareCommit("feat: leak"))).toBe("protected-path");
  });
  it("detects changes made between preview and approval (staged set, HEAD) and commits nothing", async () => {
    const { t, m } = await staged();
    const op = await m.mgr.prepareCommit("feat: reviewed state");
    const head = git(t.root, "rev-parse", "HEAD").trim();
    git(t.root, "add", "--", "extra.txt");
    expect(await gitCode(m.mgr.apply(op, approveOp(op)))).toBe("stale");
    expect(git(t.root, "rev-parse", "HEAD").trim()).toBe(head);
    const op2 = await m.mgr.prepareCommit("feat: second");
    write(t, "a.txt", "edited again after staging\n");
    git(t.root, "add", "--", "a.txt");
    expect(await gitCode(m.mgr.apply(op2, approveOp(op2)))).toBe("stale");
  });
  it("is not usable in read-only mode or when git.commit=deny, and explains a missing identity", async () => {
    const { t } = await staged();
    expect(await gitCode((await mgrRig(t, { mode: "read-only" })).mgr.prepareCommit("x: y"))).toBe("denied");
    expect(await gitCode((await mgrRig(t, { git: { commit: "deny" } })).mgr.prepareCommit("x: y"))).toBe("denied");
    git(t.root, "config", "--unset", "user.name");
    git(t.root, "config", "--unset", "user.email");
    git(t.root, "config", "user.useConfigOnly", "true");
    const m = await mgrRig(t, { env: { HOME: t.outside } });
    const op = await m.mgr.prepareCommit("feat: no identity");
    let err: GitError | null = null;
    try { await m.mgr.apply(op, approveOp(op)); } catch (e) { err = e as GitError; }
    expect(err?.message).toContain("who you are");
  });
  it("warns about long subjects, detached HEAD and unborn repositories in the preview", async () => {
    const { t, m } = await staged();
    expect((await m.mgr.prepareCommit(`feat: ${"x".repeat(80)}`)).warnings.join(" ")).toContain("characters");
    git(t.root, "checkout", "-q", "--detach");
    expect((await m.mgr.prepareCommit("feat: detached")).warnings.join(" ")).toContain("detached");
    const u = tmpWorkspace();
    initRepo(u.root, { "x.txt": "1" }, false);
    git(u.root, "add", "--", "x.txt");
    expect((await (await mgrRig(u)).mgr.prepareCommit("feat: first")).warnings.join(" ")).toContain("first commit");
  });
  it("suggests a message through the injected AI function: validated text only, with the staged diff as untrusted input", async () => {
    const { m: base, t } = await staged();
    let seen: { files: string[]; diffText: string; recentSubjects: string[] } | null = null;
    const m = await mgrRig(t, { deps: { suggester: async (i) => { seen = i; return { status: "ok", message: "feat: edit a\n\nexplain" }; } } });
    const s = await m.mgr.suggestMessage(new AbortController().signal);
    expect(s.message.subject).toBe("feat: edit a");
    expect(seen).not.toBe(null);
    expect((seen as unknown as { files: string[] }).files).toEqual(["a.txt"]);
    expect((seen as unknown as { diffText: string }).diffText).toContain("+edited");
    expect((seen as unknown as { diffText: string }).diffText).not.toContain("unstaged extra");
    void base;
    const bad = await mgrRig(t, { deps: { suggester: async () => ({ status: "ok", message: "x\u0007" }) } });
    expect(await gitCode(bad.mgr.suggestMessage(new AbortController().signal))).toBe("invalid-argument");
    const off = await mgrRig(t, { git: { suggestCommitMessage: false }, deps: { suggester: async () => ({ status: "ok", message: "x: y" }) } });
    expect(await gitCode(off.mgr.suggestMessage(new AbortController().signal))).toBe("denied");
    expect(await gitCode((await mgrRig(t)).mgr.suggestMessage(new AbortController().signal))).toBe("failed");
  });
});

describe("branches (approval-gated)", () => {
  it("creates a branch after approval and keeps uncommitted changes", async () => {
    const t = repo();
    write(t, "a.txt", "keep me\n");
    const m = await mgrRig(t);
    const op = await m.mgr.prepareBranchCreate("feature/new");
    expect(op.command).toBe("git switch -c feature/new");
    expect(op.warnings.join(" ")).toContain("move with you");
    expect(git(t.root, "branch", "--show-current").trim()).toBe("main");
    await m.mgr.apply(op, approveOp(op));
    expect(git(t.root, "branch", "--show-current").trim()).toBe("feature/new");
    expect(readFileSync(path.join(t.root, "a.txt"), "utf8")).toBe("keep me\n");
    expect(await gitCode(m.mgr.prepareBranchCreate("feature/new"))).toBe("exists");
    expect(await gitCode(m.mgr.prepareBranchCreate("bad name"))).toBe("invalid-argument");
  });
  it("switches only to existing local branches and refuses when tracked files have uncommitted changes", async () => {
    const t = repo();
    git(t.root, "branch", "other");
    const m = await mgrRig(t);
    write(t, "a.txt", "dirty\n");
    expect(await gitCode(m.mgr.prepareSwitch("other"))).toBe("dirty-tree");
    git(t.root, "checkout", "--", "a.txt");
    write(t, "untracked.txt", "fine\n");
    const op = await m.mgr.prepareSwitch("other");
    await m.mgr.apply(op, approveOp(op));
    expect(git(t.root, "branch", "--show-current").trim()).toBe("other");
    expect(await gitCode(m.mgr.prepareSwitch("other"))).toBe("nothing-to-do");
    expect(await gitCode(m.mgr.prepareSwitch("missing"))).toBe("not-found");
    expect(await gitCode(m.mgr.prepareSwitch("--force"))).toBe("invalid-argument");
  });
  it("detects a change between preview and approval", async () => {
    const t = repo();
    git(t.root, "branch", "other");
    const m = await mgrRig(t);
    const op = await m.mgr.prepareSwitch("other");
    write(t, "a.txt", "became dirty\n");
    expect(await gitCode(m.mgr.apply(op, approveOp(op)))).toBe("stale");
    expect(git(t.root, "branch", "--show-current").trim()).toBe("main");
  });
  it("never deletes branches (no such operation exists) and respects git.branches=deny", async () => {
    const t = repo();
    git(t.root, "branch", "keep");
    const m = await mgrRig(t, { git: { branches: "deny" } });
    expect(await gitCode(m.mgr.prepareBranchCreate("x"))).toBe("denied");
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(m.mgr)).filter((n) => /delete|remove|force|reset|push|pull|fetch|clean|amend|rebase/i.test(n))).toEqual([]);
  });
});

describe("restore and discard protection", () => {
  it("previews what discarding would affect, with the diff, and offers no way to discard", async () => {
    const t = repo({ "a.txt": "1\n", "b.txt": "2\n" });
    write(t, "a.txt", "precious work\n");
    git(t.root, "add", "--", "a.txt");
    write(t, "a.txt", "precious work\nmore unstaged\n");
    write(t, "scratch.txt", "untracked\n");
    const m = await mgrRig(t);
    const p = await m.mgr.restorePreview(["a.txt", "scratch.txt"]);
    expect(p.files).toEqual([
      { path: "a.txt", stagedChange: "modified", unstagedChange: "modified", untracked: false },
      { path: "scratch.txt", stagedChange: null, unstagedChange: null, untracked: true },
    ]);
    const text = p.lines.join("\n");
    expect(text).toContain("staged change + unstaged change");
    expect(text).toContain("does not discard changes");
    expect(text).toContain("/backups");
    expect(p.diff?.files[0]?.path).toBe("a.txt");
    expect(readFileSync(path.join(t.root, "a.txt"), "utf8")).toBe("precious work\nmore unstaged\n");
    expect(await gitCode(m.mgr.restorePreview(["b.txt"]))).toBe("invalid-argument");
    expect(await gitCode(m.mgr.restorePreview([]))).toBe("invalid-argument");
  });
});

describe("review of changes (separating zg's changes from yours)", () => {
  it("labels files zg edited, files that already had your changes, and unrelated files; flags unexpected ones", async () => {
    const t = repo({ "a.txt": "1\n", "mine.txt": "m\n", "both.txt": "b\n", "package-lock.json": "{}\n" });
    write(t, "both.txt", "b with my edit\n");
    write(t, "mine.txt", "m changed by me\n");
    write(t, ".env", "S=1\n");
    const m = await mgrRig(t);
    const hooks = m.mgr.hooks();
    await hooks.before(["a.txt", "both.txt"]);
    write(t, "a.txt", "1 by zg\n");
    write(t, "both.txt", "b with my edit and zg's\n");
    hooks.after(["a.txt", "both.txt"]);
    write(t, "package-lock.json", "{\"x\":1}\n");
    const r = await m.mgr.review();
    const by = Object.fromEntries(r.items.map((i) => [i.path, i]));
    expect(by["a.txt"]?.origin).toBe("zero-gravity");
    expect(by["both.txt"]?.origin).toBe("zero-gravity-on-yours");
    expect(by["mine.txt"]?.origin).toBe("yours");
    expect(by["mine.txt"]?.flags.join(" ")).toContain("not changed by Zero Gravity");
    expect(by[".env"]?.flags.join(" ")).toContain("do not commit");
    expect(by["package-lock.json"]?.flags.join(" ")).toContain("generated or lock file");
    expect(r.unexpected.map((i) => i.path).sort()).toEqual([".env", "both.txt", "mine.txt", "package-lock.json"]);
    expect(r.summary.join("\n")).toContain("Zero Gravity edited 2 file(s)");
    expect(r.next.join("\n")).toContain("/git stage");
  });
  it("treats every change as the user's when zg has edited nothing, and never stages or commits during review", async () => {
    const t = repo();
    write(t, "a.txt", "mine\n");
    const m = await mgrRig(t);
    const r = await m.mgr.review();
    expect(r.items[0]?.origin).toBe("yours");
    expect(r.summary.join("\n")).toContain("treated as yours");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
    expect(git(t.root, "rev-list", "--count", "HEAD").trim()).toBe("1");
  });
});

describe("the runner is not a second command system", () => {
  it("only runs git, through the Phase 7 engine, with hardened environment variables", async () => {
    const t = repo();
    const g = await gitRig(t);
    const { hardeningEnv } = await import("../src/git/git-runner");
    const env = hardeningEnv(false, false);
    expect(env["GIT_TERMINAL_PROMPT"]).toBe("0");
    expect(env["GIT_LITERAL_PATHSPECS"]).toBe("1");
    expect(env["GIT_OPTIONAL_LOCKS"]).toBe("0");
    expect(hardeningEnv(false, true)["GIT_OPTIONAL_LOCKS"]).toBe(undefined);
    const keys = Object.entries(env).filter(([k]) => k.startsWith("GIT_CONFIG_KEY_")).map(([, v]) => v);
    expect(keys).toContain("core.fsmonitor");
    expect(keys).toContain("core.hooksPath");
    expect(env["GIT_CONFIG_VALUE_" + keys.indexOf("core.hooksPath")]).toBe("/dev/null");
    expect(hardeningEnv(true, true)["GIT_CONFIG_VALUE_" + keys.indexOf("core.hooksPath")]).toBe("NUL");
    expect(await gitCode(g.runner.read(["push"]))).toBe("blocked");
    expect(await gitCode(g.runner.read(["config", "--list"]))).toBe("blocked");
    expect(await gitCode(g.runner.prepareWrite("add", ["add", "-A"], "x", "y"))).toBe("blocked");
    expect(await gitCode(g.runner.prepareWrite("commit", ["commit", "--amend", "-m", "x"], "x", "y"))).toBe("blocked");
  });
  it("the engine refuses read-only execution for anything that is not low-risk git", async () => {
    const t = repo({ "x.js": "1" });
    const g = await gitRig(t);
    const e = g.rig.engine;
    const notGit = await e.prepareRead({ spec: { kind: "direct", program: "node", args: ["x.js"] }, cwd: ".", purpose: "p", expectedEffect: "e", source: "git" });
    await expect(e.executeReadOnly(notGit)).rejects.toThrow();
    const typed = await e.prepareRead({ spec: { kind: "direct", program: "git", args: ["status"] }, cwd: ".", purpose: "p", expectedEffect: "e", source: "typed" });
    await expect(e.executeReadOnly(typed)).rejects.toThrow();
    const commit = await e.prepareRead({ spec: { kind: "direct", program: "git", args: ["commit", "-m", "x"] }, cwd: ".", purpose: "p", expectedEffect: "e", source: "git" });
    await expect(e.executeReadOnly(commit)).rejects.toThrow();
    const push = await e.prepareRead({ spec: { kind: "direct", program: "git", args: ["push"] }, cwd: ".", purpose: "p", expectedEffect: "e", source: "git" });
    await expect(e.executeReadOnly(push)).rejects.toThrow();
    const ok = await e.prepareRead({ spec: { kind: "direct", program: "git", args: ["status", "--porcelain"] }, cwd: ".", purpose: "p", expectedEffect: "e", source: "git" });
    expect((await e.executeReadOnly(ok)).status).toBe("completed");
  });
  it("extra environment variables are limited to a short fixed list", async () => {
    const t = repo();
    const g = await gitRig(t);
    const p = await g.rig.engine.prepareRead({ spec: { kind: "direct", program: "git", args: ["status"] }, cwd: ".", purpose: "p", expectedEffect: "e", source: "git" });
    for (const k of ["GIT_SSH_COMMAND", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PATH", "LD_PRELOAD", "GIT_DIR", "GIT_ASKPASS"]) await expect(g.rig.engine.executeReadOnly(p, { extraEnv: { [k]: "x" } })).rejects.toThrow();
  });
  it("git output cannot leak provider keys or custom endpoint keys", async () => {
    const t = repo();
    const g = await gitRig(t, { env: { OPENAI_API_KEY: "sk-test-aaaaaaaaaaaaaaaaaaaaaaaa", ZG_SECRET: "abc" } });
    git(t.root, "remote", "add", "origin", "https://tok:sk-test-aaaaaaaaaaaaaaaaaaaaaaaa@example.com/x.git");
    const m = await mgrRig(t, { env: { OPENAI_API_KEY: "sk-test-aaaaaaaaaaaaaaaaaaaaaaaa" } });
    expect(JSON.stringify(await m.mgr.remotes())).not.toContain("sk-test-aaaa");
    void g;
  });
});
