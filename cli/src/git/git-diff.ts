import { createHash } from "node:crypto";
import type { GitSettings } from "../config/schema";
import { GitError, explainGitFailure } from "./git-errors";
import type { GitRunner } from "./git-runner";
import { safeText, unquoteGitPath } from "./git-text";
import type { DiffFile, DiffHunkLine, GitDiff } from "./git-types";
import { parseRange, secretPathReason, validateRelPath, validateRevision } from "./git-validation";

export type DiffTarget =
  | { kind: "working"; paths?: readonly string[] }
  | { kind: "staged"; paths?: readonly string[] }
  | { kind: "compare"; range: string; paths?: readonly string[] }
  | { kind: "commit"; rev: string; paths?: readonly string[] };

const BASE = ["--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--no-relative", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/"];

/** Builds the argument list for a diff request, validating every user-supplied part. */
export function diffArgs(target: DiffTarget): { args: string[]; title: string } {
  const paths = (target.paths ?? []).map(validateRelPath);
  const tail = ["--", ...(paths.length > 0 ? paths : ["."])];
  switch (target.kind) {
    case "working":
      return { args: ["diff", ...BASE, ...tail], title: paths.length ? `Working tree changes (${paths.length} file${paths.length > 1 ? "s" : ""})` : "Working tree changes (not yet staged)" };
    case "staged":
      return { args: ["diff", "--cached", ...BASE, ...tail], title: paths.length ? `Staged changes (${paths.length} file${paths.length > 1 ? "s" : ""})` : "Staged changes (will be in the next commit)" };
    case "compare": {
      const r = parseRange(target.range);
      if (r) return { args: ["diff", ...BASE, r.dots === ".." ? r.from : `${r.from}...${r.to}`, ...(r.dots === ".." ? [r.to] : []), ...tail], title: `Comparison ${r.from}${r.dots}${r.to}` };
      const one = validateRevision(target.range);
      return { args: ["diff", ...BASE, one, ...tail], title: `Changes since ${one}` };
    }
    case "commit": {
      const rev = validateRevision(target.rev);
      return { args: ["show", ...BASE, "--format=", rev, ...tail], title: `Commit ${rev}` };
    }
  }
}

function sameHalves(header: string): string | null {
  // "a/P b/P" -> P (works because both sides have the same path when there is no rename)
  const len = header.length;
  if (len < 5 || (len - 5) % 2 !== 0) return null;
  const n = (len - 5) / 2;
  const left = header.slice(0, 2 + n);
  const right = header.slice(3 + n);
  return left.startsWith("a/") && right.startsWith("b/") && left.slice(2) === right.slice(2) ? left.slice(2) : null;
}

export interface ParseLimits {
  maxLines: number;
  maxFiles: number;
}

/** Parses unified diff text from Git. Pure: it reads the text it is given and nothing else. */
export function parseUnifiedDiff(text: string, limits: ParseLimits): { files: DiffFile[]; totalFiles: number; insertions: number; deletions: number; shownLines: number; omittedFiles: number } {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let inHunk = false;
  let shown = 0;
  let totalFiles = 0;
  let omittedFiles = 0;
  let insertions = 0;
  let deletions = 0;
  let collecting = false;

  const start = (header: string): void => {
    totalFiles++;
    inHunk = false;
    const p = sameHalves(header);
    const path = unquoteGitPath(p ?? header.replace(/^"?a\//, "").replace(/ "?b\/.*$/, ""));
    const file: DiffFile = { path, status: "modified", binary: false, hidden: null, insertions: 0, deletions: 0, lines: [], truncated: false };
    const secret = secretPathReason(path);
    if (secret) file.hidden = `contents hidden: this is ${secret}`;
    if (files.length >= limits.maxFiles) {
      omittedFiles++;
      collecting = false;
      cur = file; // still counted, but not kept
      return;
    }
    collecting = true;
    files.push(file);
    cur = file;
  };

  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      start(line.slice("diff --git ".length));
      continue;
    }
    const f = cur as DiffFile | null;
    if (!f) continue;
    if (!inHunk) {
      if (line.startsWith("new file mode")) f.status = "added";
      else if (line.startsWith("deleted file mode")) f.status = "deleted";
      else if (line.startsWith("rename from ")) {
        f.status = "renamed";
        f.oldPath = unquoteGitPath(line.slice("rename from ".length));
      } else if (line.startsWith("rename to ")) f.path = unquoteGitPath(line.slice("rename to ".length));
      else if (line.startsWith("copy from ")) {
        f.status = "copied";
        f.oldPath = unquoteGitPath(line.slice("copy from ".length));
      } else if (line.startsWith("copy to ")) f.path = unquoteGitPath(line.slice("copy to ".length));
      else if (line.startsWith("old mode") || line.startsWith("new mode")) {
        if (f.status === "modified") f.status = "typechange";
      } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
        f.binary = true;
        f.hidden = f.hidden ?? "binary file: contents not shown";
      } else if (line.startsWith("+++ ") && f.path !== "") {
        const to = unquoteGitPath(line.slice(4));
        if (to.startsWith("b/") && f.status !== "renamed") f.path = to.slice(2);
      } else if (line.startsWith("--- ")) {
        const from = unquoteGitPath(line.slice(4));
        if (from.startsWith("a/") && f.status === "deleted") f.path = from.slice(2);
      } else if (line.startsWith("@@")) {
        inHunk = true;
        const sec = f.oldPath ? secretPathReason(f.oldPath) : null;
        const sec2 = secretPathReason(f.path) ?? sec;
        if (sec2 && !f.hidden) f.hidden = `contents hidden: this is ${sec2}`;
        if (collecting && !f.hidden) f.lines.push({ type: "note", text: safeText(line) });
      }
      continue;
    }
    if (line.startsWith("@@")) {
      if (collecting && !f.hidden) f.lines.push({ type: "note", text: safeText(line) });
      continue;
    }
    const c = line[0];
    let type: DiffHunkLine["type"] | null = null;
    if (c === "+") {
      type = "add";
      f.insertions++;
      insertions++;
    } else if (c === "-") {
      type = "del";
      f.deletions++;
      deletions++;
    } else if (c === " ") type = "context";
    else if (c === "\\") type = "note";
    if (type === null || !collecting || f.hidden) continue;
    if (shown >= limits.maxLines) {
      f.truncated = true;
      continue;
    }
    shown++;
    f.lines.push({ type, text: safeText(type === "note" ? line : line.slice(1)) });
  }
  return { files, totalFiles, insertions, deletions, shownLines: shown, omittedFiles };
}

export async function readDiff(runner: GitRunner, settings: GitSettings, target: DiffTarget): Promise<GitDiff> {
  const { args, title } = diffArgs(target);
  const r = await runner.read(args, { purpose: "Read the diff", maxBytes: settings.diffMaxBytes });
  if (!r.ok) {
    const e = explainGitFailure(r.stderr, "Git could not produce the diff.");
    throw new GitError("failed", e.message, e.hint);
  }
  const parsed = parseUnifiedDiff(r.stdout, { maxLines: settings.diffMaxLines, maxFiles: settings.diffMaxFiles });
  const notices: string[] = [];
  if (r.truncated) notices.push(`Git's output was larger than ${settings.diffMaxBytes} bytes and was cut; the numbers below cover only the part that was read.`);
  if (parsed.omittedFiles > 0) notices.push(`Only the first ${settings.diffMaxFiles} files are shown; ${parsed.omittedFiles} more changed (see /git status).`);
  if (parsed.files.some((f) => f.truncated)) notices.push(`Only the first ${settings.diffMaxLines} changed lines are shown. Use /git diff <file> to see one file at a time.`);
  for (const f of parsed.files) if (f.hidden) notices.push(`${safeText(f.path)}: ${f.hidden}.`);
  return {
    title,
    files: parsed.files,
    filesChanged: parsed.totalFiles,
    insertions: parsed.insertions,
    deletions: parsed.deletions,
    notices: [...new Set(notices)],
    digest: createHash("sha256").update(r.stdout).digest("hex"),
  };
}
