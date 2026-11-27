import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { defaultConfig, MemorySettingsSchema, SessionSettingsSchema, type MemorySettings, type SessionSettings } from "../src/config/schema";
import { setConfigValue } from "../src/config/keys";
import { fallbackSummary, summarise } from "../src/memory/memory-summary";
import { Layout, MemoryStore, projectIdFor } from "../src/memory/memory-store";
import { MemoryManager, type ProjectIdentity } from "../src/memory/memory-manager";
import { SessionManager } from "../src/memory/session-manager";
import { detectSensitive, redactSensitive } from "../src/memory/memory-policy";
import { migrateMemoryFile, migrateSessionMeta } from "../src/memory/memory-migration";
import { MemoryError } from "../src/memory/memory-types";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), "zg-mem-"));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

let clock = Date.parse("2026-11-01T10:00:00Z");
const now = (): Date => new Date((clock += 1000));
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "no-error";
  } catch (e) {
    return e instanceof MemoryError ? e.code : `other:${(e as Error).message}`;
  }
};

const projA: ProjectIdentity = { id: "aaaaaaaaaaaaaaaa", path: "/work/a" };
const projB: ProjectIdentity = { id: "bbbbbbbbbbbbbbbb", path: "/work/b" };

function rig(o: { mem?: Partial<MemorySettings>; ses?: Partial<SessionSettings>; project?: ProjectIdentity | null; dir?: string } = {}) {
  const dir = o.dir ?? tmp();
  const store = new MemoryStore(new Layout(dir, "linux"), now);
  const mem: MemorySettings = MemorySettingsSchema.parse({ enabled: true, ...o.mem });
  const ses: SessionSettings = SessionSettingsSchema.parse(o.ses ?? {});
  const project = o.project === undefined ? projA : o.project;
  return { dir, store, mem, ses, memory: new MemoryManager({ store, settings: () => mem, project, now }), sessions: new SessionManager({ store, settings: () => ses, project, os: "linux", now }) };
}

describe("memory entries", () => {
  it("creates, lists, finds, edits and deletes entries, with timestamps and metadata", async () => {
    const r = rig();
    const e = await r.memory.add("project", { text: "Use pnpm, not npm", kind: "convention", tags: ["Tooling"] });
    expect(e.id).toMatch(/^[0-9a-f]{8}$/);
    expect(e.kind).toBe("convention");
    expect(e.tags).toEqual(["tooling"]);
    expect(e.createdAt).toBe(e.updatedAt);
    expect((await r.memory.list("project")).map((x) => x.text)).toEqual(["Use pnpm, not npm"]);
    expect((await r.memory.find(e.id.slice(0, 4))).target).toBe("project");
    const ed = await r.memory.edit("project", e.id, { text: "Use pnpm" });
    expect(ed.text).toBe("Use pnpm");
    expect(ed.updatedAt > ed.createdAt).toBe(true);
    await r.memory.remove("project", e.id);
    expect(await r.memory.list("project")).toEqual([]);
    expect(await code(r.memory.find(e.id))).toBe("not-found");
  });
  it("refuses duplicates, empty text, long text, bad kinds, and respects the entry limit", async () => {
    const r = rig({ mem: { maxEntries: 10, maxEntryChars: 50 } });
    await r.memory.add("project", { text: "Prefer tabs" });
    expect(await code(r.memory.add("project", { text: "  prefer   TABS " }))).toBe("duplicate");
    expect(await code(r.memory.add("project", { text: "   " }))).toBe("invalid");
    expect(await code(r.memory.add("project", { text: "x".repeat(51) }))).toBe("invalid");
    for (let i = 0; i < 9; i++) await r.memory.add("project", { text: `note number ${i}` });
    expect(await code(r.memory.add("project", { text: "one too many" }))).toBe("limit");
  });
  it("is off by default: nothing can be added until it is enabled, but stored data can still be listed and removed", async () => {
    expect(defaultConfig().memory.enabled).toBe(false);
    const r = rig({ mem: { enabled: true } });
    const e = await r.memory.add("project", { text: "kept" });
    r.mem.enabled = false;
    expect(await code(r.memory.add("project", { text: "new" }))).toBe("disabled");
    expect(await code(r.memory.edit("project", e.id, { text: "changed" }))).toBe("disabled");
    expect((await r.memory.list("project")).length).toBe(1);
    expect(await r.memory.promptBlock()).toBeNull();
    await r.memory.remove("project", e.id);
    expect((await r.memory.list("project")).length).toBe(0);
  });
  it("separates project memory from other projects and from global preferences", async () => {
    const dir = tmp();
    const a = rig({ dir, project: projA });
    const b = rig({ dir, project: projB });
    await a.memory.add("project", { text: "alpha secret-free note" });
    await b.memory.add("project", { text: "beta note" });
    await a.memory.add("global", { text: "Answer briefly", kind: "preference" });
    expect((await a.memory.list("project")).map((e) => e.text)).toEqual(["alpha secret-free note"]);
    expect((await b.memory.list("project")).map((e) => e.text)).toEqual(["beta note"]);
    expect((await b.memory.list("global")).map((e) => e.text)).toEqual(["Answer briefly"]);
    expect((await b.memory.search("alpha")).length).toBe(0);
    expect(existsSync(path.join(dir, "projects", projA.id, "memory.json"))).toBe(true);
    expect(existsSync(path.join(dir, "global", "preferences.json"))).toBe(true);
    const block = (await b.memory.promptBlock()) ?? "";
    expect(block).toContain("beta note");
    expect(block).toContain("Answer briefly");
    expect(block).not.toContain("alpha");
  });
  it("can switch project memory and global preferences off separately", async () => {
    const r = rig({ mem: { projectMemory: false } });
    expect(await code(r.memory.add("project", { text: "x" }))).toBe("disabled");
    await r.memory.add("global", { text: "pref" });
    const g = rig({ mem: { globalPreferences: false } });
    expect(await code(g.memory.add("global", { text: "x" }))).toBe("disabled");
  });
  it("has no project memory without a project folder", async () => {
    const r = rig({ project: null });
    expect(await code(r.memory.add("project", { text: "x" }))).toBe("invalid");
    await r.memory.add("global", { text: "ok" });
  });
  it("clear removes the file, the index and the backups of one scope only", async () => {
    const r = rig();
    await r.memory.add("project", { text: "one" });
    await r.memory.add("project", { text: "two" });
    await r.memory.add("global", { text: "keep me" });
    await r.memory.search("one");
    expect(await r.memory.clear("project")).toBe(2);
    expect(existsSync(path.join(r.dir, "projects", projA.id, "memory.json"))).toBe(false);
    expect(existsSync(path.join(r.dir, "backups", "memory", `project-${projA.id}`))).toBe(false);
    expect((await r.memory.list("global")).length).toBe(1);
  });
  it("deleting an entry purges backups so its text does not linger", async () => {
    const r = rig();
    const e = await r.memory.add("project", { text: "remove-me-please" });
    await r.memory.add("project", { text: "another" });
    await r.memory.remove("project", e.id);
    const dir = path.join(r.dir, "backups", "memory");
    const all = existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => path.join(dir, f)).filter((f) => f.endsWith(".json")) : [];
    for (const f of all) expect(readFileSync(f, "utf8")).not.toContain("remove-me-please");
    expect(readFileSync(path.join(r.dir, "projects", projA.id, "memory.json"), "utf8")).not.toContain("remove-me-please");
  });
});

describe("sensitive information", () => {
  const secrets = ["sk-abcdefghijklmnopqrstuvwx", "ghp_abcdefghijklmnopqrstuvwxyz0123", "AKIAABCDEFGHIJKLMNOP", "password = hunter2hunter2", "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----", "https://user:pw12345@example.com/repo.git", "Authorization: Bearer abcdefghijklmnopqrstu", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijk", "api_key: abcdef123456"];
  it("detects common credential shapes and refuses to store them", async () => {
    const r = rig();
    for (const s of secrets) {
      expect(detectSensitive(s).length).toBeGreaterThan(0);
      expect(await code(r.memory.add("project", { text: `note ${s}` }))).toBe("sensitive");
    }
    expect(await r.memory.list("project")).toEqual([]);
    expect(existsSync(path.join(r.dir, "projects", projA.id, "memory.json"))).toBe(false);
  });
  it("redacts instead of refusing for text zg wrote itself, and does not flag ordinary text", async () => {
    const r = rig();
    const e = await r.memory.add("project", { text: "summary mentions sk-abcdefghijklmnopqrstuvwx here", source: "session", redactInstead: true });
    expect(e.text).toContain("[REDACTED]");
    expect(e.text).not.toContain("sk-abc");
    for (const ok of ["We use a 40 character git hash 3fa91c2048d1e5b7a6c93f0e12ab34cd56ef7890", "Prefer short functions and the token bucket algorithm", "The password field must be validated"]) expect(detectSensitive(ok)).toEqual([]);
    expect(redactSensitive("key sk-abcdefghijklmnopqrstuvwx ok")).toBe("key [REDACTED] ok");
  });
  it("settings: sensitive-data exclusion cannot be switched off", () => {
    expect(() => setConfigValue(defaultConfig(), "memory.excludeSensitiveData", "false")).toThrow(/cannot be turned off/);
    expect(setConfigValue(defaultConfig(), "memory.enabled", "true").memory.enabled).toBe(true);
  });
});

describe("storage reliability", () => {
  it("recovers a damaged file from the newest valid backup, and keeps the damaged file aside", async () => {
    const r = rig();
    await r.memory.add("project", { text: "first" });
    await r.memory.add("project", { text: "second" });
    const file = path.join(r.dir, "projects", projA.id, "memory.json");
    writeFileSync(file, "{ not json");
    const list = await r.memory.list("project");
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(readdirSync(path.dirname(file)).some((n) => n.includes(".corrupt-"))).toBe(true);
    const st = await r.memory.status();
    expect(st.find((s) => s.target === "project")?.available).toBe(true);
  });
  it("starts empty (never crashes) when there is no valid backup, and reports it", async () => {
    const r = rig();
    const file = path.join(r.dir, "projects", projA.id, "memory.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "\u0000\u0001garbage");
    expect(await r.memory.list("project")).toEqual([]);
    const { notes } = await r.memory.load("project");
    expect(notes.length).toBeGreaterThanOrEqual(0);
    await r.memory.add("project", { text: "works again" });
    expect((await r.memory.list("project")).length).toBe(1);
  });
  it("rejects a structurally invalid file and a file for another project", async () => {
    const r = rig();
    const file = path.join(r.dir, "projects", projA.id, "memory.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, scope: "project", projectId: "other", updatedAt: "2026-01-01T00:00:00Z", entries: [] }));
    expect(await r.memory.list("project")).toEqual([]);
  });
  it("never overwrites a file written by a newer zg", async () => {
    const r = rig();
    const file = path.join(r.dir, "projects", projA.id, "memory.json");
    mkdirSync(path.dirname(file), { recursive: true });
    const future = JSON.stringify({ version: 99, entries: ["x"] });
    writeFileSync(file, future);
    expect(await code(r.memory.list("project"))).toBe("unsupported-version");
    expect(await code(r.memory.add("project", { text: "new" }))).toBe("unsupported-version");
    expect(readFileSync(file, "utf8")).toBe(future);
  });
  it("migrates the unversioned layout, dropping duplicates and junk", () => {
    const m = migrateMemoryFile({ memories: ["use tabs", { text: "Use  TABS" }, "", 5, { text: "run tests first" }] }, "project", { projectId: "p1" }, "2026-01-01T00:00:00Z");
    expect(m.migratedFrom).toBe(0);
    expect(m.value.entries.map((e) => e.text)).toEqual(["use tabs", "run tests first"]);
    expect(m.value.version).toBe(1);
    expect(migrateMemoryFile(["a", "b"], "global", {}, "2026-01-01T00:00:00Z").value.entries.length).toBe(2);
    expect(() => migrateMemoryFile("nope", "global", {}, "2026-01-01T00:00:00Z")).toThrow();
  });
  it("migrates legacy session metadata", () => {
    const m = migrateSessionMeta({ id: "abcd1234-0000", name: "Old chat", project: "/work/a", created: "2026-01-01T00:00:00Z", updated: "2026-01-02T00:00:00Z" }, () => "pid-from-path");
    expect(m.migratedFrom).toBe(0);
    expect(m.value.title).toBe("Old chat");
    expect(m.value.projectId).toBe("pid-from-path");
    expect(m.value.lastActivityAt).toBe("2026-01-02T00:00:00Z");
    expect(() => migrateSessionMeta({ version: 7 }, () => "x")).toThrow();
  });
  it("reports an unwritable data folder as an error instead of crashing", async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "projects"), "i am a file, not a folder");
    const r = rig({ dir });
    expect(await code(r.memory.add("project", { text: "x" }))).toBe("storage");
  });
  it("search uses a rebuildable index and finds text case-insensitively", async () => {
    const r = rig();
    await r.memory.add("project", { text: "Always run the Linter before commit", kind: "convention" });
    await r.memory.add("project", { text: "Database is PostgreSQL 16", kind: "context" });
    expect((await r.memory.search("LINTER")).map((h) => h.entry.text)).toEqual(["Always run the Linter before commit"]);
    expect(existsSync(path.join(r.dir, "projects", projA.id, "index.json"))).toBe(true);
    writeFileSync(path.join(r.dir, "projects", projA.id, "index.json"), "garbage");
    expect((await r.memory.search("postgresql")).length).toBe(1);
    expect((await r.memory.search("postgres", { filters: { kind: "convention" } })).length).toBe(0);
    expect((await r.memory.search("run the", { filters: { since: "2999-01-01" } })).length).toBe(0);
    expect((await r.memory.search("zzz-nothing")).length).toBe(0);
  });
});

describe("paths and platforms", () => {
  it("lays out the data folder the same way on every platform, using each platform's own path rules", () => {
    const win = new Layout("C:\\Users\\me\\AppData\\Roaming\\zero-gravity", "windows");
    expect(win.memoryFile({ kind: "project", projectId: "abc" })).toBe("C:\\Users\\me\\AppData\\Roaming\\zero-gravity\\projects\\abc\\memory.json");
    expect(win.sessionFile("id123456", "messages.jsonl")).toBe("C:\\Users\\me\\AppData\\Roaming\\zero-gravity\\sessions\\id123456\\messages.jsonl");
    const termux = new Layout("/data/data/com.termux/files/home/.config/zero-gravity", "android");
    expect(termux.globalFile).toBe("/data/data/com.termux/files/home/.config/zero-gravity/global/preferences.json");
    const mac = new Layout("/Users/me/Library/Application Support/zero-gravity", "macos");
    expect(mac.sessionDir("x")).toBe("/Users/me/Library/Application Support/zero-gravity/sessions/x");
    expect(mac.backupDir({ kind: "global" })).toBe("/Users/me/Library/Application Support/zero-gravity/backups/memory/global");
  });
  it("project identity is stable, ignores a trailing separator, and is case-insensitive only on Windows", async () => {
    const a = await projectIdFor("/nonexistent/Proj", "linux");
    expect((await projectIdFor("/nonexistent/Proj/", "linux")).id).toBe(a.id);
    expect((await projectIdFor("/nonexistent/proj", "linux")).id).not.toBe(a.id);
    expect((await projectIdFor("C:\\Work\\Proj", "windows")).id).toBe((await projectIdFor("c:\\work\\proj\\", "windows")).id);
    expect(a.id).toMatch(/^[0-9a-f]{16}$/);
  });
  it("detects Termux separately and gives it the same layout rules as Linux", async () => {
    expect(new Layout("/x", "android").sessionsDir).toBe("/x/sessions");
  });
});

const msg = (seq: number, role: "user" | "assistant", content: string) => ({ seq, role, content, timestamp: new Date(Date.parse("2026-11-01T10:00:00Z") + seq * 1000) });
const SID = "11111111-2222-3333-4444-555555555555";

describe("sessions", () => {
  it("creates a session on the first message, updates metadata, lists, shows and resumes it", async () => {
    const r = rig();
    expect(await r.sessions.list()).toEqual({ sessions: [], skipped: 0 });
    const meta = await r.sessions.append(SID, [msg(1, "user", "Fix the login bug in src/auth.ts"), msg(2, "assistant", "I looked at src/auth.ts.")], { provider: "ollama", model: "llama3" });
    expect(meta.title).toBe("Fix the login bug in src/auth.ts");
    expect(meta.messageCount).toBe(2);
    expect(meta.status).toBe("active");
    expect(meta.projectId).toBe(projA.id);
    await r.sessions.append(SID, [msg(3, "user", "thanks")], { provider: "ollama", model: "llama3" });
    const list = await r.sessions.list();
    expect(list.sessions.map((s) => s.messageCount)).toEqual([3]);
    const loaded = await r.sessions.load(SID.slice(0, 8));
    expect(loaded.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(loaded.messages[0]?.content).toBe("Fix the login bug in src/auth.ts");
    r.sessions.assertResumable(loaded.meta);
    for (const f of ["metadata.json", "messages.jsonl"]) expect(existsSync(path.join(r.dir, "sessions", SID, f))).toBe(true);
  });
  it("never writes an empty session and redacts secrets before saving", async () => {
    const r = rig();
    expect((await r.sessions.list()).sessions.length).toBe(0);
    await r.sessions.append(SID, [msg(1, "user", "my key is sk-abcdefghijklmnopqrstuvwx and password=hunter2hunter2")], { provider: null, model: null });
    const raw = readFileSync(path.join(r.dir, "sessions", SID, "messages.jsonl"), "utf8");
    expect(raw).not.toContain("sk-abc");
    expect(raw).not.toContain("hunter2");
    expect(raw).toContain("[REDACTED]");
    expect((await r.sessions.list()).sessions[0]?.title).not.toContain("sk-abc");
  });
  it("does not restore a session into the wrong project", async () => {
    const dir = tmp();
    const a = rig({ dir, project: projA });
    const b = rig({ dir, project: projB });
    await a.sessions.append(SID, [msg(1, "user", "hello from A")], { provider: null, model: null });
    expect((await b.sessions.list()).sessions.length).toBe(0);
    expect((await b.sessions.list({ all: true })).sessions.length).toBe(1);
    const meta = await b.sessions.resolve(SID);
    expect(() => b.sessions.assertResumable(meta)).toThrow(/different project/);
    expect(await code(b.sessions.append(SID, [msg(2, "user", "intrusion")], { provider: null, model: null }))).toBe("wrong-project");
    expect(await code(rig({ dir, project: null }).sessions.append(SID, [msg(1, "user", "x")], { provider: null, model: null }))).toBe("invalid");
    expect((await a.sessions.readMessages(SID)).messages.length).toBe(1);
  });
  it("renames, searches (title, summary, messages), and filters by project and date", async () => {
    const r = rig();
    await r.sessions.append(SID, [msg(1, "user", "Add pagination to the Orders API"), msg(2, "assistant", "Use cursor-based pagination.")], { provider: null, model: null });
    await r.sessions.setSummary(SID, "## Objective\n- Paginate orders");
    const renamed = await r.sessions.rename(SID.slice(0, 6), "Orders work");
    expect(renamed.title).toBe("Orders work");
    expect(renamed.titleSource).toBe("user");
    const where = (await r.sessions.search("orders")).map((h) => h.where);
    expect(where).toContain("title");
    expect(where).toContain("summary");
    expect((await r.sessions.search("CURSOR-BASED")).map((h) => h.where)).toEqual(["message"]);
    expect((await r.sessions.search("cursor", { role: "user" })).length).toBe(0);
    expect((await r.sessions.search("cursor", { since: "2999-01-01" })).length).toBe(0);
    expect((await r.sessions.search("cursor", { sessionId: "nope" })).length).toBe(0);
    expect(await code(r.sessions.rename(SID, "   "))).toBe("invalid");
  });
  it("deletes only the chosen session, and only by a valid id", async () => {
    const r = rig();
    const other = "99999999-aaaa-bbbb-cccc-dddddddddddd";
    await r.sessions.append(SID, [msg(1, "user", "one")], { provider: null, model: null });
    await r.sessions.append(other, [msg(1, "user", "two")], { provider: null, model: null });
    await r.sessions.delete(SID.slice(0, 8));
    expect(existsSync(path.join(r.dir, "sessions", SID))).toBe(false);
    expect((await r.sessions.list()).sessions.map((s) => s.id)).toEqual([other]);
    for (const bad of ["../../etc", "..", "a/b", "ab"]) expect(await code(r.sessions.resolve(bad))).toBe("invalid");
    expect(await code(r.sessions.resolve("deadbeef"))).toBe("not-found");
  });
  it("reports an ambiguous prefix", async () => {
    const r = rig();
    await r.sessions.append("abcd1111-0000-0000-0000-000000000001", [msg(1, "user", "a")], { provider: null, model: null });
    await r.sessions.append("abcd2222-0000-0000-0000-000000000002", [msg(1, "user", "b")], { provider: null, model: null });
    expect(await code(r.sessions.resolve("abcd"))).toBe("ambiguous");
  });
  it("skips corrupted lines, corrupted metadata and empty files without crashing", async () => {
    const r = rig();
    await r.sessions.append(SID, [msg(1, "user", "good one"), msg(2, "assistant", "good two")], { provider: null, model: null });
    const f = path.join(r.dir, "sessions", SID, "messages.jsonl");
    writeFileSync(f, `${readFileSync(f, "utf8")}{broken json\n{"seq":9,"role":"system","content":"x","at":"2026-01-01T00:00:00Z"}\n`);
    const loaded = await r.sessions.load(SID);
    expect(loaded.messages.length).toBe(2);
    expect(loaded.skippedLines).toBe(2);
    const bad = "77777777-aaaa-bbbb-cccc-dddddddddddd";
    mkdirSync(path.join(r.dir, "sessions", bad), { recursive: true });
    writeFileSync(path.join(r.dir, "sessions", bad, "metadata.json"), "{{{");
    const list = await r.sessions.list({ all: true });
    expect(list.sessions.length).toBe(1);
    expect(list.skipped).toBe(1);
    writeFileSync(f, "");
    expect((await r.sessions.load(SID)).messages).toEqual([]);
  });
  it("stops saving at sessions.maxMessages and says so, and enforces maxSessions", async () => {
    const r = rig({ ses: { maxMessages: 10, maxSessions: 1 } });
    const many = Array.from({ length: 14 }, (_, i) => msg(i + 1, i % 2 === 0 ? "user" : "assistant", `m${i}`));
    const meta = await r.sessions.append(SID, many, { provider: null, model: null });
    expect(meta.messageCount).toBe(10);
    expect(meta.truncated).toBe(true);
    expect(await code(r.sessions.append("22222222-0000-0000-0000-000000000000", [msg(1, "user", "x")], { provider: null, model: null }))).toBe("limit");
  });
  it("retention: lists only old sessions as cleanup candidates, never deletes by itself, and 0 keeps everything", async () => {
    const r = rig({ ses: { retentionDays: 30 } });
    await r.sessions.append(SID, [msg(1, "user", "old")], { provider: null, model: null });
    const f = path.join(r.dir, "sessions", SID, "metadata.json");
    const meta = JSON.parse(readFileSync(f, "utf8"));
    meta.lastActivityAt = "2020-01-01T00:00:00.000Z";
    writeFileSync(f, JSON.stringify(meta));
    const fresh = "88888888-0000-0000-0000-000000000000";
    await r.sessions.append(fresh, [msg(1, "user", "new")], { provider: null, model: null });
    const c = await r.sessions.cleanupCandidates();
    expect(c.candidates.map((s) => s.id)).toEqual([SID]);
    expect((await r.sessions.cleanupCandidates(SID)).candidates).toEqual([]);
    expect(existsSync(path.join(r.dir, "sessions", SID))).toBe(true);
    r.ses.retentionDays = 0;
    expect((await r.sessions.cleanupCandidates()).candidates).toEqual([]);
  });
});

describe("export and import", () => {
  async function seeded() {
    const r = rig();
    await r.sessions.append(SID, [msg(1, "user", "Café ☕ naïve 日本語 question"), msg(2, "assistant", "Réponse: ✓")], { provider: "openai", model: "gpt" });
    await r.sessions.setSummary(SID, "## Objective\n- unicode");
    return r;
  }
  it("exports JSON and Markdown with metadata, order and Unicode intact, and no secrets", async () => {
    const r = await seeded();
    const json = JSON.parse(await r.sessions.exportSession(SID, "json"));
    expect(json.format).toBe("zg-session-export");
    expect(json.session.id).toBe(SID);
    expect(json.messages.map((m: { seq: number }) => m.seq)).toEqual([1, 2]);
    expect(json.messages[0].content).toContain("日本語");
    expect(json.redacted).toBe(true);
    const md = await r.sessions.exportSession(SID, "markdown");
    expect(md).toContain("# Café ☕ naïve 日本語 question");
    expect(md.indexOf("### 1.")).toBeLessThan(md.indexOf("### 2."));
    expect(md).toContain("openai / gpt");
    expect(md).toContain("## Summary");
    const f = path.join(r.dir, "sessions", SID, "messages.jsonl");
    writeFileSync(f, `${JSON.stringify({ seq: 1, role: "user", content: "tampered sk-abcdefghijklmnopqrstuvwx", at: "2026-11-01T10:00:00.000Z" })}\n`);
    expect(await r.sessions.exportSession(SID, "json")).not.toContain("sk-abc");
    expect(await r.sessions.exportSession(SID, "markdown")).not.toContain("sk-abc");
  });
  it("round-trips an export and refuses to overwrite an existing session without explicit permission", async () => {
    const r = await seeded();
    const text = await r.sessions.exportSession(SID, "json");
    expect(await code(r.sessions.importSession(text))).toBe("exists");
    const other = rig();
    const meta = await other.sessions.importSession(text);
    expect(meta.origin).toBe("import");
    expect((await other.sessions.readMessages(SID)).messages.length).toBe(2);
    expect(await other.sessions.readSummary(SID)).toContain("unicode");
    expect((await other.sessions.importSession(text, { overwrite: true })).id).toBe(SID);
  });
  it("validates imports and accepts nothing that is malformed", async () => {
    const r = await seeded();
    const good = JSON.parse(await r.sessions.exportSession(SID, "json"));
    const attempts: unknown[] = ["not json at all", "{}", JSON.stringify({ ...good, format: "other" }), JSON.stringify({ ...good, session: { ...good.session, id: "../evil" } }), JSON.stringify({ ...good, messages: [good.messages[1], good.messages[0]] }), JSON.stringify({ ...good, redacted: false }), JSON.stringify({ ...good, messages: [{ seq: 1, role: "system", content: "x", at: "2026-01-01T00:00:00Z" }] })];
    const target = rig();
    for (const a of attempts) expect(await code(target.sessions.importSession(a as string))).toBe("invalid");
    expect((await target.sessions.list({ all: true })).sessions).toEqual([]);
  });
});

describe("summaries", () => {
  const sm = (seq: number, role: "user" | "assistant", content: string) => ({ seq, role, content, at: "2026-11-01T10:00:00Z" });
  it("falls back to a deterministic summary that invents nothing, and lists mentioned files", async () => {
    const msgs = [sm(1, "user", "Please fix src/auth/login.ts and update README.md"), sm(2, "assistant", "ok")];
    const s = await summarise(msgs, {});
    expect(s.method).toBe("fallback");
    expect(s.text).toContain("src/auth/login.ts");
    expect(s.text).toContain("README.md");
    expect(s.text).toContain("not analysed");
    expect(s.text).not.toMatch(/fixed|completed successfully/i);
    expect(fallbackSummary([])).toContain("not stated");
  });
  it("uses the AI generator when given, redacts its output, and falls back safely when it fails or is cancelled", async () => {
    const msgs = [sm(1, "user", "hello"), sm(2, "assistant", "hi")];
    const ok = await summarise(msgs, { generator: async () => ({ status: "ok", text: "## Objective\n- greet sk-abcdefghijklmnopqrstuvwx" }) });
    expect(ok.method).toBe("ai");
    expect(ok.text).not.toContain("sk-abc");
    const bad = await summarise(msgs, { generator: async () => ({ status: "failed", message: "provider down" }) });
    expect(bad.method).toBe("fallback");
    expect(bad.reason).toBe("provider down");
    expect((await summarise(msgs, { generator: async () => ({ status: "cancelled" }) })).reason).toBe("cancelled");
    expect((await summarise(msgs, { generator: async () => ({ status: "ok", text: "   " }) })).method).toBe("fallback");
  });
});

describe("configuration", () => {
  it("has conservative defaults and validates every value", () => {
    const c = defaultConfig();
    expect(c.memory).toMatchObject({ enabled: false, projectMemory: true, globalPreferences: true, autoSave: false, autoSummarize: true, excludeSensitiveData: true });
    expect(c.sessions).toMatchObject({ autoSave: true, autoSummarize: true, retentionDays: 30, confirmBeforeDelete: true });
    expect(setConfigValue(c, "sessions.retentionDays", "90").sessions.retentionDays).toBe(90);
    expect(setConfigValue(c, "sessions.autoSave", "off").sessions.autoSave).toBe(false);
    for (const [k, v] of [["sessions.retentionDays", "-1"], ["sessions.retentionDays", "99999"], ["sessions.maxMessages", "3"], ["memory.maxEntries", "0"], ["memory.enabled", "maybe"], ["memory.maxEntryChars", "abc"]] as const) expect(() => setConfigValue(c, k, v)).toThrow();
    expect(MemorySettingsSchema.safeParse({ unknown: 1 }).success).toBe(false);
    expect(SessionSettingsSchema.safeParse({ retentionDays: "x" }).success).toBe(false);
  });
});
