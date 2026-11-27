import { FORMAT_VERSION, MemoryError, MemoryFileSchema, SessionMetaSchema, type MemoryFile, type SessionMeta } from "./memory-types";
import { textHash } from "./memory-policy";

export interface Migrated<T> {
  value: T;
  /** The version the data was read as, when it was older than the current one. */
  migratedFrom: number | null;
}

function versionOf(raw: unknown): number | null {
  if (Array.isArray(raw)) return 0;
  if (raw && typeof raw === "object") {
    const v = (raw as Record<string, unknown>)["version"];
    if (v === undefined) return 0;
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v;
  }
  return null;
}

/**
 * Bring a memory file of any known version to the current one. Version 0 is the unversioned layout
 * (a bare array, or `{ memories: [...] }`) of strings or `{ text }` objects. A file written by a NEWER zg
 * is refused and left untouched, so an older zg can never destroy newer data.
 */
export function migrateMemoryFile(raw: unknown, scope: "global" | "project", info: { projectId?: string; projectPath?: string }, nowIso: string): Migrated<MemoryFile> {
  const v = versionOf(raw);
  if (v === null) throw new MemoryError("corrupt", "The memory file is not in a format zg understands.");
  if (v > FORMAT_VERSION) throw new MemoryError("unsupported-version", `The memory file was written by a newer version of zg (format ${v}). It was not changed.`, "Update zg, or move the file away.");
  if (v === FORMAT_VERSION) {
    const p = MemoryFileSchema.safeParse(raw);
    if (!p.success) throw new MemoryError("corrupt", `The memory file is damaged (${p.error.issues[0]?.path.join(".") || "root"}: ${p.error.issues[0]?.message ?? "invalid"}).`);
    return { value: p.data, migratedFrom: null };
  }
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { memories?: unknown })?.memories) ? ((raw as { memories: unknown[] }).memories) : null;
  if (list === null) throw new MemoryError("corrupt", "The legacy memory file has no list of entries.");
  const seen = new Set<string>();
  const entries = [];
  let n = 0;
  for (const item of list) {
    const text = typeof item === "string" ? item : item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string" ? (item as { text: string }).text : null;
    if (text === null || text.trim() === "" || text.length > 5_000) continue;
    const hash = textHash(text);
    if (seen.has(hash)) continue;
    seen.add(hash);
    n += 1;
    entries.push({ id: (n + 0x10000000).toString(16).padStart(8, "0"), kind: "context" as const, text: text.trim(), tags: [], createdAt: nowIso, updatedAt: nowIso, source: "user" as const, hash });
  }
  const file: MemoryFile = { version: FORMAT_VERSION, scope, ...(info.projectId ? { projectId: info.projectId } : {}), ...(info.projectPath ? { projectPath: info.projectPath } : {}), updatedAt: nowIso, entries };
  return { value: file, migratedFrom: 0 };
}

/** Session metadata: version 0 used `name`/`updated`/`project` instead of `title`/`lastActivityAt`/`projectPath`. */
export function migrateSessionMeta(raw: unknown, projectIdOf: (p: string) => string): Migrated<SessionMeta> {
  const v = versionOf(raw);
  if (v === null || typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new MemoryError("corrupt", "The session metadata is not in a format zg understands.");
  if (v > FORMAT_VERSION) throw new MemoryError("unsupported-version", `The session was written by a newer version of zg (format ${v}).`, "Update zg.");
  if (v === FORMAT_VERSION) {
    const p = SessionMetaSchema.safeParse(raw);
    if (!p.success) throw new MemoryError("corrupt", `The session metadata is damaged (${p.error.issues[0]?.path.join(".") || "root"}).`);
    return { value: p.data, migratedFrom: null };
  }
  const r = raw as Record<string, unknown>;
  const str = (x: unknown): string | null => (typeof x === "string" && x !== "" ? x : null);
  const projectPath = str(r["projectPath"]) ?? str(r["project"]);
  const id = str(r["id"]);
  const created = str(r["createdAt"]) ?? str(r["created"]);
  if (!id || !projectPath || !created) throw new MemoryError("corrupt", "The legacy session is missing its id, project or creation time.");
  const candidate = {
    version: FORMAT_VERSION,
    id,
    title: str(r["title"]) ?? str(r["name"]) ?? "Untitled session",
    titleSource: "auto",
    projectId: str(r["projectId"]) ?? projectIdOf(projectPath),
    projectPath,
    createdAt: created,
    lastActivityAt: str(r["lastActivityAt"]) ?? str(r["updated"]) ?? created,
    status: "ended",
    provider: str(r["provider"]),
    model: str(r["model"]),
    messageCount: typeof r["messageCount"] === "number" ? r["messageCount"] : 0,
  };
  const p = SessionMetaSchema.safeParse(candidate);
  if (!p.success) throw new MemoryError("corrupt", "The legacy session could not be converted.");
  return { value: p.data, migratedFrom: 0 };
}
