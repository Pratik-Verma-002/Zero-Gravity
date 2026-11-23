import type { ApprovalMode, FilesystemSettings } from "../../config/schema";
import { FsError } from "../../filesystem/filesystem-errors";
import type { FilesystemManager } from "../../filesystem/filesystem-manager";
import { renderChangePreview, summaryLine } from "../../filesystem/change-preview";
import { UserApproval } from "../../filesystem/fs-permissions";
import { FileOperationsSchema, type ChangeSet } from "../../filesystem/operations";
import type { ApplyResult } from "../../filesystem/change-applier";
import type { Capability, CapabilitySet } from "../agent-types";
import type { ChangeProposer } from "./change-proposer";
import type { ToolGateway, ToolOutcome, ToolRequest } from "./tool-gateway";

export interface FsGatewayDeps {
  fs: FilesystemManager;
  proposer: ChangeProposer;
  settings: () => FilesystemSettings;
  approvalMode: () => ApprovalMode;
  /** How many times a rejected proposal may be sent back to the model with the exact problem. */
  repairs?: number;
}

const MAX_TARGETS = 20;
const READ_FILE_CHARS = 6_000;
const READ_TOTAL_CHARS = 30_000;
const REPAIRABLE = new Set(["no-match", "ambiguous", "no-change", "exists", "invalid-operation", "not-found", "empty-replacement", "unsupported", "binary", "invalid-encoding", "too-large"]);

function failure(err: unknown): ToolOutcome {
  if (err instanceof FsError) return { ok: false, summary: "", error: `${err.message}${err.hint ? ` ${err.hint}` : ""}` };
  return { ok: false, summary: "", error: "The file operation failed unexpectedly." };
}

/**
 * Connects Phase 5 agent steps to the filesystem engine. A step only ever gets structured, validated,
 * permission-checked operations: model text is never executed, and changes are applied only after the
 * USER approved the exact diff (`request.approved` comes from recorded task state, not from a model).
 */
export class FsToolGateway implements ToolGateway {
  readonly #d: FsGatewayDeps;
  readonly #pending = new Map<string, ChangeSet>();

  constructor(deps: FsGatewayDeps) {
    this.#d = deps;
  }

  available(): CapabilitySet {
    const out = new Set<Capability>();
    if (this.#d.fs.permissions.canRead()) out.add("read-files");
    if (this.#d.fs.permissions.canWrite()) out.add("modify-files");
    return out;
  }

  reviewsChanges(): boolean {
    return true;
  }

  discard(taskId: string, stepId: string): void {
    this.#pending.delete(`${taskId}:${stepId}`);
  }

  async execute(req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    if (req.capabilities.includes("run-command")) return { ok: false, summary: "", error: "Running commands is not available in this version." };
    try {
      return req.capabilities.includes("modify-files") ? await this.#modify(req, signal) : await this.#read(req);
    } catch (err) {
      return failure(err);
    }
  }

  // ---- read ---------------------------------------------------------------------------------

  async #read(req: ToolRequest): Promise<ToolOutcome> {
    const { fs } = this.#d;
    const parts: string[] = [];
    let used = 0;
    let readAny = false;
    if (req.targets.length === 0) {
      const info = await fs.project();
      const tree = await fs.tree({ unicode: false, maxDepth: 3, maxEntries: 200 });
      parts.push(`Project: ${info.recognized ? info.types.join(", ") || "recognised project" : "no project markers found"}`, tree.lines.join("\n"));
      readAny = true;
    }
    for (const target of req.targets.slice(0, MAX_TARGETS)) {
      if (used >= READ_TOTAL_CHARS) {
        parts.push("[more files not read: size limit for one step reached]");
        break;
      }
      try {
        const rel = fs.validator.lexical(target, { allowRoot: true });
        let r;
        try {
          r = await fs.readForModel(rel);
        } catch (e) {
          if (e instanceof FsError && e.code === "is-directory") {
            const tree = await fs.tree({ unicode: false, under: rel, maxDepth: 3, maxEntries: 150 });
            parts.push(`=== ${rel}/ (folder) ===\n${tree.lines.join("\n")}`);
            readAny = true;
            continue;
          }
          throw e;
        }
        const text = r.content.length > READ_FILE_CHARS ? `${r.content.slice(0, READ_FILE_CHARS)}\n[truncated: file has ${r.totalLines ?? "?"} lines]` : r.content;
        used += text.length;
        parts.push(`=== ${r.path} (${r.totalLines ?? "?"} lines) ===\n${text}`);
        readAny = true;
      } catch (e) {
        parts.push(`=== ${target} ===\n[not read: ${e instanceof FsError ? e.message : "failed"}]`);
      }
    }
    if (!readAny) return { ok: false, summary: "", error: `None of the files could be read. ${parts.join(" ").slice(0, 300)}` };
    return { ok: true, summary: parts.join("\n\n") };
  }

  // ---- modify -------------------------------------------------------------------------------

  async #modify(req: ToolRequest, signal: AbortSignal): Promise<ToolOutcome> {
    const key = `${req.taskId}:${req.stepId}`;
    const pending = this.#pending.get(key);
    if (pending) {
      if (!req.approved) return this.#reviewOutcome(pending);
      return this.#apply(key, pending, req.confirmed);
    }
    if (req.approved) return { ok: false, summary: "", error: "The prepared changes are no longer available. Use /task retry confirm to prepare them again." };
    if (req.targets.length === 0) return { ok: false, summary: "", error: "This step does not say which files it changes, so no changes were prepared." };
    if (req.targets.length > MAX_TARGETS) return { ok: false, summary: "", error: `This step lists more than ${MAX_TARGETS} files.` };

    const { fs } = this.#d;
    const files: { path: string; content: string | null; note?: string }[] = [];
    for (const t of req.targets) {
      const rel = fs.validator.lexical(t);
      try {
        const r = await fs.readForModel(rel);
        files.push({ path: rel, content: r.content });
      } catch (e) {
        if (e instanceof FsError && e.code === "not-found") files.push({ path: rel, content: null });
        else if (e instanceof FsError && ["sensitive", "outside-workspace", "symlink"].includes(e.code)) throw e;
        else files.push({ path: rel, content: "", note: `could not be read: ${e instanceof FsError ? e.message : "error"}` });
      }
    }

    let feedback: string | undefined;
    const attempts = 1 + Math.max(0, this.#d.repairs ?? 1);
    let lastError: FsError | null = null;
    for (let i = 0; i < attempts; i++) {
      const proposal = await this.#d.proposer(
        { request: req.request, step: { id: req.stepId, title: req.title, description: req.description, expectedResult: "", targets: req.targets }, priorResults: req.priorResults, files, ...(feedback ? { feedback } : {}) },
        signal,
      );
      if (proposal.status === "cancelled") return { ok: false, summary: "", error: "Cancelled." };
      if (proposal.status === "failed") return { ok: false, summary: "", error: proposal.message };
      if (!FileOperationsSchema.safeParse(proposal.operations).success) return { ok: false, summary: "", error: "The proposed file operations were not valid." };
      try {
        const set = await fs.plan(proposal.operations);
        this.#pending.set(key, set);
        const settings = this.#d.settings();
        const direct = settings.diffPreview === false && this.#d.approvalMode() === "auto-edit" && !set.needsDeleteConfirmation;
        if (direct) return this.#apply(key, set, false);
        return this.#reviewOutcome(set);
      } catch (err) {
        if (!(err instanceof FsError)) throw err;
        lastError = err;
        if (!REPAIRABLE.has(err.code)) break;
        feedback = `${err.message}${err.hint ? ` ${err.hint}` : ""}`;
      }
    }
    return failure(lastError);
  }

  #reviewOutcome(set: ChangeSet): ToolOutcome {
    return { ok: true, summary: "", review: { preview: renderChangePreview(set, { backups: this.#d.settings().backups }), needsConfirm: set.needsDeleteConfirmation } };
  }

  async #apply(key: string, set: ChangeSet, confirmed: boolean): Promise<ToolOutcome> {
    try {
      const res = await this.#d.fs.apply(set, UserApproval.grant(set.id, confirmed));
      return { ok: true, summary: describeApplied(set, res) };
    } catch (err) {
      return failure(err);
    } finally {
      this.#pending.delete(key);
    }
  }
}

/** Deterministic report of what really happened, built from the apply result (not from model text). */
export function describeApplied(set: ChangeSet, res: ApplyResult): string {
  const verb = { create: "created", edit: "edited", delete: "deleted", rename: "renamed", move: "moved" } as const;
  const lines = [`Applied ${res.applied.length} change${res.applied.length === 1 ? "" : "s"} (${summaryLine(set)}):`];
  for (const a of res.applied) {
    const detail = a.kind === "rename" || a.kind === "move" ? ` from ${a.from}` : a.kind === "create" ? ` (+${a.added})` : a.kind === "edit" ? ` (+${a.added} -${a.removed})` : ` (-${a.removed})`;
    lines.push(`- ${verb[a.kind]} ${a.path}${detail}`);
  }
  lines.push(res.backup ? `Backup of the originals: ${res.backup.id} (undo with /restore ${res.backup.id}).` : "Backups are turned off: the originals were not saved.");
  lines.push("No commands were run.");
  return lines.join("\n");
}
