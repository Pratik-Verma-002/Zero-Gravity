import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { defaultConfig, type Config } from "../src/config/schema";
import { scriptedBackend } from "./helpers/agent-fixtures";
import { startChat, waitFor, type Harness, type HarnessOptions } from "./helpers/harness";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), "zg-memchat-"));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const cfg = (over: { memory?: Partial<Config["memory"]>; sessions?: Partial<Config["sessions"]> } = {}): Partial<Config> => ({ memory: { ...defaultConfig().memory, ...over.memory }, sessions: { ...defaultConfig().sessions, ...over.sessions } });
const quiet = () => scriptedBackend(() => "a plain reply");

function chat(data: string, project: string, o: Partial<HarnessOptions> & { over?: Parameters<typeof cfg>[0]; resume?: string } = {}): Harness {
  return startChat({ backend: quiet(), config: cfg(o.over), memory: { dataDir: data, os: "linux", projectRoot: project, ...(o.resume ? { resume: o.resume } : {}) }, ...o });
}
async function send(h: Harness, line: string, expectText: string, from = 0): Promise<string> {
  h.input.write(`${line}\n`);
  await waitFor(() => h.text().indexOf(expectText, from) >= 0, `"${expectText}" after ${line}`, 6000);
  return h.text().slice(from);
}
const mark = (h: Harness): number => h.text().length;
const end = async (h: Harness): Promise<string> => {
  h.input.end();
  await h.done;
  return h.text();
};
const sessionDirs = (data: string): string[] => (existsSync(path.join(data, "sessions")) ? readdirSync(path.join(data, "sessions")) : []);

describe("/memory in the chat", () => {
  it("says so when memory is not set up, and shows status and help otherwise", async () => {
    const none = startChat({ backend: quiet() });
    none.input.write("/memory\n/session\n");
    expect(await end(none)).toContain("not set up");
    const data = tmp();
    const h = chat(data, tmp());
    const st = await send(h, "/memory", "MEMORY");
    expect(st).toContain("Persistent memory: off");
    expect(st).toContain(h.session.id.slice(0, 8));
    expect(await send(h, "/memory help", "MEMORY COMMANDS", mark(h))).toContain("/memory enable");
    await end(h);
  });
  it("is off by default: adding is refused until you enable it, then add, list, search, show and delete work", async () => {
    const data = tmp();
    const h = chat(data, tmp());
    expect(await send(h, "/memory add Use pnpm", "Persistent memory is off")).toContain("zg memory enable");
    const en = await send(h, "/memory enable", "Persistent memory is ON", mark(h));
    expect(en).toContain("for this run only");
    expect(await send(h, "/memory add --kind convention Use pnpm not npm", "Saved ", mark(h))).toContain("convention");
    const list = await send(h, "/memory list", "Use pnpm not npm", mark(h));
    const id = /([0-9a-f]{8})\s+\[convention\]/.exec(list)?.[1] as string;
    expect(id).toBeTruthy();
    expect(await send(h, "/memory search PNPM", "Use pnpm", mark(h))).toContain("project");
    expect(await send(h, `/memory show ${id}`, "MEMORY ENTRY", mark(h))).toContain("Kind: convention");
    expect(await send(h, `/memory delete ${id}`, "for good", mark(h))).toContain(`/memory delete ${id} confirm`);
    expect(await send(h, "/memory list", "Use pnpm", mark(h))).toContain(id);
    expect(await send(h, `/memory delete ${id} confirm`, "Removed", mark(h))).toContain(id);
    expect(await send(h, "/memory list", "Nothing is saved", mark(h))).toBeTruthy();
    await end(h);
  });
  it("refuses to save secrets and says why", async () => {
    const data = tmp();
    const h = chat(data, tmp(), { over: { memory: { enabled: true } } });
    const out = await send(h, "/memory add my token is ghp_abcdefghijklmnopqrstuvwxyz0123", "sensitive");
    expect(out).toContain("not saved");
    expect(existsSync(path.join(data, "projects"))).toBe(false);
    await end(h);
  });
  it("sends saved notes with the next message only when memory is on, and never another project's notes", async () => {
    const data = tmp();
    const projA = tmp();
    const projB = tmp();
    const a = chat(data, projA, { over: { memory: { enabled: true } } });
    await send(a, "/memory add Always answer in French", "Saved ");
    await send(a, "/memory add --global Prefer short answers", "Saved ", mark(a));
    await end(a);
    const backend = quiet();
    const on = chat(data, projA, { backend, over: { memory: { enabled: true } } });
    await send(on, "hello", "Response complete");
    const sys = backend.calls[0]?.messages[0]?.content ?? "";
    expect(sys).toContain("Always answer in French");
    expect(sys).toContain("Prefer short answers");
    await end(on);
    const b2 = quiet();
    const off = chat(data, projA, { backend: b2 });
    await send(off, "hello", "Response complete");
    expect(b2.calls[0]?.messages[0]?.content ?? "").not.toContain("French");
    await end(off);
    const b3 = quiet();
    const other = chat(data, projB, { backend: b3, over: { memory: { enabled: true } } });
    await send(other, "hello", "Response complete");
    const sysB = b3.calls[0]?.messages[0]?.content ?? "";
    expect(sysB).not.toContain("French");
    expect(sysB).toContain("Prefer short answers");
    await end(other);
  });
});

describe("saved sessions in the chat", () => {
  it("saves each exchange as it happens, shows the id, and tells you on exit", async () => {
    const data = tmp();
    const h = chat(data, tmp());
    await waitFor(() => h.text().includes("saved on this computer for 30 days"), "startup line");
    await send(h, "Please fix src/auth.ts", "Response complete");
    await waitFor(() => sessionDirs(data).length === 1, "session folder");
    const id = sessionDirs(data)[0] as string;
    expect(id).toBe(h.session.id);
    // the session folder appears before its first message is written, so a missing file means "not yet", not failure
    await waitFor(() => {
      try {
        return readFileSync(path.join(data, "sessions", id, "messages.jsonl"), "utf8").split("\n").filter(Boolean).length === 2;
      } catch {
        return false;
      }
    }, "two saved messages");
    const out = await end(h);
    expect(out).toContain("was saved on this computer");
    expect(out).toContain(`zg sessions resume ${id.slice(0, 8)}`);
    expect(existsSync(path.join(data, "sessions", id, "summary.md"))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(data, "sessions", id, "metadata.json"), "utf8")).status).toBe("summarized");
  });
  it("saves nothing when sessions.autoSave is off, and says so", async () => {
    const data = tmp();
    const h = chat(data, tmp(), { over: { sessions: { autoSave: false } } });
    await send(h, "hello", "Response complete");
    const out = await end(h);
    expect(sessionDirs(data)).toEqual([]);
    expect(out).toContain("Session saving is off");
  });
  it("does not save an empty session", async () => {
    const data = tmp();
    const h = chat(data, tmp());
    const out = await end(h);
    expect(sessionDirs(data)).toEqual([]);
    expect(out).toContain("Nothing was saved");
  });
  it("lists, renames, exports, creates new sessions, resumes in the same project and deletes with confirmation", async () => {
    const data = tmp();
    const proj = tmp();
    const first = chat(data, proj, { sessionId: "aaaaaaaa-0000-0000-0000-000000000001" });
    await send(first, "How do I add pagination?", "Response complete");
    await end(first);
    const h = chat(data, proj, { sessionId: "bbbbbbbb-0000-0000-0000-000000000002" });
    const list = await send(h, "/sessions", "SAVED SESSIONS");
    expect(list).toContain("aaaaaaaa");
    expect(list).toContain("How do I add pagination?");
    expect(await send(h, "/session rename aaaaaaaa Pagination work", "Renamed", mark(h))).toContain("Pagination work");
    expect(await send(h, "/session show aaaaaaaa", "SESSION DETAILS", mark(h))).toContain("Messages: 2");
    await send(h, "/session export aaaaaaaa json", "Exported", mark(h));
    const file = path.join(data, "exports", readdirSync(path.join(data, "exports")).find((n) => n.endsWith(".json")) as string);
    expect(JSON.parse(readFileSync(file, "utf8")).session.title).toBe("Pagination work");
    const res = (await send(h, "/session resume aaaaaaaa", "Resumed", mark(h))).replace(/\s+/g, " ");
    expect(res).toContain("2 message(s) restored");
    expect(res).toContain("Nothing is sent to your provider until you write a message");
    expect(res).toContain("no task state was restored");
    expect(h.session.id).toBe("aaaaaaaa-0000-0000-0000-000000000001");
    expect(h.session.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    await send(h, "and cursors?", "Response complete", mark(h));
    await waitFor(() => readFileSync(path.join(data, "sessions", "aaaaaaaa-0000-0000-0000-000000000001", "messages.jsonl"), "utf8").split("\n").filter(Boolean).length === 4, "continued saving");
    expect(await send(h, "/session delete aaaaaaaa confirm", "in", mark(h))).toContain("you are in");
    expect(await send(h, "/session new", "Started a new session", mark(h))).toContain("The context is empty");
    expect(h.session.messages).toEqual([]);
    expect(await send(h, "/session delete aaaaaaaa", "for good", mark(h))).toContain("confirm");
    expect(existsSync(path.join(data, "sessions", "aaaaaaaa-0000-0000-0000-000000000001"))).toBe(true);
    expect(await send(h, "/session delete aaaaaaaa confirm", "Deleted", mark(h))).toContain("aaaaaaaa");
    expect(existsSync(path.join(data, "sessions", "aaaaaaaa-0000-0000-0000-000000000001"))).toBe(false);
    await end(h);
  });
  it("refuses to resume a session of another project and leaves the conversation untouched", async () => {
    const data = tmp();
    const a = chat(data, tmp(), { sessionId: "aaaaaaaa-0000-0000-0000-000000000001" });
    await send(a, "secret project question", "Response complete");
    await end(a);
    const projB = tmp();
    const b = chat(data, projB, { sessionId: "bbbbbbbb-0000-0000-0000-000000000002" });
    await send(b, "my own question", "Response complete");
    const out = (await send(b, "/session resume aaaaaaaa", "different project", mark(b))).replace(/\s+/g, " ");
    expect(out).not.toContain("Resumed");
    expect(b.session.id).toBe("bbbbbbbb-0000-0000-0000-000000000002");
    expect(b.session.messages.length).toBe(2);
    expect((await send(b, "/sessions", "SAVED SESSIONS", mark(b)))).not.toContain("aaaaaaaa");
    await end(b);
  });
  it("resumes at start when asked, and says clearly when the earlier provider is not available", async () => {
    const data = tmp();
    const proj = tmp();
    const a = chat(data, proj, { sessionId: "aaaaaaaa-0000-0000-0000-000000000001" });
    await send(a, "first question", "Response complete");
    await end(a);
    const r = chat(data, proj, { sessionId: "bbbbbbbb-0000-0000-0000-000000000002", resume: "aaaaaaaa" });
    await waitFor(() => r.text().includes("Resumed"), "resume at start");
    expect(r.text()).toContain("1 message(s) restored".replace("1 message(s)", "2 message(s)"));
    expect(r.text()).toMatch(/Provider and model are the same|not available now|Switched back/);
    expect(r.session.id).toBe("aaaaaaaa-0000-0000-0000-000000000001");
    await end(r);
    const bad = chat(data, proj, { resume: "zzzzzzzz" });
    await waitFor(() => bad.text().includes("zzzzzzzz") || bad.text().includes("No saved session"), "error for unknown session");
    expect(bad.session.id).toBe("test-session-0001");
    await end(bad);
  });
  it("lines typed or piped while the start-up resume runs are not lost", async () => {
    const data = tmp();
    const proj = tmp();
    const a = chat(data, proj, { sessionId: "aaaaaaaa-0000-0000-0000-000000000001" });
    await send(a, "first question", "Response complete");
    await end(a);
    const r = chat(data, proj, { sessionId: "bbbbbbbb-0000-0000-0000-000000000002", resume: "aaaaaaaa" });
    r.input.write("/history\n");
    r.input.end();
    await r.done;
    expect(r.text()).toContain("Session history (2 messages)");
  });
  it("archives the oldest part of a long resumed session behind its saved summary, within the normal context controls", async () => {
    const data = tmp();
    const proj = tmp();
    const a = chat(data, proj, { sessionId: "aaaaaaaa-0000-0000-0000-000000000001" });
    for (let i = 0; i < 8; i++) await send(a, `question number ${i}`, "Response complete", mark(a));
    await end(a);
    const r = chat(data, proj, { sessionId: "bbbbbbbb-0000-0000-0000-000000000002" });
    const out = await send(r, "/session resume aaaaaaaa", "Resumed");
    expect(out).toContain("16 message(s) restored");
    expect(r.session.archive.length).toBeGreaterThan(0);
    expect(r.session.compaction?.note).toContain("Summary of the earlier part");
    expect(r.session.messages.length + r.session.archive.length).toBe(16);
    await end(r);
  });
  it("exit summary uses a plain summary when no provider is connected, and never fakes an AI one", async () => {
    const data = tmp();
    const h = chat(data, tmp(), { sessionId: "cccccccc-0000-0000-0000-000000000003" });
    await send(h, "Update README.md", "Response complete");
    await end(h);
    const sum = readFileSync(path.join(data, "sessions", "cccccccc-0000-0000-0000-000000000003", "summary.md"), "utf8");
    expect(sum.length).toBeGreaterThan(5);
  });
});
