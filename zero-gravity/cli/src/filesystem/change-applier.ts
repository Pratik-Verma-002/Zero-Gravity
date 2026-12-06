import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import type { FilesystemSettings } from "../config/schema";
import type { BackupEntry, BackupManager, BackupManifest } from "./backup-manager";
import { FsError, fromNodeError } from "./filesystem-errors";
import { sha256 } from "./file-metadata";
import { UserApproval, type FsCategory, type FsPermissions } from "./fs-permissions";
import type { ChangeSet, PlannedChange } from "./operations";
import type { PathValidator } from "./path-validator";

export interface ApplyDeps {
  v: PathValidator;
  perms: FsPermissions;
  settings: () => FilesystemSettings;
  backups: BackupManager;
  now: () => Date;
}

export interface AppliedChange {
  kind: PlannedChange["kind"];
  path: string;
  from?: string;
  added: number;
  removed: number;
  bytes?: number;
}

export interface ApplyResult {
  operationId: string;
  applied: AppliedChange[];
  backup: { id: string; location: string } | null;
}

const CATEGORY: Record<PlannedChange["kind"], FsCategory> = { create: "create_file", edit: "edit_file", delete: "delete_file", rename: "rename_file", move: "move_file" };

export async function hashOf(abs: string): Promise<string | null> {
  try {
    return sha256(await fsp.readFile(abs));
  } catch {
    return null;
  }
}

/** Write via a temporary file in the same folder, then rename: readers never see a half-written file. */
export async function atomicWrite(abs: string, data: Uint8Array, mode: number | undefined): Promise<void> {
  const tmp = path.join(path.dirname(abs), `.zg-tmp-${randomBytes(5).toString("hex")}`);
  try {
    await fsp.writeFile(tmp, data, { flag: "wx", mode: mode ?? 0o644 });
    if (mode !== undefined) {
      try {
        await fsp.chmod(tmp, mode);
      } catch {
        /* some filesystems (FAT on Android storage, for example) ignore modes */
      }
    }
    await fsp.rename(tmp, abs);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function removeEmptyDirs(root: string, dirs: readonly string[]): Promise<void> {
  for (const rel of [...dirs].reverse()) {
    try {
      await fsp.rmdir(path.join(root, ...rel.split("/")));
    } catch {
      /* not empty or already gone: leave it */
    }
  }
}

interface Prepared {
  change: PlannedChange;
  abs: string;
  fromAbs?: string;
  original?: Buffer;
}

/**
 * Apply an approved change set. All-or-nothing in intent: every path is re-validated and every
 * file's current hash is compared with the one the user reviewed BEFORE anything is changed (stale
 * edits are refused, never merged over), originals are backed up first, and if a step fails the
 * steps already done are undone. The result describes only what really happened.
 */
export async function applyChangeSet(d: ApplyDeps, set: ChangeSet, approval: UserApproval): Promise<ApplyResult> {
  if (!(approval instanceof UserApproval) || approval.changeSetId !== set.id) throw new FsError("not-approved", "These changes were not approved by you, so nothing was changed.");
  if (set.needsDeleteConfirmation && !approval.confirmedDeletion) throw new FsError("not-approved", "Deleting files needs your explicit confirmation, so nothing was changed.");
  if (set.root !== d.v.root) throw new FsError("stale", "The project root changed since these changes were prepared.");
  for (const c of set.changes) d.perms.require(CATEGORY[c.kind]);
  const max = d.settings().maxFileBytes;

  // ---- preflight: revalidate everything, change nothing ----
  const prepared: Prepared[] = [];
  for (const c of set.changes) {
    if (c.kind === "create") {
      const r = await d.v.resolveForWrite(c.path, { mustExist: false });
      if (r.exists) throw new FsError("stale", `${c.path} was created by something else since you reviewed the changes. Nothing was changed.`);
      prepared.push({ change: c, abs: r.abs });
    } else if (c.kind === "edit" || c.kind === "delete") {
      const r = await d.v.resolveForWrite(c.path, { mustExist: true });
      const buf = await fsp.readFile(r.abs).catch((e) => Promise.reject(fromNodeError(e, c.path)));
      if (buf.length > max) throw new FsError("too-large", `${c.path} grew beyond the size limit since the preview.`);
      if (sha256(buf) !== c.baseHash) throw new FsError("stale", `${c.path} changed since you reviewed it (by you or another program). Nothing was changed.`, "Ask for the change again so it is based on the current file.");
      prepared.push({ change: c, abs: r.abs, original: buf });
    } else {
      const from = await d.v.resolveForWrite(c.from, { mustExist: true });
      const to = await d.v.resolveForWrite(c.path, { mustExist: false });
      if (to.exists) throw new FsError("stale", `${c.path} now exists. Nothing was moved onto it.`);
      const h = await hashOf(from.abs);
      if (h !== c.baseHash) throw new FsError("stale", `${c.from} changed since you reviewed it. Nothing was changed.`);
      prepared.push({ change: c, abs: to.abs, fromAbs: from.abs });
    }
  }

  // ---- backup first ----
  const id = d.backups.newId(d.now());
  let backup: ApplyResult["backup"] = null;
  const manifest: BackupManifest = { version: 1, id, createdAt: d.now().toISOString(), root: d.v.root, status: "pending", entries: [] };
  const useBackups = d.settings().backups;
  if (useBackups) {
    await d.backups.begin(id);
    let n = 0;
    for (const p of prepared) {
      const c = p.change;
      const entry: BackupEntry = { kind: c.kind, path: c.path };
      if (c.kind === "edit" || c.kind === "delete") {
        const name = `${String(++n).padStart(4, "0")}.bak`;
        await d.backups.saveContent(id, name, p.original as Buffer);
        entry.file = name;
        entry.beforeHash = c.baseHash;
        entry.mode = c.mode;
        if (c.kind === "edit") entry.afterHash = c.hash;
      } else if (c.kind === "create") {
        entry.afterHash = c.hash;
        if (c.parentsToCreate.length > 0) entry.createdDirs = c.parentsToCreate;
      } else {
        entry.from = c.from;
        entry.beforeHash = c.baseHash;
        entry.afterHash = c.baseHash;
        if (c.parentsToCreate.length > 0) entry.createdDirs = c.parentsToCreate;
      }
      manifest.entries.push(entry);
    }
    await d.backups.writeManifest(manifest);
    backup = { id, location: d.backups.dirFor(id) };
  }

  // ---- apply, remembering how to undo each step ----
  const undo: (() => Promise<void>)[] = [];
  const applied: AppliedChange[] = [];
  try {
    for (const p of prepared) {
      const c = p.change;
      // Revalidate immediately before this operation (symlinks may have been swapped in the meantime).
      if (c.kind === "move" || c.kind === "rename") {
        await d.v.resolveForWrite(c.from, { mustExist: true });
        await d.v.resolveForWrite(c.path, { mustExist: false });
      } else await d.v.resolveForWrite(c.path, { mustExist: c.kind !== "create" });

      if (c.kind === "create") {
        const created: string[] = [];
        for (const dir of c.parentsToCreate) {
          await fsp.mkdir(path.join(d.v.root, ...dir.split("/")), { mode: 0o755 });
          created.push(dir);
        }
        undo.push(async () => removeEmptyDirs(d.v.root, created));
        try {
          await fsp.writeFile(p.abs, c.content, { flag: "wx", mode: 0o644 });
        } catch (err) {
          throw fromNodeError(err, c.path);
        }
        undo.push(async () => {
          if ((await hashOf(p.abs)) === c.hash) await fsp.unlink(p.abs);
        });
        if ((await hashOf(p.abs)) !== c.hash) throw new FsError("verify-failed", `${c.path} did not contain the expected content after writing.`);
        applied.push({ kind: "create", path: c.path, added: c.added, removed: 0, bytes: c.bytes });
      } else if (c.kind === "edit") {
        const original = p.original as Buffer;
        if ((await hashOf(p.abs)) !== c.baseHash) throw new FsError("stale", `${c.path} changed while the edit was being applied.`);
        await atomicWrite(p.abs, Buffer.concat([c.bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(c.content, "utf8")]), c.mode);
        undo.push(async () => atomicWrite(p.abs, original, c.mode));
        if ((await hashOf(p.abs)) !== c.hash) throw new FsError("verify-failed", `${c.path} did not contain the expected content after writing.`);
        applied.push({ kind: "edit", path: c.path, added: c.added, removed: c.removed, bytes: c.bytes });
      } else if (c.kind === "delete") {
        const original = p.original as Buffer;
        if ((await hashOf(p.abs)) !== c.baseHash) throw new FsError("stale", `${c.path} changed before it could be deleted.`);
        await fsp.unlink(p.abs);
        undo.push(async () => {
          await fsp.writeFile(p.abs, original, { flag: "wx", mode: c.mode });
        });
        applied.push({ kind: "delete", path: c.path, added: 0, removed: c.removed });
      } else {
        const created: string[] = [];
        for (const dir of c.parentsToCreate) {
          await fsp.mkdir(path.join(d.v.root, ...dir.split("/")), { mode: 0o755 });
          created.push(dir);
        }
        undo.push(async () => removeEmptyDirs(d.v.root, created));
        try {
          await fsp.rename(p.fromAbs as string, p.abs);
        } catch (err) {
          throw fromNodeError(err, c.path);
        }
        undo.push(async () => {
          await fsp.rename(p.abs, p.fromAbs as string);
        });
        if ((await hashOf(p.abs)) !== c.baseHash) throw new FsError("verify-failed", `${c.path} did not contain the expected content after the move.`);
        applied.push({ kind: c.kind, path: c.path, from: c.from, added: 0, removed: 0 });
      }
    }
  } catch (err) {
    const failures: string[] = [];
    for (const u of undo.reverse()) {
      try {
        await u();
      } catch (e) {
        failures.push(e instanceof Error ? e.message : "restore step failed");
      }
    }
    if (useBackups) {
      manifest.status = "rolled-back";
      await d.backups.writeManifest(manifest).catch(() => undefined);
    }
    const base = err instanceof FsError ? err : fromNodeError(err, "the project");
    const tail = failures.length === 0 ? " Everything that had been changed was put back." : ` Some changes could not be undone automatically${backup ? ` (originals are in backup ${backup.id}; /restore ${backup.id})` : ""}.`;
    throw new FsError(base.code, `${base.message}${tail}`, base.hint);
  }
  if (useBackups) {
    manifest.status = "applied";
    await d.backups.writeManifest(manifest).catch(() => undefined);
  }
  return { operationId: id, applied, backup };
}
