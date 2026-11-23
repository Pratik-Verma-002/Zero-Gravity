import { promises as fsp } from "node:fs";
import path from "node:path";
import { redactSecrets } from "../utils/redact";
import { FsError } from "./filesystem-errors";
import { looksBinary } from "./file-metadata";
import type { IgnoreRules } from "./ignore-manager";
import type { PathValidator } from "./path-validator";
import { walk } from "./project-scanner";

export type SearchMode = "name" | "ext" | "text";

export interface SearchOptions {
  mode: SearchMode;
  query: string;
  caseSensitive: boolean;
  maxResults: number;
  maxFilesScanned: number;
  maxFileBytes: number;
  /** Limit the search to this folder (workspace-relative). */
  under?: string;
  exclude?: readonly string[];
}

export interface SearchMatch {
  path: string;
  line?: number;
  text?: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  filesScanned: number;
  truncated: boolean;
  skipped: { binary: number; tooLarge: number; protected: number };
}

const MAX_LINE = 200;

function globToRegex(glob: string, caseSensitive: boolean): RegExp {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`, caseSensitive ? "" : "i");
}

/**
 * Project-scoped search. Literal text only (no user-supplied regular expressions, so no catastrophic
 * patterns). Skips ignored, protected, binary and oversized files; never follows links.
 */
export async function searchFiles(v: PathValidator, rules: IgnoreRules, opts: SearchOptions): Promise<SearchResult> {
  const query = opts.query.trim();
  if (query === "") throw new FsError("invalid-operation", "The search text is empty.");
  if (query.length > 200) throw new FsError("invalid-operation", "The search text is too long (200 characters at most).");
  const skipped = { binary: 0, tooLarge: 0, protected: 0 };
  const matches: SearchMatch[] = [];
  let scanned = 0;
  let truncated = false;

  const { entries, truncated: walkCut } = await walk(v, rules, { ...(opts.under ? { startRel: opts.under } : {}), maxDepth: 30, maxEntries: opts.maxFilesScanned * 2 });
  if (walkCut) truncated = true;
  const excludes = (opts.exclude ?? []).map((g) => globToRegex(g, false));
  const needle = opts.caseSensitive ? query : query.toLowerCase();
  const ext = query.startsWith(".") ? query : `.${query}`;
  const nameRe = /[*?]/.test(query) ? globToRegex(query, opts.caseSensitive) : null;

  for (const e of entries) {
    if (e.kind !== "file") continue;
    if (excludes.some((re) => re.test(e.rel) || re.test(path.posix.basename(e.rel)))) continue;
    if (opts.mode === "text" && scanned >= opts.maxFilesScanned) {
      truncated = true;
      break;
    }
    const base = path.posix.basename(e.rel);
    if (opts.mode === "name") {
      scanned += 1;
      const hay = opts.caseSensitive ? base : base.toLowerCase();
      if (nameRe ? nameRe.test(base) : hay.includes(needle)) {
        matches.push({ path: e.rel });
        if (matches.length >= opts.maxResults) return { matches, filesScanned: scanned, truncated: true, skipped };
      }
      continue;
    }
    if (opts.mode === "ext") {
      scanned += 1;
      const a = opts.caseSensitive ? base : base.toLowerCase();
      const b = opts.caseSensitive ? ext : ext.toLowerCase();
      if (a.endsWith(b) && a.length > b.length) {
        matches.push({ path: e.rel });
        if (matches.length >= opts.maxResults) return { matches, filesScanned: scanned, truncated: true, skipped };
      }
      continue;
    }
    // text
    if (e.protected) {
      skipped.protected += 1;
      continue;
    }
    if ((e.size ?? 0) > opts.maxFileBytes) {
      skipped.tooLarge += 1;
      continue;
    }
    let buf: Buffer;
    try {
      const real = await v.resolveExisting(e.rel);
      buf = await fsp.readFile(real.abs);
    } catch {
      continue;
    }
    if (buf.length > opts.maxFileBytes) {
      skipped.tooLarge += 1;
      continue;
    }
    if (looksBinary(buf)) {
      skipped.binary += 1;
      continue;
    }
    scanned += 1;
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as string;
      if ((opts.caseSensitive ? line : line.toLowerCase()).includes(needle)) {
        const shown = redactSecrets(line.trim());
        matches.push({ path: e.rel, line: i + 1, text: shown.length > MAX_LINE ? `${shown.slice(0, MAX_LINE - 3)}...` : shown });
        if (matches.length >= opts.maxResults) return { matches, filesScanned: scanned, truncated: true, skipped };
      }
    }
  }
  return { matches, filesScanned: scanned, truncated, skipped };
}
