import type { CodeIntel } from "../intelligence/code-intel";
import type { FileOperation } from "../filesystem/operations";
import type { LspFileEdit } from "../lsp/types";

export const MAX_FILES = 20;
export const MAX_LINE_EDITS_PER_FILE = 50;

export interface RenamePlan {
  operations: FileOperation[];
  files: number;
  occurrences: number;
  warnings: string[];
}

/**
 * Turns position edits (from a language server or from the textual index) into Phase 6 file operations. Each changed line is
 * replaced only if it still equals the text zg read (`expected`), so a file edited meanwhile is refused instead of overwritten.
 * Nothing is written here: the operations go to FilesystemManager.plan, which shows the diff and needs approval.
 */
export async function buildRenameOperations(intel: CodeIntel, edits: LspFileEdit[], o: { oldName: string; newName: string }): Promise<RenamePlan> {
  const warnings: string[] = [];
  if (edits.length === 0) return { operations: [], files: 0, occurrences: 0, warnings: ["Nothing to rename was found."] };
  if (edits.length > MAX_FILES) throw new Error(`This rename touches ${edits.length} files; one reviewed change set is limited to ${MAX_FILES}. Narrow it (rename inside one folder/module) so every change can be reviewed.`);
  const ops: FileOperation[] = [];
  let occurrences = 0;
  for (const fe of edits) {
    const text = await intel.read(fe.path);
    if (text === null) {
      warnings.push(`${fe.path} was skipped: it cannot be read (protected, binary, too large or missing).`);
      continue;
    }
    const nl = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = text.split(/\r?\n/);
    const byLine = new Map<number, typeof fe.edits>();
    for (const e of fe.edits) {
      if (e.line !== e.endLine) {
        warnings.push(`${fe.path}:${e.line} spans several lines and was skipped.`);
        continue;
      }
      byLine.set(e.line, [...(byLine.get(e.line) ?? []), e]);
    }
    if (byLine.size > MAX_LINE_EDITS_PER_FILE) throw new Error(`${fe.path} has ${byLine.size} lines to change; the limit is ${MAX_LINE_EDITS_PER_FILE} per file in one reviewed change set.`);
    const edit: Extract<FileOperation, { op: "edit" }>["edits"] = [];
    for (const [line, es] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
      const orig = lines[line - 1];
      if (orig === undefined || orig.trim() === "") continue;
      let next = orig;
      let ok = true;
      for (const e of [...es].sort((a, b) => b.column - a.column)) {
        if (next.slice(e.column - 1, e.endColumn - 1) !== o.oldName) {
          ok = false;
          warnings.push(`${fe.path}:${line} no longer contains "${o.oldName}" at that position (file changed?); skipped.`);
          break;
        }
        next = next.slice(0, e.column - 1) + e.newText + next.slice(e.endColumn - 1);
        occurrences++;
      }
      if (ok && next !== orig) edit.push({ type: "replace-lines", startLine: line, endLine: line, expected: orig, text: next });
    }
    if (edit.length) ops.push({ op: "edit", path: fe.path, edits: edit });
  }
  const clash = await findNameClash(intel, o.newName, edits.map((e) => e.path));
  if (clash.length) warnings.push(`"${o.newName}" already exists as a symbol in: ${clash.join(", ")}. Renaming into it could merge two different things; review the diff carefully.`);
  return { operations: ops, files: ops.length, occurrences, warnings };
}

async function findNameClash(intel: CodeIntel, name: string, paths: string[]): Promise<string[]> {
  const data = await intel.data();
  const out: string[] = [];
  for (const p of paths) if (data.files[p]?.symbols.some((s) => s.name === name)) out.push(p);
  return out;
}
