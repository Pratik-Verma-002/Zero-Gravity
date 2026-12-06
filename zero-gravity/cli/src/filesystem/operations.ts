import { z } from "zod";
import { EditSchema } from "./code-editor";

const relPath = z.string().min(1).max(1_000);

export const FileOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), path: relPath, content: z.string().max(500_000), createParents: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("edit"), path: relPath, edits: z.array(EditSchema).min(1).max(50) }).strict(),
  z.object({ op: z.literal("delete"), path: relPath }).strict(),
  z.object({ op: z.literal("rename"), from: relPath, to: relPath }).strict(),
  z.object({ op: z.literal("move"), from: relPath, to: relPath, createParents: z.boolean().optional() }).strict(),
]);
export type FileOperation = z.infer<typeof FileOperationSchema>;

export const FileOperationsSchema = z.array(FileOperationSchema).min(1).max(20);

export type ChangeKind = "create" | "edit" | "delete" | "rename" | "move";

interface Common {
  /** Primary path (the destination for rename/move). */
  path: string;
  diff: string;
  added: number;
  removed: number;
}

export type PlannedChange =
  | (Common & { kind: "create"; content: string; hash: string; bytes: number; parentsToCreate: string[] })
  | (Common & { kind: "edit"; baseHash: string; content: string; hash: string; mode: number; bom: boolean; bytes: number })
  | (Common & { kind: "delete"; baseHash: string; size: number; mode: number })
  | (Common & { kind: "rename" | "move"; from: string; baseHash: string; parentsToCreate: string[] });

export interface ChangeSet {
  id: string;
  createdAt: Date;
  root: string;
  changes: PlannedChange[];
  totals: { created: number; modified: number; deleted: number; renamed: number; moved: number; added: number; removed: number };
  /** Deleting files needs the stronger confirmation. */
  needsDeleteConfirmation: boolean;
}

export function totalsOf(changes: readonly PlannedChange[]): ChangeSet["totals"] {
  const t = { created: 0, modified: 0, deleted: 0, renamed: 0, moved: 0, added: 0, removed: 0 };
  for (const c of changes) {
    if (c.kind === "create") t.created++;
    else if (c.kind === "edit") t.modified++;
    else if (c.kind === "delete") t.deleted++;
    else if (c.kind === "rename") t.renamed++;
    else t.moved++;
    t.added += c.added;
    t.removed += c.removed;
  }
  return t;
}
