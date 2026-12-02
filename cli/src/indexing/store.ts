import { promises as fsp } from "node:fs";
import path from "node:path";
import { atomicWriteFile } from "../utils/fs";
import { INDEX_VERSION, type IndexData } from "./types";

/** Persists one project's index as a single JSON file under the zg data folder. No database is needed at this scale. */
export class IndexStore {
  readonly file: string;
  constructor(dataDir: string, projectId: string) {
    this.file = path.join(dataDir, "index", projectId, "index.json");
  }

  async load(): Promise<IndexData | null> {
    let raw: string;
    try {
      raw = await fsp.readFile(this.file, "utf8");
    } catch {
      return null;
    }
    try {
      const d = JSON.parse(raw) as IndexData;
      if (d.version !== INDEX_VERSION || typeof d.files !== "object" || d.files === null) return null;
      return d;
    } catch {
      // A damaged index is only a cache: set it aside so it is rebuilt, and say nothing is lost.
      await fsp.rename(this.file, `${this.file}.damaged`).catch(() => undefined);
      return null;
    }
  }

  async save(d: IndexData): Promise<void> {
    await fsp.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    await atomicWriteFile(this.file, JSON.stringify(d));
  }

  async clear(): Promise<boolean> {
    let had = false;
    for (const f of [this.file, `${this.file}.damaged`]) {
      try {
        await fsp.rm(f);
        had = true;
      } catch {
        /* not there */
      }
    }
    return had;
  }
}
