import { z } from "zod";

/** Format version of every file the memory and session system writes. Bump with a migration. */
export const FORMAT_VERSION = 1;

export const MEMORY_KINDS = ["preference", "convention", "decision", "instruction", "context", "summary"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemoryScope = { kind: "global" } | { kind: "project"; projectId: string };

const iso = z.string().min(10).max(40);

export const MemoryEntrySchema = z
  .object({
    id: z.string().regex(/^[0-9a-f]{8}$/),
    kind: z.enum(MEMORY_KINDS),
    text: z.string().min(1).max(5_000),
    tags: z.array(z.string().max(40)).max(10).default([]),
    createdAt: iso,
    updatedAt: iso,
    source: z.enum(["user", "session"]).default("user"),
    sessionId: z.string().max(80).optional(),
    /** Hash of the normalised text; used to refuse duplicates. */
    hash: z.string().min(8).max(64),
  })
  .strict();
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const MemoryFileSchema = z
  .object({
    version: z.literal(FORMAT_VERSION),
    scope: z.enum(["global", "project"]),
    projectId: z.string().max(64).optional(),
    projectPath: z.string().max(4_096).optional(),
    updatedAt: iso,
    entries: z.array(MemoryEntrySchema).max(5_000),
  })
  .strict();
export type MemoryFile = z.infer<typeof MemoryFileSchema>;

export const SESSION_STATUSES = ["active", "ended", "summarized"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SessionMetaSchema = z
  .object({
    version: z.literal(FORMAT_VERSION),
    id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
    title: z.string().min(1).max(200),
    titleSource: z.enum(["auto", "user"]).default("auto"),
    projectId: z.string().min(4).max(64),
    projectPath: z.string().max(4_096),
    createdAt: iso,
    lastActivityAt: iso,
    status: z.enum(SESSION_STATUSES),
    provider: z.string().max(80).nullable().default(null),
    model: z.string().max(200).nullable().default(null),
    messageCount: z.number().int().min(0).max(1_000_000),
    /** True once the per-session message limit stopped further saving. */
    truncated: z.boolean().default(false),
    summaryAt: iso.nullable().default(null),
    /** Project-relative files or notes the session referred to. Informational. */
    contextRefs: z.array(z.string().max(300)).max(50).default([]),
    origin: z.enum(["chat", "import"]).default("chat"),
  })
  .strict();
export type SessionMeta = z.infer<typeof SessionMetaSchema>;

export const StoredMessageSchema = z
  .object({
    seq: z.number().int().min(1),
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(500_000),
    at: iso,
  })
  .strict();
export type StoredMessage = z.infer<typeof StoredMessageSchema>;

export const SessionExportSchema = z
  .object({
    format: z.literal("zg-session-export"),
    version: z.literal(FORMAT_VERSION),
    exportedAt: iso,
    redacted: z.literal(true),
    session: SessionMetaSchema,
    summary: z.string().max(20_000).nullable(),
    messages: z.array(StoredMessageSchema).max(100_000),
  })
  .strict();
export type SessionExport = z.infer<typeof SessionExportSchema>;

/** Every problem the memory system reports to the user has one of these codes. */
export type MemoryErrorCode =
  | "disabled"
  | "sensitive"
  | "duplicate"
  | "invalid"
  | "not-found"
  | "ambiguous"
  | "limit"
  | "storage"
  | "unsupported-version"
  | "wrong-project"
  | "exists"
  | "corrupt";

export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  readonly hint: string | undefined;
  constructor(code: MemoryErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "MemoryError";
    this.code = code;
    this.hint = hint;
  }
}
