import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { atomicWriteFile, ensureDir } from "../utils/fs";
import { redactSecrets } from "../utils/redact";
import { ExtensionError } from "./errors";
import type { ExtLayout } from "./layout";

const NameList = z.array(z.string().max(64)).max(1000);
const PerProject = z.object({ skills: NameList.default([]), agents: NameList.default([]) });

/** Small, versioned, non-secret state: which extensions the user switched off, and which repository ones they allowed. */
export const StateSchema = z.object({
  version: z.literal(1),
  disabled: z.object({ skills: NameList.default([]), agents: NameList.default([]) }).prefault({}),
  /** Skills and agents that live inside a repository are off until the user enables them, per project. */
  workspaceEnabled: z.record(z.string().max(64), PerProject).prefault({}),
});
export type ExtState = z.infer<typeof StateSchema>;

export const emptyState = (): ExtState => ({ version: 1, disabled: { skills: [], agents: [] }, workspaceEnabled: {} });
const BACKUPS_KEPT = 3;

export class StateStore {
  readonly #l: ExtLayout;
  #notice: string | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  constructor(layout: ExtLayout) {
    this.#l = layout;
  }

  /** A one-time note when damaged state was set aside (shown by doctor). */
  takeNotice(): string | null {
    const n = this.#notice;
    this.#notice = null;
    return n;
  }

  async load(): Promise<ExtState> {
    const file = this.#l.stateFile;
    let text: string;
    try {
      const st = await stat(file);
      if (!st.isFile() || st.size > 1024 * 1024) throw new Error("bad");
      text = await readFile(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      return this.#recover(file, "the file could not be read");
    }
    try {
      const parsed = StateSchema.safeParse(JSON.parse(text));
      if (parsed.success) return parsed.data;
      return this.#recover(file, "the file did not match the expected format");
    } catch {
      return this.#recover(file, "the file is not valid JSON");
    }
  }

  async #recover(file: string, why: string): Promise<ExtState> {
    const aside = `${file}.damaged-${Date.now()}`;
    await rename(file, aside).catch(() => undefined);
    for (const b of await this.#backups()) {
      try {
        const parsed = StateSchema.safeParse(JSON.parse(await readFile(b, "utf8")));
        if (parsed.success) {
          this.#notice = `Extension settings were damaged (${why}); they were set aside as ${path.basename(aside)} and the latest backup was restored.`;
          await atomicWriteFile(file, `${JSON.stringify(parsed.data, null, 2)}\n`);
          return parsed.data;
        }
      } catch {
        /* try the next backup */
      }
    }
    this.#notice = `Extension settings were damaged (${why}); they were set aside as ${path.basename(aside)} and reset to defaults.`;
    return emptyState();
  }

  async #backups(): Promise<string[]> {
    try {
      return (await readdir(this.#l.stateBackups)).filter((n) => n.endsWith(".json")).sort().reverse().map((n) => path.join(this.#l.stateBackups, n));
    } catch {
      return [];
    }
  }

  /** Change the state atomically, keeping the previous version as a backup. Calls are serialised. */
  update(fn: (s: ExtState) => void): Promise<ExtState> {
    const run = this.#queue.then(async () => {
      const s = await this.load();
      fn(s);
      const checked = StateSchema.parse(s);
      await ensureDir(path.dirname(this.#l.stateFile));
      try {
        await stat(this.#l.stateFile);
        await mkdir(this.#l.stateBackups, { recursive: true, mode: 0o700 });
        await copyFile(this.#l.stateFile, path.join(this.#l.stateBackups, `state-${Date.now()}.json`));
        for (const old of (await this.#backups()).slice(BACKUPS_KEPT)) await rm(old, { force: true });
      } catch {
        /* no previous file */
      }
      await atomicWriteFile(this.#l.stateFile, `${JSON.stringify(checked, null, 2)}\n`);
      return checked;
    });
    this.#queue = run.catch(() => undefined);
    return run.catch((err) => {
      if (err instanceof ExtensionError) throw err;
      throw new ExtensionError("storage", "Extension settings could not be saved.", "Check that the zg data folder is writable.");
    });
  }
}

/** Append-only record of what extensions did. Values are redacted and bounded; it never holds credentials. */
export class AuditLog {
  readonly #file: string;
  constructor(layout: ExtLayout) {
    this.#file = layout.auditLog;
  }
  async record(actor: string, action: string, detail = ""): Promise<void> {
    const line = JSON.stringify({ at: new Date().toISOString(), actor: actor.slice(0, 80), action: action.slice(0, 60), detail: redactSecrets(detail).replace(/\s+/g, " ").slice(0, 300) });
    try {
      await ensureDir(path.dirname(this.#file));
      const st = await stat(this.#file).catch(() => null);
      if (st && st.size > 1_000_000) await rename(this.#file, `${this.#file}.1`).catch(() => undefined);
      await appendFile(this.#file, `${line}\n`, { mode: 0o600 });
    } catch {
      /* the log is best effort; failing to write it must not break the action */
    }
  }
  async tail(n = 20): Promise<{ at: string; actor: string; action: string; detail: string }[]> {
    try {
      const text = await readFile(this.#file, "utf8");
      return text.trim().split("\n").slice(-n).flatMap((l) => {
        try {
          return [JSON.parse(l) as { at: string; actor: string; action: string; detail: string }];
        } catch {
          return [];
        }
      });
    } catch {
      return [];
    }
  }
}
