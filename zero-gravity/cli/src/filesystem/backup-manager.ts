import { createHash, randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { FsError, fromNodeError } from "./filesystem-errors";

export interface BackupEntry {
  kind: "create" | "edit" | "delete" | "rename" | "move";
  /** Workspace-relative path affected (destination for rename/move). */
  path: string;
  from?: string;
  /** Hash of the file before the operation (edit/delete/rename/move), if it existed. */
  beforeHash?: string;
  /** Hash of the file after the operation (create/edit/rename/move). */
  afterHash?: string;
  /** Name of the stored copy of the original content inside the backup folder. */
  file?: string;
  mode?: number;
  /** Directories created for this operation (workspace-relative), outermost first. */
  createdDirs?: string[];
}

export interface BackupManifest {
  version: 1;
  id: string;
  createdAt: string;
  root: string;
  status: "pending" | "applied" | "rolled-back" | "restored";
  entries: BackupEntry[];
}

export interface BackupSummary {
  id: string;
  createdAt: string;
  status: BackupManifest["status"];
  files: string[];
}

/**
 * Stores original file content before approved modifications, one folder per operation id, in the
 * zg data directory (never inside the project). Existing backups are never overwritten, folders are
 * owner-only where the platform supports it, and listings never show file contents.
 */
export class BackupManager {
  readonly #base: string;

  constructor(dataDir: string, root: string) {
    const ws = createHash("sha256").update(root).digest("hex").slice(0, 12);
    this.#base = path.join(dataDir, "backups", ws);
  }

  get location(): string {
    return this.#base;
  }

  dirFor(id: string): string {
    if (!/^op-[0-9a-z-]{6,60}$/.test(id)) throw new FsError("invalid-operation", "That is not a valid operation id.");
    return path.join(this.#base, id);
  }

  newId(now: Date): string {
    const stamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    return `op-${stamp}-${randomBytes(3).toString("hex")}`;
  }

  async begin(id: string): Promise<string> {
    const dir = this.dirFor(id);
    try {
      await fsp.mkdir(this.#base, { recursive: true, mode: 0o700 });
      await fsp.mkdir(dir, { mode: 0o700 }); // fails if it exists: never reuse or overwrite
    } catch (err) {
      throw new FsError("backup-failed", `The backup folder could not be created${(err as { code?: string }).code === "EEXIST" ? " (id already used)" : ""}.`, "Nothing was changed. Check that the zg data folder is writable.");
    }
    return dir;
  }

  async saveContent(id: string, name: string, bytes: Uint8Array): Promise<void> {
    try {
      await fsp.writeFile(path.join(this.dirFor(id), name), bytes, { flag: "wx", mode: 0o600 });
    } catch {
      throw new FsError("backup-failed", "A backup copy could not be written, so nothing was changed.");
    }
  }

  async writeManifest(m: BackupManifest): Promise<void> {
    const file = path.join(this.dirFor(m.id), "manifest.json");
    const tmp = `${file}.tmp`;
    try {
      await fsp.writeFile(tmp, JSON.stringify(m, null, 2), { mode: 0o600 });
      await fsp.rename(tmp, file);
    } catch {
      throw new FsError("backup-failed", "The backup record could not be written.");
    }
  }

  async readManifest(id: string): Promise<BackupManifest> {
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(this.dirFor(id), "manifest.json"), "utf8")) as BackupManifest;
      if (raw.version !== 1 || raw.id !== id || !Array.isArray(raw.entries)) throw new Error("bad manifest");
      return raw;
    } catch (err) {
      if (err instanceof FsError) throw err;
      if ((err as { code?: string }).code === "ENOENT") throw new FsError("not-found", `There is no backup with id ${id}.`);
      throw new FsError("backup-failed", `The backup record for ${id} is unreadable.`);
    }
  }

  async readContent(id: string, name: string): Promise<Buffer> {
    if (!/^[0-9a-z.]+$/.test(name)) throw new FsError("backup-failed", "Invalid backup file name.");
    try {
      return await fsp.readFile(path.join(this.dirFor(id), name));
    } catch (err) {
      throw fromNodeError(err, `backup ${id}`);
    }
  }

  async list(limit = 50): Promise<BackupSummary[]> {
    let names: string[];
    try {
      names = (await fsp.readdir(this.#base)).filter((n) => n.startsWith("op-")).sort().reverse().slice(0, limit);
    } catch {
      return [];
    }
    const out: BackupSummary[] = [];
    for (const id of names) {
      try {
        const m = await this.readManifest(id);
        out.push({ id, createdAt: m.createdAt, status: m.status, files: m.entries.map((e) => e.path) });
      } catch {
        /* skip unreadable */
      }
    }
    return out;
  }
}
