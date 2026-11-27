import type { ApprovalMode, GitSettings } from "../config/schema";
import { GitError } from "./git-errors";

export type GitAction = "read" | "stage" | "commit" | "branch";

/**
 * Git permissions are a thin layer over the existing settings: `git.*` can only switch an area off, and the
 * user's approval mode still decides whether anything may change. Reading is allowed in every mode.
 * Whether an approval is needed is not a setting: every change is previewed and approved, always.
 */
export class GitPermissions {
  readonly #settings: () => GitSettings;
  readonly #mode: () => ApprovalMode;

  constructor(settings: () => GitSettings, approvalMode: () => ApprovalMode) {
    this.#settings = settings;
    this.#mode = approvalMode;
  }

  /** Why the action is not allowed right now, or null. */
  why(action: GitAction): string | null {
    const s = this.#settings();
    if (s.permission === "deny") return "Git integration is turned off (git.permission is deny).";
    if (action === "read") return null;
    if (this.#mode() === "read-only") return "Your approval mode is read-only, which does not allow changing the repository.";
    const key = action === "stage" ? "staging" : action === "commit" ? "commit" : "branches";
    if (s[key] === "deny") return `${action === "stage" ? "Staging" : action === "commit" ? "Committing" : "Changing branches"} is turned off (git.${key} is deny).`;
    return null;
  }

  require(action: GitAction): void {
    const why = this.why(action);
    if (why) throw new GitError("denied", why);
  }
}
