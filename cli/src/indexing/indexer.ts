import { promises as fsp } from "node:fs";
import path from "node:path";
import { readTextFile } from "../filesystem/file-reader";
import type { PathValidator } from "../filesystem/path-validator";
import { defaultLanguages, type LanguageRegistry } from "../intelligence/languages";
import { redactSecrets } from "../utils/redact";
import { contentSkipReason, scanProject } from "./scanner";
import { IndexStore } from "./store";
import { termCounts } from "./tokens";
import { INDEX_VERSION, type IndexData, type IndexedFile, type IndexStatus, type IndexUpdate } from "./types";

export interface IndexerOptions {
  validator: PathValidator;
  store: IndexStore | null;
  languages?: LanguageRegistry;
  maxFiles: number;
  maxFileBytes: number;
  ignoredDirs: readonly string[];
  ignoredPatterns: readonly string[];
  now?: () => Date;
}

const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs|e2e)\/|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py)$|Tests?\.(java|kt)$/i;
export const isTestPath = (rel: string): boolean => TEST_PATH.test(rel);

/** Builds and updates the project index. Nothing happens unless a caller asks: there is no background indexing. */
export class Indexer {
  readonly #o: IndexerOptions;
  readonly #langs: LanguageRegistry;
  #data: IndexData | null = null;
  #persisted = false;

  constructor(o: IndexerOptions) {
    this.#o = o;
    this.#langs = o.languages ?? defaultLanguages;
  }

  get root(): string {
    return this.#o.validator.root;
  }

  get languages(): LanguageRegistry {
    return this.#langs;
  }

  /** The loaded index, loading it from disk on first use. Null when there is none. */
  async data(): Promise<IndexData | null> {
    if (!this.#data && this.#o.store) {
      const d = await this.#o.store.load();
      if (d && d.root === this.root) {
        this.#data = d;
        this.#persisted = true;
      }
    }
    return this.#data;
  }

  /** Index (or refresh) the project. Only changed files are read again. `persist` false keeps the index in memory only. */
  async update(o: { persist?: boolean; rebuild?: boolean; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<IndexUpdate> {
    const t0 = Date.now();
    const prev = o.rebuild ? null : await this.data();
    const scan = await scanProject({ validator: this.#o.validator, languages: this.#langs, maxFiles: this.#o.maxFiles, maxFileBytes: this.#o.maxFileBytes, ignoredDirs: this.#o.ignoredDirs, ignoredPatterns: this.#o.ignoredPatterns, ...(o.signal ? { signal: o.signal } : {}) });
    const files: Record<string, IndexedFile> = {};
    const skipped = { ...scan.skipped };
    const stat = { added: 0, changed: 0, unchanged: 0 };
    // a scan that was cut short by cancellation returns a partial list: it must never replace a good index
    let cancelled = o.signal?.aborted === true;
    let done = 0;
    for (const c of scan.files) {
      if (o.signal?.aborted) {
        cancelled = true;
        break;
      }
      const old = prev?.files[c.rel];
      if (old && old.size === c.size && old.mtimeMs === c.mtimeMs) {
        files[c.rel] = old;
        stat.unchanged++;
      } else {
        try {
          const r = await readTextFile(this.#o.validator, c.rel, { maxBytes: this.#o.maxFileBytes });
          const text = r.content;
          const why = contentSkipReason(text);
          if (why) {
            skipped[why] = (skipped[why] ?? 0) + 1;
          } else if (old && old.hash === r.hash) {
            files[c.rel] = { ...old, mtimeMs: c.mtimeMs };
            stat.unchanged++;
          } else {
            const facts = this.#langs.extract(c.rel, text);
            if (facts) {
              files[c.rel] = {
                path: c.rel,
                language: facts.language,
                size: c.size,
                mtimeMs: c.mtimeMs,
                hash: r.hash ?? "",
                lines: facts.lines,
                // a signature or comment can contain a secret literal; it is redacted before it is stored
                symbols: facts.symbols.map((s) => ({ ...s, signature: redactSecrets(s.signature), ...(s.doc ? { doc: redactSecrets(s.doc) } : {}) })),
                imports: facts.imports,
                exports: facts.exports,
                terms: termCounts(text),
                isTest: isTestPath(c.rel),
                notes: facts.notes,
              };
              if (old) stat.changed++;
              else stat.added++;
            }
          }
        } catch {
          skipped["could not be read as text"] = (skipped["could not be read as text"] ?? 0) + 1;
        }
      }
      o.onProgress?.(++done, scan.files.length);
    }
    const removed = prev && !cancelled ? Object.keys(prev.files).filter((p) => !(p in files)).length : 0;
    const nowIso = (this.#o.now?.() ?? new Date()).toISOString();
    if (!cancelled) {
      this.#data = { version: INDEX_VERSION, root: this.root, createdAt: prev?.createdAt ?? nowIso, updatedAt: nowIso, files, skipped, truncated: scan.truncated };
      // Writing the index is the most expensive step for a large project, so it is skipped when nothing changed and a saved copy exists.
      const changedAnything = stat.added + stat.changed + removed > 0;
      if (o.persist && this.#o.store && (changedAnything || !this.#persisted)) {
        await this.#o.store.save(this.#data);
        this.#persisted = true;
      }
    }
    return { ...stat, removed, skipped, total: Object.keys(cancelled ? (prev?.files ?? {}) : files).length, truncated: scan.truncated, cancelled, durationMs: Date.now() - t0 };
  }

  /** Make sure there is an index to search: use the stored one, or build one in memory. Never writes to disk. */
  async ensure(signal?: AbortSignal): Promise<IndexData> {
    const d = await this.data();
    if (d) return d;
    await this.update({ persist: false, ...(signal ? { signal } : {}) });
    return this.#data as unknown as IndexData;
  }

  async clear(): Promise<{ cleared: boolean }> {
    const had = this.#data !== null || (await (this.#o.store?.clear() ?? Promise.resolve(false)));
    if (this.#o.store) await this.#o.store.clear();
    this.#data = null;
    this.#persisted = false;
    return { cleared: had };
  }

  /** How many indexed files changed on disk since they were indexed (by size and modification time). */
  async staleCount(): Promise<number | null> {
    const d = await this.data();
    if (!d) return null;
    let n = 0;
    for (const f of Object.values(d.files)) {
      try {
        const st = await fsp.lstat(path.join(this.root, ...f.path.split("/")));
        if (st.size !== f.size || st.mtimeMs !== f.mtimeMs) n++;
      } catch {
        n++;
      }
    }
    return n;
  }

  async status(): Promise<IndexStatus> {
    const d = await this.data();
    if (!d) return { exists: false, persisted: false, files: 0, symbols: 0, languages: {}, updatedAt: null, skipped: {}, truncated: false, location: this.#o.store?.file ?? null, stale: null };
    const languages: Record<string, number> = {};
    let symbols = 0;
    for (const f of Object.values(d.files)) {
      languages[f.language] = (languages[f.language] ?? 0) + 1;
      symbols += f.symbols.length;
    }
    return { exists: true, persisted: this.#persisted, files: Object.keys(d.files).length, symbols, languages, updatedAt: d.updatedAt, skipped: d.skipped, truncated: d.truncated, location: this.#o.store?.file ?? null, stale: await this.staleCount() };
  }
}
