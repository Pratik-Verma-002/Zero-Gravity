import type { ChangeSet, PlannedChange } from "./operations";

const MAX_LINES_PER_FILE = 120;
const MAX_TOTAL_LINES = 400;

function describe(c: PlannedChange): string {
  switch (c.kind) {
    case "create":
      return `created, +${c.added}`;
    case "edit":
      return `modified, +${c.added} -${c.removed}`;
    case "delete":
      return `DELETED, -${c.removed}`;
    case "rename":
      return `renamed from ${c.from}`;
    case "move":
      return `moved from ${c.from}`;
  }
}

export function summaryLine(set: ChangeSet): string {
  const t = set.totals;
  const parts: string[] = [];
  const n = (count: number, one: string, many: string) => (count === 1 ? `1 file ${one}` : `${count} files ${many}`);
  if (t.created) parts.push(n(t.created, "created", "created"));
  if (t.modified) parts.push(n(t.modified, "modified", "modified"));
  if (t.deleted) parts.push(n(t.deleted, "deleted", "deleted"));
  if (t.renamed) parts.push(n(t.renamed, "renamed", "renamed"));
  if (t.moved) parts.push(n(t.moved, "moved", "moved"));
  return `${parts.join(", ")}; ${t.added} ${t.added === 1 ? "line" : "lines"} added, ${t.removed} ${t.removed === 1 ? "line" : "lines"} removed`;
}

/**
 * Plain-text preview of exactly what will be changed, built from the computed ChangeSet (never from
 * model text). The terminal UI colours `+`/`-` lines and headings; this stays readable without colour.
 */
export function renderChangePreview(set: ChangeSet, opts: { backups: boolean }): string {
  const out: string[] = [];
  let budget = MAX_TOTAL_LINES;
  for (const c of set.changes) {
    out.push(`File: ${c.path}  (${describe(c)})`);
    const lines = c.diff.split("\n");
    const shown = Math.min(lines.length, MAX_LINES_PER_FILE, Math.max(0, budget));
    out.push(...lines.slice(0, shown));
    if (lines.length > shown) out.push(`... ${lines.length - shown} more diff line${lines.length - shown === 1 ? "" : "s"} not shown ...`);
    budget -= shown;
    out.push("");
    if (c.kind === "create" && c.parentsToCreate.length > 0) out.splice(out.length - 1, 0, `(also creates ${c.parentsToCreate.length === 1 ? "folder" : "folders"}: ${c.parentsToCreate.join(", ")})`);
  }
  out.push("Changes:", `  ${summaryLine(set)}`);
  out.push(opts.backups ? "  Originals will be backed up before anything is changed." : "  Backups are turned off: originals will NOT be saved.");
  if (set.needsDeleteConfirmation) out.push("  This deletes files. Confirm with: /task approve-step confirm");
  return out.join("\n");
}
