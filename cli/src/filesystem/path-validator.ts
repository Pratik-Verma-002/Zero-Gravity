import { promises as fsp } from "node:fs";
import path from "node:path";
import { FsError, fromNodeError } from "./filesystem-errors";
import { protectedDirReason, sensitiveReason } from "./sensitive-files";

export interface Resolved {
  /** Workspace-relative path with "/" separators ("" is the root). */
  rel: string;
  /** Absolute real path (symbolic links resolved) of the target, or of the would-be target for creation. */
  abs: string;
}

export interface ResolveOptions {
  /** Allow reading files that are normally protected (only ever set by an explicit user command). */
  allowSensitive?: boolean;
  /** The root itself is acceptable (listing). */
  allowRoot?: boolean;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** True when `child` is inside (or equal to) `parent`, decided with path.relative, not string prefixes. */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The only place that turns a path from a user or an AI into a path zg may touch.
 * Containment is checked on canonical (symlink-resolved) paths, and callers re-run it immediately
 * before every operation. Nothing outside the approved workspace root can be reached through it.
 */
export class PathValidator {
  readonly root: string;

  private constructor(root: string) {
    this.root = root;
  }

  /** `rootInput` must be an existing directory. Its canonical path becomes the workspace root. */
  static async create(rootInput: string): Promise<PathValidator> {
    let real: string;
    try {
      real = await fsp.realpath(rootInput);
      if (!(await fsp.stat(real)).isDirectory()) throw new FsError("unusable-root", "The project root is not a directory.");
    } catch (err) {
      if (err instanceof FsError) throw err;
      throw new FsError("unusable-root", "The project root does not exist or cannot be read.", "Check filesystem.projectRoot or start zg inside your project folder.");
    }
    if (path.parse(real).root === real) throw new FsError("unusable-root", "The filesystem root cannot be used as a project root.", "Start zg inside your project folder.");
    return new PathValidator(real);
  }

  /** Purely lexical checks and normalisation. Does not touch the disk. */
  lexical(input: string, opts: ResolveOptions = {}): string {
    if (typeof input !== "string" || input.trim() === "") throw new FsError("invalid-path", "The path is empty.");
    if (input.length > 1_000) throw new FsError("invalid-path", "The path is too long.");
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(input)) throw new FsError("invalid-path", "The path contains control characters.");
    if (/^[a-zA-Z]:/.test(input) && !path.isAbsolute(input)) throw new FsError("invalid-path", "Drive-relative paths are not allowed.");
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) throw new FsError("invalid-path", "URLs are not file paths.");
    if (input.startsWith("~")) throw new FsError("outside-workspace", "Paths starting with ~ are outside the project.", "Use a path relative to the project root.");

    let rel: string;
    if (path.isAbsolute(input)) {
      const abs = path.resolve(input);
      if (!isInside(this.root, abs)) throw new FsError("outside-workspace", `${shorten(input)} is outside the project root.`, "Only paths inside the project can be used.");
      rel = path.relative(this.root, abs).split(path.sep).join("/");
    } else {
      rel = input.replace(/\\/g, "/");
    }
    const segments = rel.split("/").filter((s) => s !== "" && s !== ".");
    if (segments.some((s) => s === "..")) throw new FsError("outside-workspace", `${shorten(input)} uses "..", which is not allowed.`, "Use a path relative to the project root, without \"..\".");
    for (const s of segments) {
      if (RESERVED.test(s) || /[. ]$/.test(s) || /[<>"|?*]/.test(s)) throw new FsError("invalid-path", `"${shorten(s)}" is not a valid file name on every supported system.`);
    }
    const clean = segments.join("/");
    if (clean === "" && !opts.allowRoot) throw new FsError("invalid-path", "The path points at the project root itself.");
    return clean;
  }

  /** Canonical, containment-checked path of something that must already exist. */
  async resolveExisting(input: string, opts: ResolveOptions = {}): Promise<Resolved> {
    const rel = this.lexical(input, opts);
    this.#policy(rel, opts, false);
    const lexicalAbs = path.join(this.root, ...rel.split("/").filter(Boolean));
    let real: string;
    try {
      real = await fsp.realpath(lexicalAbs);
    } catch (err) {
      throw fromNodeError(err, rel || ".");
    }
    if (!isInside(this.root, real)) throw new FsError("symlink", `${rel} resolves outside the project root through a symbolic link.`, "Symbolic links that leave the project are never followed.");
    // The resolved location must itself not be a protected place (a link to .env, for example).
    const realRel = path.relative(this.root, real).split(path.sep).join("/");
    if (realRel !== rel) this.#policy(realRel, opts, false);
    return { rel, abs: real };
  }

  /**
   * For a file that will be created or written: the parent must exist and resolve inside the root,
   * and the final component must not be a symbolic link (zg never writes through links).
   */
  async resolveForWrite(input: string, opts: { mustExist: boolean }): Promise<Resolved & { exists: boolean }> {
    const rel = this.lexical(input);
    this.#policy(rel, {}, true);
    const parts = rel.split("/");
    const name = parts[parts.length - 1] as string;
    const parentRel = parts.slice(0, -1).join("/");
    const parentAbs = path.join(this.root, ...parts.slice(0, -1));
    const parentReal = await this.#nearestExistingReal(parentAbs, parentRel);
    const abs = path.join(parentReal.real, ...parentReal.missing, name);
    let exists = false;
    try {
      const st = await fsp.lstat(abs);
      exists = true;
      if (st.isSymbolicLink()) throw new FsError("symlink", `${rel} is a symbolic link. zg does not write through links.`);
      if (st.isDirectory()) throw new FsError("is-directory", `${rel} is a directory.`);
    } catch (err) {
      if (err instanceof FsError) throw err;
      if ((err as { code?: string }).code !== "ENOENT") throw fromNodeError(err, rel);
    }
    if (opts.mustExist && !exists) throw new FsError("not-found", `${rel} does not exist.`);
    return { rel, abs, exists };
  }

  /** Directories that do not exist yet below the nearest existing real directory (all inside the root). */
  async missingParents(rel: string): Promise<string[]> {
    const parts = this.lexical(rel).split("/").slice(0, -1);
    const out: string[] = [];
    for (let i = parts.length; i > 0; i--) {
      const dir = path.join(this.root, ...parts.slice(0, i));
      try {
        await fsp.lstat(dir);
        break;
      } catch (err) {
        if ((err as { code?: string }).code !== "ENOENT") throw fromNodeError(err, parts.slice(0, i).join("/"));
        out.unshift(parts.slice(0, i).join("/"));
      }
    }
    return out;
  }

  async #nearestExistingReal(abs: string, relForErrors: string): Promise<{ real: string; missing: string[] }> {
    const missing: string[] = [];
    let cur = abs;
    for (;;) {
      try {
        const real = await fsp.realpath(cur);
        if (!isInside(this.root, real)) throw new FsError("symlink", `${relForErrors || "."} resolves outside the project root through a symbolic link.`);
        if (!(await fsp.stat(real)).isDirectory()) throw new FsError("not-a-file", `${relForErrors || "."} is not a directory.`);
        return { real, missing };
      } catch (err) {
        if (err instanceof FsError) throw err;
        if ((err as { code?: string }).code !== "ENOENT") throw fromNodeError(err, relForErrors);
        const parent = path.dirname(cur);
        if (parent === cur || !isInside(this.root, parent)) throw new FsError("outside-workspace", "The path leaves the project root.");
        missing.unshift(path.basename(cur));
        cur = parent;
      }
    }
  }

  #policy(rel: string, opts: ResolveOptions, forWrite: boolean): void {
    if (rel === "") return;
    if (!opts.allowSensitive || forWrite) {
      const why = sensitiveReason(rel);
      if (why) throw new FsError("sensitive", `${rel} is ${why}, so zg will not ${forWrite ? "change" : "read"} it.`, forWrite ? undefined : "Only you can allow reading such a file, explicitly, with /read <path> allow.");
    }
    if (forWrite) {
      const why = protectedDirReason(rel);
      if (why) throw new FsError("protected", `${rel} is ${why}.`);
    }
  }
}

function shorten(s: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are matched on purpose (sanitising untrusted text)
  const clean = s.replace(/[\u0000-\u001f\u007f]/g, "?");
  return clean.length > 80 ? `${clean.slice(0, 77)}...` : clean;
}
