import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { ZgError } from "./errors";

const MAX_READ_BYTES = 1024 * 1024; // config files are tiny; refuse anything large

/** Create a directory (and parents). Mode is best-effort and ignored on Windows. */
export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

/** Read a small regular file. Returns null if it does not exist. */
export async function readTextFileIfExists(file: string): Promise<string | null> {
  let info;
  try {
    info = await stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  if (!info.isFile()) throw new ZgError(`${file} exists but is not a regular file`);
  if (info.size > MAX_READ_BYTES) {
    throw new ZgError(`${file} is unexpectedly large (${info.size} bytes); refusing to read it`);
  }
  return readFile(file, "utf8");
}

/**
 * Write a file atomically (temp file + rename) with owner-only permissions.
 * Refuses to write through a symbolic link.
 */
export async function atomicWriteFile(file: string, data: string): Promise<void> {
  try {
    const existing = await lstat(file);
    if (existing.isSymbolicLink()) {
      throw new ZgError(`${file} is a symbolic link; refusing to overwrite it`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, data, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
