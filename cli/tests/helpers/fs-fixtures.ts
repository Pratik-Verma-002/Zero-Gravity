import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultConfig, type Config, type FilesystemSettings } from "../../src/config/schema";
import { FilesystemManager } from "../../src/filesystem/filesystem-manager";

export interface Tmp {
  root: string;
  data: string;
  outside: string;
  cleanup(): void;
}

const made: string[] = [];

/** A throwaway workspace under the OS temp dir (never a real project), plus sibling "outside" and data folders. */
export function tmpWorkspace(files: Record<string, string | Buffer> = {}): Tmp {
  const base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "zg-fs-test-")));
  made.push(base);
  const root = path.join(base, "project");
  const data = path.join(base, "data");
  const outside = path.join(base, "outside");
  for (const d of [root, data, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(outside, "outside.txt"), "TOP SECRET OUTSIDE");
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return { root, data, outside, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

export function cleanupAll(): void {
  for (const b of made.splice(0)) rmSync(b, { recursive: true, force: true });
}

export interface OpenOptions {
  fs?: Partial<FilesystemSettings>;
  mode?: Config["approvalMode"];
}

export async function openFs(t: Tmp, o: OpenOptions = {}): Promise<FilesystemManager> {
  // A full settings object is used as is (so tests can change it live); a partial one is merged over the defaults.
  const settings = (o.fs && "permissions" in o.fs && "maxFileBytes" in o.fs ? o.fs : { ...defaultConfig().filesystem, ...o.fs }) as FilesystemSettings;
  let n = 0;
  return FilesystemManager.open({ root: t.root, settings: () => settings, approvalMode: () => o.mode ?? "ask", dataDir: t.data, now: () => new Date(Date.UTC(2026, 10, 22, 12, 0, n++)) });
}
