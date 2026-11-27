import { GitError, explainGitFailure } from "./git-errors";
import type { GitRunner } from "./git-runner";
import { clip, safeText } from "./git-text";
import type { GitOperation, OpContext } from "./git-operation";
import type { BranchInfo } from "./git-types";
import { validateBranchName } from "./git-validation";

// Fields are separated by a TAB (ref names cannot contain one); the free-text subject comes last.
const FMT = "--format=%(HEAD)\t%(refname:short)\t%(upstream:short)\t%(objectname:short)\t%(contents:subject)";

export function parseBranches(stdout: string, remote: boolean): BranchInfo[] {
  const out: BranchInfo[] = [];
  for (const line of stdout.split("\n")) {
    if (line === "") continue;
    const [head = "", name = "", upstream = "", short = "", ...subjectParts] = line.split("\t");
    const subject = subjectParts.join(" ");
    if (name === "" || name.startsWith("(") || (remote && name.endsWith("/HEAD"))) continue;
    out.push({ name: safeText(name), current: head === "*", remote, upstream: upstream === "" ? null : safeText(upstream), shortHash: short, subject: clip(safeText(subject), 120) });
  }
  return out;
}

/** Local branches, and remote-tracking branches that are already known locally (no network access). */
export async function readBranches(runner: GitRunner, includeRemote: boolean): Promise<BranchInfo[]> {
  const local = await runner.read(["branch", "--list", "--no-color", FMT], { purpose: "List local branches", maxBytes: 500_000 });
  if (!local.ok) {
    const e = explainGitFailure(local.stderr, "Git could not list branches.");
    throw new GitError("failed", e.message, e.hint);
  }
  const branches = parseBranches(local.stdout, false);
  if (includeRemote) {
    const remote = await runner.read(["branch", "--list", "-r", "--no-color", FMT], { purpose: "List remote-tracking branches", maxBytes: 500_000 });
    if (remote.ok) branches.push(...parseBranches(remote.stdout, true));
  }
  return branches;
}

// ---- changes (approved) ----

async function changedTracked(ctx: OpContext): Promise<{ tracked: number; total: number; conflicted: number; oid: string | null; branch: string | null; names: string[] }> {
  const s = await ctx.status();
  const tracked = s.entries.filter((e) => e.kind !== "untracked");
  return { tracked: tracked.length, total: s.entries.length, conflicted: s.conflicted.length, oid: s.repo.headOid, branch: s.repo.branch, names: tracked.slice(0, 10).map((e) => safeText(e.path)) };
}

export async function planBranchCreate(ctx: OpContext, rawName: string): Promise<GitOperation> {
  ctx.permissions.require("branch");
  const name = validateBranchName(rawName);
  const branches = await readBranches(ctx.runner, false);
  if (branches.some((b) => b.name === name)) throw new GitError("exists", `A branch named ${safeText(name)} already exists.`, "Choose another name, or switch to it with /git switch.");
  const st = await changedTracked(ctx);
  if (st.conflicted > 0) throw new GitError("conflicts", "There are unresolved merge conflicts; finish the merge first.");
  const prepared = await ctx.runner.prepareWrite("switch-create", ["switch", "-c", name], "Create and switch to the branch you approved", "Creates a new branch at the current commit and switches to it; your uncommitted changes come with you unchanged");
  const lines = [`New branch: ${safeText(name)}`, `Starts from: ${st.branch ? safeText(st.branch) : "the current commit (detached HEAD)"}${st.oid ? ` (${st.oid.slice(0, 7)})` : ""}`];
  const warnings = st.total > 0 ? [`${st.total} uncommitted change(s) stay in your working tree and move with you to the new branch.`] : [];
  return {
    id: ctx.newId(),
    kind: "branch-create",
    title: `Create branch ${name}`,
    lines,
    warnings,
    command: prepared.display,
    prepared,
    createdAt: Date.now(),
    guard: async () => {
      const now = await ctx.status();
      if (now.repo.headOid !== st.oid || (await readBranches(ctx.runner, false)).some((b) => b.name === name)) throw new GitError("stale", "The repository changed since you reviewed this, so no branch was created.");
    },
    describeResult: async (out) => {
      if (!out.ok) {
        const e = explainGitFailure(out.stderr, "Git could not create the branch.");
        throw new GitError("failed", e.message, e.hint);
      }
      return [`Created and switched to ${safeText(name)}. Nothing was pushed.`];
    },
  };
}

/** Switch to an existing local branch. Refuses while tracked files have uncommitted changes. Never forces. */
export async function planSwitch(ctx: OpContext, rawName: string): Promise<GitOperation> {
  ctx.permissions.require("branch");
  const name = validateBranchName(rawName);
  const branches = await readBranches(ctx.runner, false);
  const target = branches.find((b) => b.name === name);
  if (!target) throw new GitError("not-found", `There is no local branch named ${safeText(name)}.`, "Use /git branches to see them. zg does not create branches from remote ones automatically.");
  if (target.current) throw new GitError("nothing-to-do", `You are already on ${safeText(name)}.`);
  const st = await changedTracked(ctx);
  if (st.conflicted > 0) throw new GitError("conflicts", "There are unresolved merge conflicts; finish the merge first.");
  if (st.tracked > 0) {
    throw new GitError(
      "dirty-tree",
      `You have uncommitted changes to ${st.tracked} tracked file(s) (${st.names.join(", ")}${st.tracked > st.names.length ? ", ..." : ""}), so switching branches could lose or mix up your work.`,
      "Commit them (/git review), or stash or discard them yourself first. zg never forces a switch.",
    );
  }
  const prepared = await ctx.runner.prepareWrite("switch", ["switch", name], "Switch to the branch you approved", "Moves HEAD and the working tree to that branch; no files with changes are overwritten");
  return {
    id: ctx.newId(),
    kind: "branch-switch",
    title: `Switch to ${name}`,
    lines: [`From: ${st.branch ? safeText(st.branch) : "detached HEAD"}`, `To:   ${safeText(name)} (${target.shortHash})`, "Your working tree has no uncommitted changes to tracked files."],
    warnings: st.total > 0 ? [`${st.total} untracked file(s) stay where they are (Git stops the switch if one would be overwritten).`] : [],
    command: prepared.display,
    prepared,
    createdAt: Date.now(),
    guard: async () => {
      const now = await changedTracked(ctx);
      if (now.tracked > 0 || now.oid !== st.oid) throw new GitError("stale", "The repository changed since you reviewed this, so the branch was not switched.");
    },
    describeResult: async (out) => {
      if (!out.ok) {
        const e = explainGitFailure(out.stderr, "Git could not switch branches.");
        throw new GitError("failed", e.message, e.hint);
      }
      return [`Switched to ${safeText(name)}.`];
    },
  };
}
