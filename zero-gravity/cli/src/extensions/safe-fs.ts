import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { ExtensionError } from "./errors";

export interface TreeLimits {
  maxFiles: number;
  maxTotalBytes: number;
  maxFileBytes: number;
  maxDepth: number;
}
export const DEFAULT_LIMITS: TreeLimits = { maxFiles: 400, maxTotalBytes: 16 * 1024 * 1024, maxFileBytes: 4 * 1024 * 1024, maxDepth: 8 };

export interface TreeFile {
  /** Always forward slashes, relative, validated. */
  rel: string;
  data: Buffer;
}

const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A relative path inside an extension: no absolute paths, no `..`, no drive letters, no NUL, no Windows device names. */
export function validateRelPath(rel: string): string {
  const norm = rel.replace(/\\/g, "/");
  if (norm === "" || norm.startsWith("/") || /^[A-Za-z]:/.test(norm) || norm.includes("\0")) throw new ExtensionError("unsafe-path", `"${rel.slice(0, 80)}" is not a safe relative path.`);
  const parts = norm.split("/");
  for (const p of parts) if (p === "" || p === "." || p === ".." || RESERVED_WIN.test(p) || /[<>:"|?*]/.test(p)) throw new ExtensionError("unsafe-path", `"${rel.slice(0, 80)}" is not a safe relative path.`);
  return parts.join("/");
}

/** Read a directory into memory. Symbolic links and special files are refused, never followed. */
export async function readTree(dir: string, limits: TreeLimits = DEFAULT_LIMITS): Promise<TreeFile[]> {
  const out: TreeFile[] = [];
  let total = 0;
  async function walk(abs: string, rel: string, depth: number): Promise<void> {
    if (depth > limits.maxDepth) throw new ExtensionError("too-large", `The folder is nested deeper than ${limits.maxDepth} levels.`);
    for (const name of (await readdir(abs)).sort()) {
      const childAbs = path.join(abs, name);
      const childRel = rel === "" ? name : `${rel}/${name}`;
      const st = await lstat(childAbs);
      if (st.isSymbolicLink()) throw new ExtensionError("unsafe-path", `"${childRel}" is a symbolic link. Extensions may not contain links.`);
      if (st.isDirectory()) {
        if (name === ".git" || name === "node_modules") continue;
        await walk(childAbs, childRel, depth + 1);
      } else if (st.isFile()) {
        validateRelPath(childRel);
        if (st.size > limits.maxFileBytes) throw new ExtensionError("too-large", `"${childRel}" is larger than ${Math.round(limits.maxFileBytes / 1024 / 1024)} MB.`);
        total += st.size;
        if (out.length + 1 > limits.maxFiles) throw new ExtensionError("too-large", `The extension has more than ${limits.maxFiles} files.`);
        if (total > limits.maxTotalBytes) throw new ExtensionError("too-large", `The extension is larger than ${Math.round(limits.maxTotalBytes / 1024 / 1024)} MB.`);
        out.push({ rel: childRel, data: await readFile(childAbs) });
      } else throw new ExtensionError("unsafe-path", `"${childRel}" is not a regular file.`);
    }
  }
  await walk(dir, "", 0);
  return out;
}

/** A fingerprint of the files (names and contents), so a changed extension is noticed. */
export function hashTree(files: readonly TreeFile[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
    h.update(f.rel);
    h.update("\0");
    h.update(createHash("sha256").update(f.data).digest());
  }
  return h.digest("hex");
}

/** Write files into a fresh staging folder, then move it into place in one step. Never merges into an existing folder. */
export async function writeTreeAtomic(files: readonly TreeFile[], dest: string, staging: string): Promise<void> {
  const tmp = path.join(staging, `${path.basename(dest)}-${process.pid}-${Date.now()}`);
  await rm(tmp, { recursive: true, force: true });
  try {
    for (const f of files) {
      const abs = path.join(tmp, ...validateRelPath(f.rel).split("/"));
      await mkdir(path.dirname(abs), { recursive: true, mode: 0o700 });
      await writeFile(abs, f.data, { mode: 0o600, flag: "wx" });
    }
    await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    await rename(tmp, dest);
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  }
}

// ---- archives (read only, in memory, with zip-slip and size-bomb protection) ----------------

function checkEntry(files: TreeFile[], rel: string, data: Buffer, total: { n: number }, limits: TreeLimits): void {
  const clean = validateRelPath(rel);
  if (files.length + 1 > limits.maxFiles) throw new ExtensionError("too-large", `The archive has more than ${limits.maxFiles} files.`);
  if (data.length > limits.maxFileBytes) throw new ExtensionError("too-large", `"${clean}" is too large.`);
  total.n += data.length;
  if (total.n > limits.maxTotalBytes) throw new ExtensionError("too-large", "The archive expands to more than the size limit.");
  if (files.some((f) => f.rel === clean)) throw new ExtensionError("unsafe-path", `The archive contains "${clean}" twice.`);
  files.push({ rel: clean, data });
}

export function readTar(buf: Buffer, limits: TreeLimits = DEFAULT_LIMITS): TreeFile[] {
  const files: TreeFile[] = [];
  const total = { n: 0 };
  let off = 0;
  let longName: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.toString("utf8", 0, 100).replace(/\0.*$/, "");
    const size = parseInt(h.toString("ascii", 124, 136).replace(/\0.*$/, "").trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = h.toString("utf8", 345, 500).replace(/\0.*$/, "");
    if (!Number.isFinite(size) || size < 0 || off + 512 + size > buf.length) throw new ExtensionError("install-failed", "The archive is damaged or truncated.");
    const body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = body.toString("utf8").replace(/\0.*$/, "");
      continue;
    }
    if (type === "x" || type === "g") continue;
    const full = longName ?? (prefix ? `${prefix}/${name}` : name);
    longName = null;
    if (type === "5") continue;
    if (type !== "0" && type !== "\0") throw new ExtensionError("unsafe-path", `The archive contains "${full.slice(0, 60)}", which is a link or special file.`);
    checkEntry(files, full.replace(/^\.\//, ""), Buffer.from(body), total, limits);
  }
  return files;
}

export function readZip(buf: Buffer, limits: TreeLimits = DEFAULT_LIMITS): TreeFile[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) {
    eocd = i;
    break;
  }
  if (eocd < 0) throw new ExtensionError("install-failed", "This is not a valid zip archive.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > limits.maxFiles * 2) throw new ExtensionError("too-large", "The archive has too many entries.");
  const files: TreeFile[] = [];
  const total = { n: 0 };
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ExtensionError("install-failed", "The zip directory is damaged.");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const attrs = buf.readUInt32LE(p + 38);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new ExtensionError("install-failed", "Encrypted zip entries are not supported.");
    if (((attrs >>> 16) & 0o170000) === 0o120000) throw new ExtensionError("unsafe-path", `"${name.slice(0, 60)}" is a symbolic link.`);
    if (usize > limits.maxFileBytes) throw new ExtensionError("too-large", `"${name.slice(0, 60)}" is too large.`);
    if (lho + 30 > buf.length) throw new ExtensionError("install-failed", "The zip is damaged.");
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: limits.maxFileBytes + 1 });
    else throw new ExtensionError("install-failed", `The zip uses an unsupported compression method (${method}).`);
    checkEntry(files, name, data, total, limits);
  }
  return files;
}

/** Read `.zip`, `.tar`, `.tar.gz` or `.tgz` into memory. Nothing is written or run. */
export async function readArchive(file: string, limits: TreeLimits = DEFAULT_LIMITS): Promise<TreeFile[]> {
  const st = await lstat(file);
  if (!st.isFile()) throw new ExtensionError("unsupported-source", "The archive is not a regular file.");
  if (st.size > limits.maxTotalBytes) throw new ExtensionError("too-large", "The archive file is too large.");
  const buf = await readFile(file);
  const lower = file.toLowerCase();
  try {
    if (lower.endsWith(".zip")) return stripCommonRoot(readZip(buf, limits));
    if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return stripCommonRoot(readTar(gunzipSync(buf, { maxOutputLength: limits.maxTotalBytes + 1024 * 1024 }), limits));
    if (lower.endsWith(".tar")) return stripCommonRoot(readTar(buf, limits));
  } catch (err) {
    if (err instanceof ExtensionError) throw err;
    throw new ExtensionError("install-failed", "The archive could not be read (damaged, or larger than the limits).");
  }
  throw new ExtensionError("unsupported-source", "Archives must be .zip, .tar, .tar.gz or .tgz.");
}

/** If every file sits under one top folder (the usual archive layout), drop that folder. */
export function stripCommonRoot(files: TreeFile[]): TreeFile[] {
  if (files.length === 0) return files;
  const firsts = new Set(files.map((f) => f.rel.split("/")[0]));
  if (firsts.size !== 1 || files.some((f) => !f.rel.includes("/"))) return files;
  return files.map((f) => ({ rel: f.rel.slice(f.rel.indexOf("/") + 1), data: f.data }));
}
