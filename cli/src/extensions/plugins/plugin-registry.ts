import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { atomicWriteFile } from "../../utils/fs";
import type { ExtLayout } from "../layout";
import { hashTree, readTree } from "../safe-fs";
import { describeExtensionError } from "../errors";
import { validatePluginFiles } from "./plugin-validator";
import { PluginRecordSchema, type PluginManifest, type PluginRecord } from "./plugin-types";

export interface PluginEntry {
  id: string;
  record: PluginRecord | null;
  manifest: PluginManifest | null;
  dir: string;
  /** False when the installed files no longer match the fingerprint taken at install time. */
  intact: boolean;
  problems: string[];
  warnings: string[];
}

/** Reads what is installed. A damaged entry is reported, never thrown: one bad plugin cannot break the list. */
export class PluginRegistry {
  readonly #l: ExtLayout;
  constructor(layout: ExtLayout) {
    this.#l = layout;
  }

  async readRecord(id: string): Promise<PluginRecord | null> {
    try {
      const st = await stat(this.#l.pluginMeta(id));
      if (!st.isFile() || st.size > 64 * 1024) return null;
      const res = PluginRecordSchema.safeParse(JSON.parse(await readFile(this.#l.pluginMeta(id), "utf8")));
      return res.success && res.data.id === id ? res.data : null;
    } catch {
      return null;
    }
  }

  async writeRecord(record: PluginRecord): Promise<void> {
    await mkdir(this.#l.pluginMetaDir, { recursive: true, mode: 0o700 });
    await atomicWriteFile(this.#l.pluginMeta(record.id), `${JSON.stringify(PluginRecordSchema.parse(record), null, 2)}\n`);
  }

  async deleteRecord(id: string): Promise<void> {
    await rm(this.#l.pluginMeta(id), { force: true });
  }

  async scan(): Promise<PluginEntry[]> {
    const names = new Set<string>();
    for (const dir of [this.#l.pluginsDir, this.#l.pluginMetaDir]) {
      try {
        for (const n of await readdir(dir)) names.add(n.replace(/\.json$/, ""));
      } catch {
        /* nothing installed */
      }
    }
    const out: PluginEntry[] = [];
    for (const id of [...names].filter((n) => /^[a-z][a-z0-9-]*$/.test(n)).sort()) out.push(await this.entry(id));
    return out;
  }

  async entry(id: string): Promise<PluginEntry> {
    const dir = this.#l.pluginDir(id);
    const record = await this.readRecord(id);
    const e: PluginEntry = { id, record, manifest: null, dir, intact: false, problems: [], warnings: [] };
    if (!record) e.problems.push("its install record is missing or damaged");
    try {
      const files = await readTree(dir);
      const v = validatePluginFiles(files);
      e.manifest = v.manifest;
      e.warnings = v.warnings;
      if (v.manifest.id !== id) e.problems.push(`the manifest id "${v.manifest.id}" does not match its folder`);
      if (record) {
        e.intact = hashTree(files) === record.hash;
        if (!e.intact) e.problems.push("its files changed after installation (the fingerprint does not match); it will not run");
        else if (record.pluginVersion !== v.manifest.version) e.problems.push("its version does not match the install record");
      }
    } catch (err) {
      e.problems.push(`its files could not be used: ${describeExtensionError(err)}`);
    }
    return e;
  }

  dirOf(id: string): string {
    return path.join(this.#l.pluginsDir, id);
  }
}
