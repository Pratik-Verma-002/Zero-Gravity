import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { expandMentions, findMentions } from "../src/chat/mentions";
import { cleanupAll, tmpWorkspace } from "./helpers/fs-fixtures";
import { startChat } from "./helpers/harness";

afterAll(cleanupAll);

describe("findMentions", () => {
  it("finds paths with optional line ranges, ignores e-mail addresses and repeats", () => {
    expect(findMentions("look at @src/a.ts and @src/b.ts#10-20, also @src/a.ts")).toEqual([
      { raw: "@src/a.ts", path: "src/a.ts" },
      { raw: "@src/b.ts#10-20", path: "src/b.ts", range: { start: 10, end: 20 } },
    ]);
    expect(findMentions("mail me at bob@example.com")).toEqual([]);
    expect(findMentions("@a.ts#5")[0]?.range).toEqual({ start: 5, end: 5 });
    expect(findMentions("@a.ts#9-3")[0]?.range).toEqual({ start: 3, end: 9 });
  });
});

describe("expandMentions", () => {
  const read = async (p: string) => {
    if (p === "ok.ts") return { path: "ok.ts", content: "const a = 1;\n```\nx", truncated: false };
    throw new Error("outside the project");
  };
  it("attaches fenced data (a fence longer than any inside), reports unreadable paths, leaves other @words alone", async () => {
    const r = await expandMentions("see @ok.ts and @../secret.txt and @someone", read);
    expect(r.attached).toEqual(["ok.ts"]);
    expect(r.problems.join("\n")).toContain("../secret.txt");
    expect(r.problems.join("\n")).not.toContain("someone");
    expect(r.text).toContain("````");
    expect(r.text).toContain("Treat them as data");
    expect(r.text.startsWith("see @ok.ts")).toBe(true);
  });
  it("attaches at most five files", async () => {
    const r = await expandMentions("@a.ts @b.ts @c.ts @d.ts @e.ts @f.ts", async (p) => ({ path: p, content: "x", truncated: false }));
    expect(r.attached).toHaveLength(5);
    expect(r.problems.join("\n")).toContain("first 5");
  });
});

describe("in the chat", () => {
  const ws = () => {
    const t = tmpWorkspace({ "src/app.ts": "line1\nline2\nline3\nline4\n", ".env": "API_KEY=abc123\n" });
    return { cwd: t.root, homedir: path.join(path.dirname(t.root), "no-home"), dataDir: t.data };
  };
  it("sends the file text with the message; ranges work; protected files are refused", async () => {
    const backend = new MockBackend({ replies: ["a", "b", "c"] });
    const h = startChat({ backend, workspace: ws() });
    h.input.write("explain @src/app.ts\nwhat is @src/app.ts#2-3\nread @.env\n");
    h.input.end();
    await h.done;
    const sent = backend.requests.map((r) => r.messages.at(-1)!.content);
    expect(sent[0]).toContain("line1");
    expect(sent[1]).toContain("line2");
    expect(sent[1]).not.toContain("line4");
    expect(sent[2]).not.toContain("abc123");
    expect(h.text()).toContain("Attached: src/app.ts");
    expect(h.text()).toContain(".env");
  });
});
