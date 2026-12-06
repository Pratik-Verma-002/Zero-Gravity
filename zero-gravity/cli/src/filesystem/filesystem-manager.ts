import { promises as fsp } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { ApprovalMode, FilesystemSettings } from "../config/schema";
import { BackupManager } from "./backup-manager";
import { applyChangeSet, atomicWrite, hashOf, removeEmptyDirs, type ApplyResult } from "./change-applier";
import { planChangeSet } from "./change-planner";
import { renderTree } from "./directory-tree";
import { FsError, fromNodeError } from "./filesystem-errors";
import { readTextFile, type ReadResult } from "./file-reader";
import { searchFiles, type SearchMode, type SearchResult } from "./file-search";
import { FsPermissions, type UserApproval } from "./fs-permissions";
import type { ChangeSet } from "./operations";
import { fileRequest } from "../security/guards";
import type { SecurityGuard } from "../security/types";
import { PathValidator } from "./path-validator";
import { detectProject, loadIgnoreRules, walk, type ProjectInfo } from "./project-scanner";

export interface FsManagerOptions {
  root: string;
  settings: () => FilesystemSettings;
  approvalMode: () => ApprovalMode;
  /** The zg data folder; backups live below it. */
  dataDir: string;
  now?: () => Date;
}

export interface TreeResult {
  lines: string[];
  entries: number;
  truncated: boolean;
}

export interface RestoreAction {
  path: string;
  action: "restore" | "remove" | "recreate" | "move-back";
  conflict?: string;
}

export interface RestoreResult {
  id: string;
  actions: RestoreAction[];
  /** True once the files were actually restored. False for a preview or a refused restore. */
  restored: boolean;
  conflicts: number;
}

/** The single entry point to everything zg does with the project's files. */
export class FilesystemManager {
  readonly root: string;
  readonly validator: PathValidator;
  readonly permissions: FsPermissions;
  readonly backups: BackupManager;
  readonly #settings: () => FilesystemSettings;
  readonly #now: () => Date;
  #security: SecurityGuard | null = null;
  #hooks: { before?: (paths: string[]) => Promise<void>; after?: (paths: string[]) => void } | null = null;

  private constructor(v: PathValidator, opts: FsManagerOptions) {
    this.root = v.root;
    this.validator = v;
    this.#settings = opts.settings;
    this.#now = opts.now ?? (() => new Date());
    this.permissions = new FsPermissions(opts.settings, opts.approvalMode);
    this.backups = new BackupManager(opts.dataDir, v.root);
  }

  static async open(opts: FsManagerOptions): Promise<FilesystemManager> {
    return new FilesystemManager(await PathValidator.create(opts.root), opts);
  }

  get settings(): FilesystemSettings {
    return this.#settings();
  }

  async #rules() {
    const s = this.#settings();
    return loadIgnoreRules(this.root, { dirs: s.ignoredDirs, patterns: s.ignoredPatterns });
  }

  project(): Promise<ProjectInfo> {
    return detectProject(this.root);
  }

  async tree(opts: { under?: string; maxDepth?: number; maxEntries?: number; unicode: boolean }): Promise<TreeResult> {
    this.permissions.require("read_file");
    const rules = await this.#rules();
    const w = await walk(this.validator, rules, { ...(opts.under ? { startRel: this.validator.lexical(opts.under, { allowRoot: true }) } : {}), maxDepth: opts.maxDepth ?? 4, maxEntries: opts.maxEntries ?? 400 });
    const rootName = opts.under ? this.validator.lexical(opts.under, { allowRoot: true }) || path.basename(this.root) : path.basename(this.root);
    const entries = opts.under ? w.entries.map((e) => ({ ...e, rel: e.rel.slice(this.validator.lexical(opts.under as string, { allowRoot: true }).length + 1) })).filter((e) => e.rel !== "") : w.entries;
    return { lines: renderTree(entries, rootName, { unicode: opts.unicode }), entries: w.entries.length, truncated: w.truncated };
  }

  async read(input: string, opts: { range?: { start: number; end: number }; allowSensitive?: boolean } = {}): Promise<ReadResult> {
    this.permissions.require("read_file");
    return readTextFile(this.validator, input, { maxBytes: this.#settings().maxFileBytes, numbered: true, ...(opts.range ? { range: opts.range } : {}), ...(opts.allowSensitive ? { allowSensitive: true } : {}) });
  }

  /** Plain (unnumbered) read used to give file text to the model. Never allows protected files. */
  async readForModel(input: string): Promise<ReadResult> {
    this.permissions.require("read_file");
    if (this.#security) {
      const rel = this.validator.lexical(input);
      await this.#security.authorize(fileRequest(rel, "read"));
    }
    return readTextFile(this.validator, input, { maxBytes: this.#settings().maxFileBytes, numbered: false });
  }

  async search(query: string, opts: { mode: SearchMode; caseSensitive?: boolean; under?: string; maxResults?: number; exclude?: readonly string[] }): Promise<SearchResult> {
    this.permissions.require("search_files");
    const s = this.#settings();
    const rules = await this.#rules();
    return searchFiles(this.validator, rules, {
      mode: opts.mode,
      query,
      caseSensitive: opts.caseSensitive === true,
      maxResults: Math.min(opts.maxResults ?? s.search.maxResults, s.search.maxResults),
      maxFilesScanned: s.search.maxFilesScanned,
      maxFileBytes: s.maxFileBytes,
      ...(opts.under ? { under: this.validator.lexical(opts.under, { allowRoot: true }) } : {}),
      ...(opts.exclude ? { exclude: opts.exclude } : {}),
    });
  }

  plan(rawOperations: unknown): Promise<ChangeSet> {
    return planChangeSet({ v: this.validator, perms: this.permissions, settings: this.#settings, now: this.#now, newId: () => `cs-${randomBytes(4).toString("hex")}` }, rawOperations);
  }

  /** Lets another module (Git review) learn which files an approved edit touched. Failures in hooks never block an edit. */
  setApplyHooks(hooks: { before?: (paths: string[]) => Promise<void>; after?: (paths: string[]) => void } | null): void {
    this.#hooks = hooks;
  }

  /** Attach the central security engine. Every apply and restore is then checked (and audited) before anything is written. */
  setSecurity(guard: SecurityGuard | null): void {
    this.#security = guard;
  }

  async apply(set: ChangeSet, approval: UserApproval): Promise<ApplyResult> {
    const decisions = [];
    if (this.#security) {
      // Check every change first: one refusal means nothing at all is written.
      try {
        for (const c of set.changes) {
          const targets = c.kind === "rename" || c.kind === "move" ? [c.from, c.path] : [c.path];
          for (const t of targets) decisions.push(await this.#security.authorize(fileRequest(t, c.kind), { approved: true }));
        }
      } catch (err) {
        for (const d of decisions) await this.#security.complete(d, "failed", "not applied: another file in the same change was refused");
        throw err;
      }
    }
    try {
      const result = await this.#applyChecked(set, approval);
      for (const d of decisions) await this.#security?.complete(d, "completed");
      return result;
    } catch (err) {
      for (const d of decisions) await this.#security?.complete(d, "failed", err instanceof Error ? err.message.slice(0, 120) : "failed");
      throw err;
    }
  }

  async #applyChecked(set: ChangeSet, approval: UserApproval): Promise<ApplyResult> {
    const touched = set.changes.flatMap((c) => (c.kind === "rename" || c.kind === "move" ? [c.path, c.from] : [c.path]));
    try {
      await this.#hooks?.before?.(touched);
    } catch {
      /* labelling only */
    }
    const result = await applyChangeSet({ v: this.validator, perms: this.permissions, settings: this.#settings, backups: this.backups, now: this.#now }, set, approval);
    try {
      this.#hooks?.after?.(result.applied.flatMap((a) => (a.from ? [a.path, a.from] : [a.path])));
    } catch {
      /* labelling only */
    }
    return result;
  }

  /**
   * Put back what an earlier operation changed. Without `confirmed` it only reports what would happen.
   * A file that has changed since the operation is a conflict, and then NOTHING is restored.
   */
  async restore(id: string, confirmed: boolean): Promise<RestoreResult> {
    this.permissions.require("edit_file");
    const m = await this.backups.readManifest(id);
    if (m.root !== this.root) throw new FsError("denied", "That backup belongs to a different project.");
    if (m.status !== "applied") throw new FsError("invalid-operation", m.status === "restored" ? `Backup ${id} was already restored.` : `Backup ${id} has nothing to restore (its status is ${m.status}).`);
    if (confirmed && this.#security) for (const e of m.entries) await this.#security.authorize(fileRequest(e.path, "edit"), { approved: true });
    const actions: RestoreAction[] = [];
    const todo: (() => Promise<void>)[] = [];
    for (const e of [...m.entries].reverse()) {
      const rel = e.path;
      const w = await this.validator.resolveForWrite(rel, { mustExist: false }).catch((err: unknown) => {
        throw err instanceof FsError ? err : fromNodeError(err, rel);
      });
      const cur = w.exists ? await hashOf(w.abs) : null;
      if (e.kind === "edit") {
        const a: RestoreAction = { path: rel, action: "restore" };
        if (cur !== e.afterHash) a.conflict = w.exists ? "the file was changed after the operation" : "the file no longer exists";
        actions.push(a);
        todo.push(async () => atomicWrite(w.abs, await this.backups.readContent(id, e.file as string), e.mode));
      } else if (e.kind === "create") {
        const a: RestoreAction = { path: rel, action: "remove" };
        if (cur !== e.afterHash) a.conflict = w.exists ? "the file was changed after it was created" : "the file no longer exists";
        actions.push(a);
        todo.push(async () => {
          await fsp.unlink(w.abs);
          await removeEmptyDirs(this.root, e.createdDirs ?? []);
        });
      } else if (e.kind === "delete") {
        const a: RestoreAction = { path: rel, action: "recreate" };
        if (w.exists) a.conflict = "a file exists at this path now";
        actions.push(a);
        todo.push(async () => {
          await fsp.writeFile(w.abs, await this.backups.readContent(id, e.file as string), { flag: "wx", mode: e.mode ?? 0o644 });
        });
      } else {
        const from = await this.validator.resolveForWrite(e.from as string, { mustExist: false });
        const a: RestoreAction = { path: rel, action: "move-back" };
        if (from.exists) a.conflict = `a file exists at ${e.from}`;
        else if (cur !== e.beforeHash) a.conflict = "the moved file was changed or removed";
        actions.push(a);
        todo.push(async () => {
          await fsp.rename(w.abs, from.abs);
          await removeEmptyDirs(this.root, e.createdDirs ?? []);
        });
      }
    }
    const conflicts = actions.filter((a) => a.conflict).length;
    if (!confirmed || conflicts > 0) return { id, actions, restored: false, conflicts };
    for (const t of todo) await t();
    m.status = "restored";
    await this.backups.writeManifest(m);
    return { id, actions, restored: true, conflicts: 0 };
  }
}
