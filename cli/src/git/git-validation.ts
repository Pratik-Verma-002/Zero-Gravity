import { sensitiveReason } from "../filesystem/sensitive-files";
import { GitError } from "./git-errors";

export const MAX_PATHS = 100;
export const MAX_MESSAGE = 5_000;
export const SUBJECT_SOFT_LIMIT = 72;
export const SUBJECT_HARD_LIMIT = 200;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Branch names: a deliberately narrow subset of what Git allows (letters, digits, . _ - /). */
export function validateBranchName(input: string): string {
  const name = input.trim();
  const bad = (why: string): never => {
    throw new GitError("invalid-argument", `"${name.slice(0, 60)}" is not a usable branch name (${why}).`, "Use letters, digits, '.', '_', '-' and '/', for example feature/login.");
  };
  if (name === "" || name.length > 200) return bad("empty or too long");
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) return bad("unsupported characters");
  if (name.includes("..") || name.includes("//") || /\/\.|\.lock(\/|$)/.test(name)) return bad("contains '..', '//', a hidden part or '.lock'");
  if (/[/.]$/.test(name)) return bad("ends with '/' or '.'");
  if (/^(HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD)$/i.test(name) || /^-/.test(name)) return bad("reserved name");
  return name;
}

const REF_PART = "[A-Za-z0-9][A-Za-z0-9._/-]{0,199}";
const REV_SINGLE = new RegExp(`^(?:HEAD|[0-9a-fA-F]{4,64}|${REF_PART})(?:[~^][0-9]{0,3})*$`);

/** One revision: HEAD, a commit id, a branch/tag name, optionally with ~N or ^N. Never an option. */
export function validateRevision(input: string): string {
  const rev = input.trim();
  if (rev === "" || rev.startsWith("-") || rev.includes("..") || !REV_SINGLE.test(rev) || /\.lock(\/|$)/.test(rev)) {
    throw new GitError("invalid-argument", `"${rev.slice(0, 60)}" is not a usable branch, tag or commit.`, "Use a branch name, a commit id (at least 4 characters) or HEAD~1.");
  }
  return rev;
}

export interface Range {
  from: string;
  to: string;
  /** ".." compares the two ends; "..." compares from the common ancestor. */
  dots: ".." | "...";
}

/** "a..b" or "a...b". Returns null for a single revision. */
export function parseRange(input: string): Range | null {
  const m = /^([^.]+?)(\.\.\.?)([^.]+)$/.exec(input.trim());
  if (!m) return null;
  return { from: validateRevision(m[1] as string), to: validateRevision(m[3] as string), dots: m[2] as ".." | "..." };
}

/**
 * A file path inside the project folder, relative, with "/" separators. Rejects absolute paths, "..",
 * Git pathspec magic (":(...)", globs are taken literally because we set GIT_LITERAL_PATHSPECS), options,
 * control characters and anything inside .git.
 */
export function validateRelPath(input: string): string {
  let p = input.trim().replace(/\\/g, "/");
  const bad = (why: string): never => {
    throw new GitError("invalid-argument", `"${input.slice(0, 80)}" cannot be used as a file path (${why}).`, "Give a file path relative to your project folder, for example src/app.ts.");
  };
  if (p === "" || p.length > 500) return bad("empty or too long");
  if (CONTROL.test(p) || p.includes("\u0000")) return bad("contains control characters");
  if (/^([A-Za-z]:|\/|~)/.test(p)) return bad("absolute paths and ~ are not allowed");
  if (p.startsWith("-") || p.startsWith(":")) return bad("it looks like an option or a Git pathspec");
  p = p.replace(/^(\.\/)+/, "");
  const parts = p.split("/");
  if (parts.some((x) => x === ".." )) return bad("'..' would leave the project folder");
  if (parts.some((x) => x === "" || x === ".")) return bad("it is not a single file");
  if (parts.some((x) => x.toLowerCase() === ".git")) return bad("it is inside .git");
  return p;
}

/** Secret files are never staged, shown in diffs or sent to a model. Code-defined; not configurable. */
export function secretPathReason(rel: string): string | null {
  return sensitiveReason(rel.replace(/\\/g, "/"));
}

export interface ValidMessage {
  subject: string;
  body: string;
  full: string;
  warnings: string[];
}

export function validateCommitMessage(input: string): ValidMessage {
  const text = input.replace(/\r\n?/g, "\n").trim();
  const fail = (why: string, hint = "Write a short summary line, optionally followed by a blank line and details."): never => {
    throw new GitError("invalid-argument", `The commit message is not usable: ${why}.`, hint);
  };
  if (text === "") return fail("it is empty");
  if (text.length > MAX_MESSAGE) return fail(`it is longer than ${MAX_MESSAGE} characters`);
  if (CONTROL.test(text)) return fail("it contains control characters");
  const [first = "", ...rest] = text.split("\n");
  const subject = first.trim();
  if (subject === "") return fail("the first line is empty");
  if (subject.length > SUBJECT_HARD_LIMIT) return fail(`the first line is longer than ${SUBJECT_HARD_LIMIT} characters`);
  if (/^[/\\~.]/.test(subject)) return fail("it starts with '/', '~' or '.'", "Start the message with a letter, for example \"fix: ...\".");
  const body = rest.join("\n").replace(/^\n+/, "").trim();
  const warnings: string[] = [];
  if (subject.length > SUBJECT_SOFT_LIMIT) warnings.push(`The first line is ${subject.length} characters; ${SUBJECT_SOFT_LIMIT} or fewer is easier to read in Git tools.`);
  if (rest.length > 0 && (rest[0] ?? "").trim() !== "") warnings.push("A blank line was added after the first line.");
  return { subject, body, full: body === "" ? subject : `${subject}\n\n${body}`, warnings };
}

const FORBIDDEN_FLAGS = /^--?(c|C|exec-path|git-dir|work-tree|namespace|super-prefix|upload-pack|receive-pack|output|ext-diff|textconv|open-files-in-pager|paginate|p|P|force|f|hard|amend|all|a|no-verify|n|delete|d|D|move|m|M|copy|c|C|set-upstream-to|u|unset-upstream|edit-description|track|t|orphan|discard-changes|merge|force-create|B|detach)(=.*)?$/;

const READ_SUBCOMMANDS = new Set(["status", "diff", "log", "show", "rev-parse", "branch", "remote", "--version", "version"]);

/**
 * Defence in depth for the Git runner: the argument lists built by this module are checked once more
 * before anything is prepared. Reads may only be inspection commands; options that run helper programs,
 * move the repository or write files are refused.
 */
export function assertReadArgs(args: readonly string[]): void {
  const sub = args[0] ?? "";
  if (!READ_SUBCOMMANDS.has(sub)) throw new GitError("blocked", "That Git command is not a read-only inspection command.");
  if (sub === "branch" && !args.includes("--list")) throw new GitError("blocked", "Only listing branches is read-only.");
  if (sub === "remote" && !(args.length === 1 || (args.length === 2 && args[1] === "-v"))) throw new GitError("blocked", "Only listing remotes is read-only.");
  if (sub === "rev-parse") {
    const allowed = new Set(["--is-bare-repository", "--is-inside-work-tree", "--path-format=absolute", "--show-toplevel", "--show-prefix", "--git-dir", "--git-common-dir", "--absolute-git-dir", "--verify", "-q", "--abbrev-ref", "--short", "--"]);
    for (const a of args.slice(1)) if (a.startsWith("-") && !allowed.has(a)) throw new GitError("blocked", `The Git option ${a.split("=")[0]} is not allowed for inspection.`);
    return;
  }
  const afterDashDash = args.indexOf("--");
  for (let i = 1; i < args.length; i++) {
    if (afterDashDash >= 0 && i > afterDashDash) break;
    const a = args[i] as string;
    if (a.startsWith("-") && FORBIDDEN_FLAGS.test(a)) throw new GitError("blocked", `The Git option ${a.split("=")[0]} is not allowed for inspection.`);
  }
}

/** The only modifying Git operations zg can run, each with a fixed shape. */
export type WriteShape = "add" | "unstage" | "commit" | "switch-create" | "switch";

export function assertWriteArgs(shape: WriteShape, args: readonly string[]): void {
  const ok = (cond: boolean): void => {
    if (!cond) throw new GitError("blocked", "That Git operation is not one zg is allowed to run.");
  };
  switch (shape) {
    case "add":
      ok(args[0] === "add" && args[1] === "--" && args.length > 2 && args.length <= MAX_PATHS + 2);
      for (const p of args.slice(2)) validateRelPath(p);
      break;
    case "unstage":
      ok(args[0] === "restore" && args[1] === "--staged" && args[2] === "--" && args.length > 3 && args.length <= MAX_PATHS + 3);
      for (const p of args.slice(3)) validateRelPath(p);
      break;
    case "commit":
      ok(args[0] === "commit" && args[1] === "-m" && (args.length === 3 || (args.length === 5 && args[3] === "-m")));
      break;
    case "switch-create":
      ok(args.length === 3 && args[0] === "switch" && args[1] === "-c");
      validateBranchName(args[2] as string);
      break;
    case "switch":
      ok(args.length === 2 && args[0] === "switch");
      validateBranchName(args[1] as string);
      break;
  }
}
