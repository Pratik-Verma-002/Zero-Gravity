import { createHash, randomBytes } from "node:crypto";
import { appendFile, copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import type { OsFamily } from "../platform/detect";
import { pathApiFor } from "../platform/paths";
import { atomicWriteFile, ensureDir } from "../utils/fs";
import { migrateMemoryFile, type Migrated } from "./memory-migration";
import { FORMAT_VERSION, MemoryError, type MemoryFile, type MemoryScope } from "./memory-types";

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const BACKUPS_KEPT = 3;

/** Where everything lives under the zg data folder. Pure: tests can ask for Windows or Termux layouts. */
export class Layout {
  readonly dataDir: string;
  readonly #p: typeof import("node:path").posix;
  constructor(dataDir: string, os: OsFamily) {
    this.dataDir = dataDir;
    this.#p = pathApiFor(os);
  }
  join(...parts: string[]): string {
    return this.#p.join(this.dataDir, ...parts);
  }
  get globalFile(): string {
    return this.join("global", "preferences.json");
  }
  get globalIndex(): string {
    return this.join("global", "index.json");
  }
  projectDir(id: string): string {
    return this.join("projects", id);
  }
  memoryFile(scope: MemoryScope): string {
    return scope.kind === "global" ? this.globalFile : this.#p.join(this.projectDir(scope.projectId), "memory.json");
  }
  indexFile(scope: MemoryScope): string {
    return scope.kind === "global" ? this.globalIndex : this.#p.join(this.projectDir(scope.projectId), "index.json");
  }
  get sessionsDir(): string {
    return this.join("sessions");
  }
  sessionDir(id: string): string {
    return this.join("sessions", id);
  }
  sessionFile(id: string, name: "metadata.json" | "messages.jsonl" | "summary.md"): string {
    return this.#p.join(this.sessionDir(id), name);
  }
  backupDir(scope: MemoryScope): string {
    return this.join("backups", "memory", scope.kind === "global" ? "global" : `project-${scope.projectId}`);
  }
  get exportsDir(): string {
    return this.join("exports");
  }
}

/**
 * Stable identity of a project folder: a hash of its real, normalised path. Two folders never share an
 * identity, and a session or memory file can be checked against the folder zg is running in.
 * (Windows paths are compared case-insensitively.)
 */
export async function projectIdFor(root: string, os: OsFamily): Promise<{ id: string; path: string }> {
  const api = pathApiFor(os);
  let real = root;
  try {
    real = await realpath(root);
  } catch {
    /* the folder may be simulated or gone; fall back to the given path */
  }
  let norm = api.normalize(real);
  while (norm.length > 1 && (norm.endsWith("/") || norm.endsWith("\\")) && !/^[A-Za-z]:[\\/]$/.test(norm)) norm = norm.slice(0, -1);
  const key = os === "windows" ? norm.toLowerCase() : norm;
  return { id: createHash("sha256").update(key).digest("hex").slice(0, 16), path: norm };
}

export function newId(bytes = 4): string {
  return randomBytes(bytes).toString("hex");
}

async function readJsonFile(file: string): Promise<{ state: "missing" } | { state: "bad"; why: string } | { state: "ok"; value: unknown }> {
  let info;
  try {
    info = await stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    return { state: "bad", why: "it cannot be read" };
  }
  if (!info.isFile()) return { state: "bad", why: "it is not a regular file" };
  if (info.size > MAX_JSON_BYTES) return { state: "bad", why: "it is unexpectedly large" };
  try {
    return { state: "ok", value: JSON.parse(await readFile(file, "utf8")) as unknown };
  } catch (err) {
    return { state: "bad", why: err instanceof SyntaxError ? "it is not valid JSON" : "it cannot be read" };
  }
}

export interface LoadedMemory {
  file: MemoryFile;
  /** What happened while loading (recovered from a backup, migrated, started empty). Shown in `memory status`. */
  notes: string[];
}

/**
 * Reads and writes the JSON files. A damaged file never crashes the CLI: it is set aside as
 * `<name>.corrupt-<time>`, the newest valid backup is restored when there is one, and otherwise the
 * scope starts empty (with a note). A file from a NEWER zg is never replaced.
 */
export class MemoryStore {
  readonly layout: Layout;
  readonly #now: () => Date;

  constructor(layout: Layout, now: () => Date = () => new Date()) {
    this.layout = layout;
    this.#now = now;
  }

  empty(scope: MemoryScope, projectPath?: string): MemoryFile {
    return { version: FORMAT_VERSION, scope: scope.kind, ...(scope.kind === "project" ? { projectId: scope.projectId } : {}), ...(projectPath ? { projectPath } : {}), updatedAt: this.#now().toISOString(), entries: [] };
  }

  #info(scope: MemoryScope, projectPath?: string): { projectId?: string; projectPath?: string } {
    return scope.kind === "project" ? { projectId: scope.projectId, ...(projectPath ? { projectPath } : {}) } : {};
  }

  async load(scope: MemoryScope, projectPath?: string): Promise<LoadedMemory> {
    const file = this.layout.memoryFile(scope);
    const notes: string[] = [];
    const read = await readJsonFile(file);
    if (read.state === "missing") return { file: this.empty(scope, projectPath), notes };
    if (read.state === "ok") {
      try {
        const m: Migrated<MemoryFile> = migrateMemoryFile(read.value, scope.kind, this.#info(scope, projectPath), this.#now().toISOString());
        if (m.value.scope !== scope.kind || (scope.kind === "project" && m.value.projectId !== undefined && m.value.projectId !== scope.projectId)) {
          throw new MemoryError("corrupt", "The memory file belongs to a different project.");
        }
        if (m.migratedFrom !== null) notes.push(`Memory file was read as format ${FORMAT_VERSION} (it was format ${m.migratedFrom}); it will be rewritten on the next change.`);
        return { file: m.value, notes };
      } catch (err) {
        if (err instanceof MemoryError && err.code === "unsupported-version") throw err;
        return this.#recover(scope, projectPath, err instanceof MemoryError ? err.message : "the file is damaged");
      }
    }
    return this.#recover(scope, projectPath, `the file is unusable: ${read.why}`);
  }

  async #recover(scope: MemoryScope, projectPath: string | undefined, why: string): Promise<LoadedMemory> {
    const file = this.layout.memoryFile(scope);
    const notes: string[] = [];
    const stamp = this.#now().toISOString().replace(/[:.]/g, "-");
    try {
      await rename(file, `${file}.corrupt-${stamp}`);
      notes.push(`The memory file was set aside as ${file}.corrupt-${stamp} (${why}).`);
    } catch {
      notes.push(`The memory file could not be read (${why}) and could not be moved aside.`);
    }
    for (const b of await this.#backups(scope)) {
      const r = await readJsonFile(b);
      if (r.state !== "ok") continue;
      try {
        const m = migrateMemoryFile(r.value, scope.kind, this.#info(scope, projectPath), this.#now().toISOString());
        notes.push(`Restored the newest valid backup (${m.value.entries.length} entries).`);
        await this.#writeRaw(file, m.value);
        return { file: m.value, notes };
      } catch {
        /* try the next backup */
      }
    }
    notes.push("No valid backup was found, so memory for this scope starts empty.");
    return { file: this.empty(scope, projectPath), notes };
  }

  async #backups(scope: MemoryScope): Promise<string[]> {
    const dir = this.layout.backupDir(scope);
    try {
      const names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort().reverse();
      return names.map((n) => this.layout.backupDir(scope) + (dir.includes("\\") ? "\\" : "/") + n);
    } catch {
      return [];
    }
  }

  async #writeRaw(file: string, data: unknown): Promise<void> {
    try {
      await atomicWriteFile(file, `${JSON.stringify(data, null, 2)}\n`);
    } catch (err) {
      throw new MemoryError("storage", `The memory file could not be written (${(err as NodeJS.ErrnoException).code ?? "error"}). Nothing was changed.`, "Check that the zg data folder is writable.");
    }
  }

  /**
   * Save one scope. The previous version is copied to the backup folder first (the newest few are kept).
   * `purge` removes older backups afterwards, so that deleted entries do not linger in them.
   */
  async save(scope: MemoryScope, data: MemoryFile, opts: { purge?: boolean } = {}): Promise<void> {
    const file = this.layout.memoryFile(scope);
    const dir = this.layout.backupDir(scope);
    if (!opts.purge) {
      try {
        await lstat(file);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const stamp = this.#now().toISOString().replace(/[:.]/g, "-");
        await copyFile(file, `${dir}${dir.includes("\\") ? "\\" : "/"}${stamp}-${newId(2)}.json`);
        const all = await this.#backups(scope);
        for (const old of all.slice(BACKUPS_KEPT)) await rm(old, { force: true });
      } catch {
        /* no previous file, or backups unavailable: the write below still happens */
      }
    }
    await this.#writeRaw(file, { ...data, updatedAt: this.#now().toISOString() });
    if (opts.purge) await rm(dir, { recursive: true, force: true });
  }

  /** Remove a scope's memory file, index and backups. Used only by an explicit, confirmed clear. */
  async remove(scope: MemoryScope): Promise<void> {
    await rm(this.layout.memoryFile(scope), { force: true });
    await rm(this.layout.indexFile(scope), { force: true });
    await rm(this.layout.backupDir(scope), { recursive: true, force: true });
  }

  async readJson(file: string): ReturnType<typeof readJsonFile> {
    return readJsonFile(file);
  }

  async writeJson(file: string, data: unknown): Promise<void> {
    await this.#writeRaw(file, data);
  }

  async appendLines(file: string, text: string): Promise<void> {
    try {
      await ensureDir(this.layout.sessionsDir);
      await appendFile(file, text, { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      throw new MemoryError("storage", `Could not save to ${file} (${(err as NodeJS.ErrnoException).code ?? "error"}).`, "Check that the zg data folder is writable.");
    }
  }

  async ensure(dir: string): Promise<void> {
    try {
      await ensureDir(dir);
    } catch (err) {
      throw new MemoryError("storage", `The folder ${dir} could not be created (${(err as NodeJS.ErrnoException).code ?? "error"}).`, "Check that the zg data folder is writable.");
    }
  }
}
