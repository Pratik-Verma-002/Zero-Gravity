import { promises as fsp } from "node:fs";
import path from "node:path";
import type { FilesystemSettings } from "../config/schema";
import { applyEdits } from "./code-editor";
import { unifiedDiff } from "./diff-engine";
import { FsError, fromNodeError } from "./filesystem-errors";
import { decodeUtf8, detectLineEnding, encodeUtf8, fromLf, looksBinary, sha256, toLf } from "./file-metadata";
import type { FsPermissions } from "./fs-permissions";
import { FileOperationsSchema, totalsOf, type ChangeSet, type PlannedChange } from "./operations";
import type { PathValidator } from "./path-validator";

export interface PlanDeps {
  v: PathValidator;
  perms: FsPermissions;
  settings: () => FilesystemSettings;
  now: () => Date;
  newId: () => string;
}

const MAX_TOTAL_BYTES = 2_000_000;

async function readForEdit(abs: string, rel: string, max: number): Promise<Buffer> {
  let handle;
  try {
    handle = await fsp.open(abs, "r");
  } catch (err) {
    throw fromNodeError(err, rel);
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new FsError("not-a-file", `${rel} is not a regular file.`);
    if (st.size > max) throw new FsError("too-large", `${rel} is ${st.size.toLocaleString("en-US")} bytes, over the ${max.toLocaleString("en-US")}-byte limit for changes.`);
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const { bytesRead } = await handle.read(buf, off, st.size - off, off);
      if (bytesRead === 0) break;
      off += bytesRead;
    }
    return buf.subarray(0, off);
  } finally {
    await handle.close();
  }
}

function checkContent(rel: string, content: string): void {
  if (content.includes("\u0000")) throw new FsError("binary", `The new content for ${rel} contains NUL characters; only text files can be written.`);
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(content)) throw new FsError("invalid-encoding", `The new content for ${rel} is not valid Unicode text.`);
}

function zodMessage(err: { issues: readonly { path: PropertyKey[]; message: string }[] }): string {
  return err.issues.slice(0, 4).map((i) => `${i.path.join(".") || "operations"}: ${i.message}`).join("; ");
}

/**
 * Turn proposed operations into a ChangeSet WITHOUT touching the disk: every path is validated,
 * current files are read, new content is computed, and a unified diff is calculated from those
 * real bytes. The result is what the user is asked to approve.
 */
export async function planChangeSet(d: PlanDeps, raw: unknown): Promise<ChangeSet> {
  const parsed = FileOperationsSchema.safeParse(raw);
  if (!parsed.success) throw new FsError("invalid-operation", `The proposed file operations are not valid (${zodMessage(parsed.error)}).`);
  const max = d.settings().maxFileBytes;
  const changes: PlannedChange[] = [];
  const touched = new Set<string>();
  const touch = (rel: string): void => {
    const key = rel.toLowerCase();
    if (touched.has(key)) throw new FsError("invalid-operation", `${rel} is touched by more than one operation.`, "Combine the changes to one file into a single edit operation.");
    touched.add(key);
  };
  let totalBytes = 0;

  for (const op of parsed.data) {
    if (op.op === "create") {
      d.perms.require("create_file");
      const r = await d.v.resolveForWrite(op.path, { mustExist: false });
      if (r.exists) throw new FsError("exists", `${r.rel} already exists, so it was not overwritten.`, "Use an edit operation to change an existing file.");
      touch(r.rel);
      checkContent(r.rel, op.content);
      const bytes = Buffer.byteLength(op.content, "utf8");
      if (bytes > max) throw new FsError("too-large", `The new file ${r.rel} would be ${bytes.toLocaleString("en-US")} bytes, over the ${max.toLocaleString("en-US")}-byte limit.`);
      totalBytes += bytes;
      const parents = await d.v.missingParents(r.rel);
      if (parents.length > 0 && !op.createParents) throw new FsError("invalid-operation", `The folder ${parents[0]} does not exist. Creating folders needs createParents: true, which is shown to you before approval.`);
      const dif = unifiedDiff("", toLf(op.content), { oldLabel: "/dev/null", newLabel: `b/${r.rel}` });
      changes.push({ kind: "create", path: r.rel, content: op.content, hash: sha256(Buffer.from(op.content, "utf8")), bytes, parentsToCreate: parents, diff: dif.text || `(empty file)`, added: dif.added, removed: 0 });
    } else if (op.op === "edit") {
      d.perms.require("edit_file");
      const r = await d.v.resolveForWrite(op.path, { mustExist: true });
      touch(r.rel);
      const buf = await readForEdit(r.abs, r.rel, max);
      if (looksBinary(buf)) throw new FsError("binary", `${r.rel} looks like a binary file; it was not edited.`);
      const dec = decodeUtf8(buf);
      if (!dec) throw new FsError("invalid-encoding", `${r.rel} is not valid UTF-8, so it was not edited.`);
      const eol = detectLineEnding(dec.text);
      const oldLf = toLf(dec.text);
      const newLf = applyEdits(oldLf, op.edits);
      checkContent(r.rel, newLf);
      const newText = fromLf(newLf, eol);
      const outBytes = encodeUtf8(newText, dec.bom);
      if (outBytes.length > max) throw new FsError("too-large", `The edited ${r.rel} would exceed the ${max.toLocaleString("en-US")}-byte limit.`);
      totalBytes += outBytes.length;
      const dif = unifiedDiff(oldLf, newLf, { oldLabel: `a/${r.rel}`, newLabel: `b/${r.rel}` });
      const st = await fsp.stat(r.abs);
      changes.push({ kind: "edit", path: r.rel, baseHash: sha256(buf), content: newText, hash: sha256(outBytes), mode: st.mode & 0o777, bom: dec.bom, bytes: outBytes.length, diff: dif.text, added: dif.added, removed: dif.removed });
    } else if (op.op === "delete") {
      d.perms.require("delete_file");
      const r = await d.v.resolveForWrite(op.path, { mustExist: true });
      touch(r.rel);
      const st = await fsp.lstat(r.abs);
      if (!st.isFile()) throw new FsError("not-a-file", `${r.rel} is not a regular file. zg deletes single files only, never folders.`);
      if (st.size > max) throw new FsError("too-large", `${r.rel} is too large to delete safely (it could not be backed up within the ${max.toLocaleString("en-US")}-byte limit). Delete it yourself.`);
      const buf = await readForEdit(r.abs, r.rel, max);
      const dec = looksBinary(buf) ? null : decodeUtf8(buf);
      const dif = dec ? unifiedDiff(toLf(dec.text), "", { oldLabel: `a/${r.rel}`, newLabel: "/dev/null" }) : null;
      changes.push({ kind: "delete", path: r.rel, baseHash: sha256(buf), size: buf.length, mode: st.mode & 0o777, diff: dif?.text || `(${dec ? "empty" : "binary"} file, ${buf.length} bytes)`, added: 0, removed: dif?.removed ?? 0 });
    } else {
      const kind = op.op;
      d.perms.require(kind === "rename" ? "rename_file" : "move_file");
      const from = await d.v.resolveForWrite(op.from, { mustExist: true });
      const to = await d.v.resolveForWrite(op.to, { mustExist: false });
      if (from.rel.toLowerCase() === to.rel.toLowerCase()) throw new FsError("invalid-operation", "The source and destination are the same.");
      const sameDir = path.posix.dirname(from.rel) === path.posix.dirname(to.rel);
      if (kind === "rename" && !sameDir) throw new FsError("invalid-operation", "A rename keeps the file in its folder. Use a move to change folders.");
      if (kind === "move" && sameDir) throw new FsError("invalid-operation", "The destination is in the same folder. Use a rename.");
      if (to.exists) throw new FsError("exists", `${to.rel} already exists, so nothing was moved onto it.`);
      touch(from.rel);
      touch(to.rel);
      const st = await fsp.lstat(from.abs);
      if (!st.isFile()) throw new FsError("not-a-file", `${from.rel} is not a regular file. zg moves single files only.`);
      const parents = await d.v.missingParents(to.rel);
      const wantsParents = op.op === "move" && op.createParents === true;
      if (parents.length > 0 && !wantsParents) throw new FsError("invalid-operation", `The folder ${parents[0]} does not exist. Creating folders needs createParents: true on a move.`);
      const buf = await readForEdit(from.abs, from.rel, Math.max(max, st.size));
      changes.push({ kind, path: to.rel, from: from.rel, baseHash: sha256(buf), parentsToCreate: parents, diff: `${kind} ${from.rel} -> ${to.rel}`, added: 0, removed: 0 });
    }
    if (totalBytes > MAX_TOTAL_BYTES) throw new FsError("too-large", "The proposed changes are too large to review in one go (over 2 MB in total).");
  }
  return { id: d.newId(), createdAt: d.now(), root: d.v.root, changes, totals: totalsOf(changes), needsDeleteConfirmation: changes.some((c) => c.kind === "delete") };
}
