import type { GitSettings } from "../config/schema";
import { describeConflictCode } from "./git-status";
import { clip, safeText } from "./git-text";
import type { ConflictFile, ConflictRegion, StatusEntry } from "./git-types";
import { secretPathReason } from "./git-validation";

/**
 * Finds conflict regions in file text. Markers must start a line: <<<<<<< (ours), ||||||| (base, diff3),
 * ======= and >>>>>>> (theirs). Unbalanced or nested markers produce a note instead of a guess.
 */
export function findConflictRegions(content: string, maxRegions: number, previewLines: number): { regions: ConflictRegion[]; total: number; problem: string | null } {
  const lines = content.split(/\r\n|\n|\r/);
  const regions: ConflictRegion[] = [];
  let total = 0;
  let problem: string | null = null;
  let state: "none" | "ours" | "base" | "theirs" = "none";
  let start = 0;
  let ours: string[] = [];
  let base: string[] = [];
  let theirs: string[] = [];
  let oursLabel = "";
  let theirsLabel = "";
  const cut = (a: string[]): string[] => (a.length > previewLines ? [...a.slice(0, previewLines), `... (${a.length - previewLines} more lines)`] : a);
  lines.forEach((line, i) => {
    if (/^<{7}( |$)/.test(line)) {
      if (state !== "none") problem = "Conflict markers are nested or unbalanced";
      state = "ours";
      start = i + 1;
      ours = [];
      base = [];
      theirs = [];
      oursLabel = line.slice(8);
      theirsLabel = "";
    } else if (/^\|{7}( |$)/.test(line) && state === "ours") state = "base";
    else if (/^={7}$/.test(line) && (state === "ours" || state === "base")) state = "theirs";
    else if (/^>{7}( |$)/.test(line) && state === "theirs") {
      total++;
      theirsLabel = line.slice(8);
      if (regions.length < maxRegions) {
        regions.push({ startLine: start, endLine: i + 1, ours: cut(ours), theirs: cut(theirs), base: base.length > 0 ? cut(base) : null, oursLabel: clip(safeText(oursLabel), 60), theirsLabel: clip(safeText(theirsLabel), 60) });
      }
      state = "none";
    } else if (state === "ours") ours.push(safeText(line));
    else if (state === "base") base.push(safeText(line));
    else if (state === "theirs") theirs.push(safeText(line));
  });
  if (state !== "none") problem = "A conflict region was not closed (the file ends inside it)";
  return { regions, total, problem };
}

export interface ConflictReport {
  files: ConflictFile[];
  notes: string[];
}

/**
 * Reads each conflicted file (through the Phase 6 reader, so secrets and size limits apply) and summarises
 * its conflict regions. File text is untrusted data. Nothing is changed.
 */
export async function inspectConflicts(entries: readonly StatusEntry[], settings: GitSettings, readFile: (path: string) => Promise<string>): Promise<ConflictReport> {
  const files: ConflictFile[] = [];
  const notes: string[] = [];
  for (const e of entries) {
    const base = { path: safeText(e.path), code: e.conflict ?? "UU", description: describeConflictCode(e.conflict ?? "UU") };
    const secret = secretPathReason(e.path);
    if (secret) {
      files.push({ ...base, regions: [], regionsShown: 0, hidden: `contents hidden: this is ${secret}` });
      continue;
    }
    if (!["UU", "AA"].includes(base.code)) {
      files.push({ ...base, regions: [], regionsShown: 0, hidden: `${base.description}: there are no conflict markers to show` });
      continue;
    }
    try {
      const text = await readFile(e.path);
      const f = findConflictRegions(text, settings.conflictMaxRegions, settings.conflictPreviewLines);
      if (f.problem) notes.push(`${base.path}: ${f.problem}.`);
      files.push({ ...base, regions: f.regions, regionsShown: f.regions.length, hidden: null });
      if (f.total > f.regions.length) notes.push(`${base.path}: showing ${f.regions.length} of ${f.total} conflict regions.`);
      if (f.total === 0) notes.push(`${base.path}: Git lists it as conflicted but no markers were found (they may already be removed; stage it when you are done).`);
    } catch {
      files.push({ ...base, regions: [], regionsShown: 0, hidden: "the file could not be read (it may be too large, binary or protected)" });
    }
  }
  return { files, notes };
}
