export type GitErrorCode =
  | "disabled"
  | "not-installed"
  | "unsupported-git"
  | "not-a-repo"
  | "bare-repo"
  | "invalid-repo"
  | "no-workspace"
  | "invalid-argument"
  | "outside-repo"
  | "protected-path"
  | "nothing-to-do"
  | "denied"
  | "not-approved"
  | "stale"
  | "blocked"
  | "dirty-tree"
  | "conflicts"
  | "unborn"
  | "exists"
  | "not-found"
  | "failed"
  | "busy";

/** A user-safe Git failure. Messages never contain credentials, environment values or raw command output. */
export class GitError extends Error {
  readonly code: GitErrorCode;
  readonly hint: string | undefined;
  constructor(code: GitErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "GitError";
    this.code = code;
    this.hint = hint;
  }
}

export function describeGitError(err: unknown): string {
  if (err instanceof GitError) return err.hint ? `${err.message} ${err.hint}` : err.message;
  return "The Git operation could not be completed.";
}

const KNOWN: readonly { test: RegExp; message: string; hint: string }[] = [
  { test: /not a git repository/i, message: "This folder is not inside a Git repository.", hint: "Run `git init` yourself if you want one; zg never creates repositories." },
  { test: /dubious ownership|safe\.directory/i, message: "Git refuses to work here because the folder is owned by another user.", hint: "If you trust it, add it with `git config --global --add safe.directory <folder>` yourself." },
  { test: /please tell me who you are|unable to auto-detect email|empty ident name/i, message: "Git does not know who you are, so it cannot create a commit.", hint: "Set user.name and user.email with `git config` (zg never changes your Git identity)." },
  { test: /index\.lock|unable to create .*\.lock|another git process/i, message: "Another Git process is using this repository (a lock file exists).", hint: "Wait for it to finish. If none is running, remove the stale lock file yourself." },
  { test: /nothing to commit|no changes added to commit/i, message: "There is nothing staged to commit.", hint: "Stage files first." },
  { test: /pathspec .* did not match/i, message: "Git does not know that file.", hint: "Check the path with /git status." },
  { test: /would be overwritten|local changes .* would be overwritten|your local changes/i, message: "Switching would overwrite your uncommitted changes.", hint: "Commit or stash them yourself first; zg never forces a switch." },
  { test: /already exists/i, message: "That branch already exists.", hint: "Choose another name." },
  { test: /not a valid (object|branch|ref)|unknown revision|bad revision|invalid reference|ambiguous argument/i, message: "Git does not recognise that branch, commit or revision.", hint: "Check the name with /git branches or /git log." },
  { test: /merge conflict|unmerged|fix conflicts|you have unmerged paths/i, message: "The repository has unresolved merge conflicts.", hint: "Use /git conflicts to inspect them." },
  { test: /gpg failed|failed to sign|signing failed|pinentry/i, message: "Git could not sign the commit (commit signing is turned on in your Git configuration).", hint: "Zero Gravity cannot enter a passphrase. Commit this one yourself, or turn off commit.gpgsign for this repository." },
  { test: /hook|pre-commit/i, message: "A Git hook stopped the operation.", hint: "Hooks are disabled in commands run by zg, so this came from Git itself; run the commit yourself to see the hook output." },
  { test: /permission denied|read-only file system|operation not permitted/i, message: "The system refused access to part of the repository.", hint: "Check file permissions." },
  { test: /detected dubious|fatal: unable to read tree|bad object|corrupt|loose object .* is corrupt/i, message: "The repository looks damaged.", hint: "Run `git fsck` yourself to check it." },
];

/** Turn Git's own error text into a short, plain explanation. Raw text is never shown. */
export function explainGitFailure(stderr: string, fallback = "Git reported an error."): { message: string; hint: string } {
  for (const k of KNOWN) if (k.test.test(stderr)) return { message: k.message, hint: k.hint };
  return { message: fallback, hint: "Run the same Git command yourself in a terminal to see the full message." };
}
