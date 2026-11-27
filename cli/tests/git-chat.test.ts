import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { scriptedBackend } from "./helpers/agent-fixtures";
import { cleanupAll, tmpWorkspace, type Tmp } from "./helpers/fs-fixtures";
import { git, initRepo, write } from "./helpers/git-fixtures";
import { startChat, waitFor, type Harness } from "./helpers/harness";

afterAll(cleanupAll);

const ws = (t: Tmp) => ({ cwd: t.root, homedir: path.join(path.dirname(t.root), "no-home"), dataDir: t.data });
const quiet = () => scriptedBackend(() => "feat: add the thing");
const repo = (): Tmp => {
  const t = tmpWorkspace({ "README.md": "# demo\n" });
  initRepo(t.root, { "README.md": "# demo\n" });
  return t;
};
async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 8000);
  return h.text().slice(from);
}
const mark = (h: Harness): number => h.text().length;

describe("/git in the chat", () => {
  it("shows help and explains when there is no project folder", async () => {
    const h = startChat({ backend: quiet(), workspace: ws(repo()) });
    const help = await send(h, "/git help", "GIT COMMANDS");
    for (const w of ["/git status", "/git diff", "/git branches", "/git log", "/git remotes", "/git conflicts", "/git review", "/git stage", "/git commit", "/git approve", "/git approve | reject"]) expect(help).toContain(w);
    h.input.end();
    await h.done;
    const none = startChat({ backend: quiet() });
    none.input.write("/git status\n");
    none.input.end();
    await none.done;
    expect(none.text()).toContain("not set up");
  });
  it("status and diff show real data", async () => {
    const t = repo();
    write(t, "README.md", "# demo\nchanged\n");
    write(t, "new.txt", "hi\n");
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const s = await send(h, "/git status", "GIT STATUS");
    expect(s).toContain("main");
    expect(s).toContain("README.md");
    expect(s).toContain("new.txt");
    const at = mark(h);
    const d = await send(h, "/git diff", "+ changed", at);
    expect(d).toContain("README.md");
    h.input.end();
    await h.done;
  });
  it("stage previews first, changes nothing until /git approve, and rejects secrets and wildcards", async () => {
    const t = repo();
    write(t, "a.txt", "a\n");
    write(t, ".env", "SECRET=1\n");
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const p = await send(h, "/git stage a.txt", "/git approve");
    expect(p).toContain("GIT CHANGE PREVIEW");
    expect(git(t.root, "diff", "--cached", "--name-only")).toBe("");
    const at = mark(h);
    await send(h, "/git approve", "a.txt", at);
    await waitFor(() => git(t.root, "diff", "--cached", "--name-only").trim() === "a.txt", "staged");
    for (const bad of ["/git stage .env", "/git stage .", "/git stage *"]) {
      const m = mark(h);
      h.input.write(`${bad}\n`);
      await new Promise((r) => setTimeout(r, 300));
      expect(h.text().slice(m)).not.toContain("/git approve");
    }
    expect(git(t.root, "diff", "--cached", "--name-only").trim()).toBe("a.txt");
    h.input.end();
    await h.done;
  });
  it("commit shows a COMMIT PREVIEW and commits only after approval; reject drops it", async () => {
    const t = repo();
    write(t, "a.txt", "a\n");
    write(t, "b.txt", "b\n");
    git(t.root, "add", "--", "a.txt");
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    const p = await send(h, '/git commit "feat: add a"', "COMMIT PREVIEW");
    expect(p).toContain("feat: add a");
    expect(p).not.toContain(`\\"feat`);
    expect(p).toContain("a.txt");
    expect(git(t.root, "log", "--oneline").trim().split("\n")).toHaveLength(1);
    const at = mark(h);
    await send(h, "/git reject", "ejected", at);
    expect(git(t.root, "log", "--oneline").trim().split("\n")).toHaveLength(1);
    await send(h, '/git commit "feat: add a"', "COMMIT PREVIEW", mark(h));
    await send(h, "/git approve", "ommit", mark(h));
    await waitFor(() => git(t.root, "log", "--oneline").trim().split("\n").length === 2, "committed");
    expect(git(t.root, "show", "--name-only", "--format=", "HEAD").trim()).toBe("a.txt"); // b.txt was not included
    h.input.end();
    await h.done;
  });
  it("does not run destructive or remote operations", async () => {
    const t = repo();
    const h = startChat({ backend: quiet(), workspace: ws(t) });
    for (const c of ["/git push", "/git reset --hard", "/git clean -fd", "/git pull"]) {
      const m = mark(h);
      h.input.write(`${c}\n`);
      await new Promise((r) => setTimeout(r, 250));
      expect(h.text().slice(m)).not.toContain("/git approve");
    }
    write(t, "README.md", "# demo\nedited\n");
    const r = await send(h, "/git restore README.md", "Nothing was changed", mark(h));
    expect(r).toContain("RESTORE");
    expect(git(t.root, "status", "--porcelain")).toContain("README.md");
    h.input.end();
    await h.done;
  });
});
