import type { ApprovalMode, FilesystemSettings } from "../config/schema";
import { FsError } from "./filesystem-errors";

export type FsCategory = "read_file" | "search_files" | "create_file" | "edit_file" | "delete_file" | "rename_file" | "move_file";

export const WRITE_CATEGORIES: readonly FsCategory[] = ["create_file", "edit_file", "delete_file", "rename_file", "move_file"];

export type FsDecision = { status: "allow" } | { status: "ask" } | { status: "deny"; reason: string };

const SETTING: Record<FsCategory, keyof FilesystemSettings["permissions"]> = {
  read_file: "read",
  search_files: "search",
  create_file: "create",
  edit_file: "edit",
  delete_file: "delete",
  rename_file: "rename",
  move_file: "move",
};

/**
 * Read permissions and write permissions are separate. Reads follow `filesystem.permissions`; every
 * write is "ask" at best (an explicit user approval is always needed) and "deny" when the user's
 * approvalMode is read-only or the category is switched off.
 */
export class FsPermissions {
  readonly #settings: () => FilesystemSettings;
  readonly #mode: () => ApprovalMode;

  constructor(settings: () => FilesystemSettings, mode: () => ApprovalMode) {
    this.#settings = settings;
    this.#mode = mode;
  }

  decide(category: FsCategory): FsDecision {
    const configured = this.#settings().permissions[SETTING[category]];
    if (configured === "deny") return { status: "deny", reason: `${category} is turned off (filesystem.permissions.${SETTING[category]} = deny)` };
    if (WRITE_CATEGORIES.includes(category)) {
      if (this.#mode() === "read-only") return { status: "deny", reason: `${category} is not allowed because approvalMode is read-only` };
      return { status: "ask" };
    }
    return { status: "allow" };
  }

  require(category: FsCategory): void {
    const d = this.decide(category);
    if (d.status === "deny") throw new FsError("denied", `Permission denied: ${d.reason}.`, "Change it with zg config set, if you want to allow it.");
  }

  /** True when this setup may change files at all (used to advertise the capability). */
  canWrite(): boolean {
    return WRITE_CATEGORIES.some((c) => this.decide(c).status !== "deny");
  }
  canRead(): boolean {
    return this.decide("read_file").status === "allow";
  }
}

/**
 * Proof that the USER approved a specific change set. Nothing in the model output path can create one:
 * it is only constructed by the agent gateway from the approval flag that the `/task approve-step`
 * command sets. The change applier refuses to run without it.
 */
export class UserApproval {
  readonly changeSetId: string;
  readonly confirmedDeletion: boolean;
  private constructor(changeSetId: string, confirmedDeletion: boolean) {
    this.changeSetId = changeSetId;
    this.confirmedDeletion = confirmedDeletion;
  }
  static grant(changeSetId: string, confirmedDeletion: boolean): UserApproval {
    return new UserApproval(changeSetId, confirmedDeletion);
  }
}
