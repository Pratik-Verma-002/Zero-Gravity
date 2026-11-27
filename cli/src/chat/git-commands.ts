import { GitApproval } from "../git/git-approval";
import { describeGitError, GitError } from "../git/git-errors";
import type { DiffTarget } from "../git/git-diff";
import { operationPreview } from "../git/git-preview";
import { safeText } from "../git/git-text";
import { parseRange } from "../git/git-validation";
import type { GitController } from "./git-session";
import { outcomeBlocks } from "./agent-commands";
import type { OutputBlock } from "./output";
import type { CommandOutcome, SlashCommand, SlashContext } from "./slash-commands";

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });
const view = (v: Extract<OutputBlock, { kind: "git-view" }>["view"]): OutputBlock => ({ kind: "git-view", view: v });
const text = (title: string, lines: readonly string[], footer?: string): OutputBlock => view({ type: "text", title, lines, ...(footer ? { footer } : {}) });

const HELP = [
  "Looking (read-only, always safe):",
  "  /git status                 Branch, modified, staged and untracked files",
  "  /git diff [file...]         Working tree changes (not yet staged)",
  "  /git diff staged [file...]  Changes that would go into the next commit",
  "  /git diff <a>..<b>          Compare two branches or commits",
  "  /git diff commit <rev>      The changes of one commit",
  "  /git branches               Local and known remote-tracking branches",
  "  /git log [n | file]         Recent commits",
  "  /git show <commit>          One commit with its changes",
  "  /git remotes                Configured remotes (credentials hidden)",
  "  /git conflicts [explain]    Merge conflicts (explain asks the AI)",
  "  /git review                 Who changed what; what looks unexpected",
  "  /git restore <file...>      Preview what discarding would lose (changes nothing)",
  "",
  "Changing (always shown first; nothing happens until /git approve):",
  "  /git stage <file...>        Stage the named files (never everything)",
  "  /git unstage <file...>      Take files out of the next commit",
  "  /git commit [message]       Commit what is staged (AI suggests a message)",
  "  /git branch <name>          Create a branch and switch to it",
  "  /git switch <name>          Switch branch (refused with uncommitted changes)",
  "  /git approve | reject       Do, or drop, the change that is waiting",
  "",
  "/git conflicts resolve <file>  proposes a resolution as a task you review.",
  "zg never pushes, pulls, force-pushes, resets, cleans or amends.",
];

/** Splits arguments, honouring "double" and 'single' quotes so file names with spaces work. */
export function splitArgs(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of input) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (cur !== "" || started) out.push(cur);
      cur = "";
      started = false;
    } else cur += ch;
  }
  if (cur !== "" || started) out.push(cur);
  return out;
}

function need(ctx: SlashContext): GitController | OutputBlock {
  if (ctx.git) return ctx.git;
  return notice("warn", ctx.workspace ? `Git is off: ${ctx.workspace.problem ?? "no project folder"}` : "Git is not set up in this session (no project folder).");
}

function fail(err: unknown): CommandOutcome {
  if (err instanceof GitError) {
    const soft = ["not-a-repo", "denied", "nothing-to-do", "dirty-tree", "stale", "disabled", "invalid-argument", "exists", "not-found", "conflicts", "protected-path", "unborn", "bare-repo", "busy"].includes(err.code);
    return { blocks: [notice(soft ? "warn" : "error", describeGitError(err))] };
  }
  return { blocks: [notice("error", "The Git command could not be completed.")] };
}

function opBlocks(g: GitController, op: ReturnType<GitController["hold"]>): OutputBlock[] {
  return [{ kind: "git-operation", preview: operationPreview(op), manual: true }];
  void g;
}

function diffTarget(args: string[]): DiffTarget {
  const [first = "", ...rest] = args;
  const word = first.toLowerCase();
  if (word === "staged" || word === "--staged" || word === "cached" || word === "--cached") return { kind: "staged", paths: rest };
  if (word === "commit") {
    if (rest.length === 0) throw new GitError("invalid-argument", "Which commit? Use /git diff commit <rev>, for example /git diff commit HEAD~1");
    return { kind: "commit", rev: rest[0] as string, paths: rest.slice(1) };
  }
  if (first !== "" && first.includes("..") && !first.includes("/..") && !first.startsWith("..")) {
    if (!parseRange(first)) throw new GitError("invalid-argument", `"${safeText(first)}" is not a usable comparison.`, "Use <branch>..<branch> or <branch>...<branch>.");
    return { kind: "compare", range: first, paths: rest };
  }
  return { kind: "working", paths: args };
}

async function approve(g: GitController, ctx: SlashContext): Promise<CommandOutcome> {
  const op = g.pending;
  if (!op) return { blocks: [notice("warn", "No Git change is waiting for approval. Prepare one with /git stage, /git unstage, /git commit, /git branch or /git switch.")] };
  g.pending = null; // one approval, one change
  try {
    const res = await g.manager.apply(op, GitApproval.grant(op.id), ctx.signal);
    return { blocks: [{ kind: "git-result", title: op.kind === "commit" ? "COMMIT CREATED" : "GIT CHANGE DONE", lines: res.lines }] };
  } catch (e) {
    return fail(e);
  }
}

async function conflictFiles(g: GitController, ctx: SlashContext, only?: string): Promise<{ path: string; text: string }[]> {
  const { report } = await g.manager.conflicts();
  return report.files
    .filter((f) => (only ? f.path === only : true))
    .filter((f) => f.regions.length > 0)
    .map((f) => ({
      path: f.path,
      text: f.regions.map((r) => `Lines ${r.startLine}-${r.endLine}\n<<< ours (${r.oursLabel})\n${r.ours.join("\n")}\n${r.base ? `||| base\n${r.base.join("\n")}\n` : ""}=== \n${r.theirs.join("\n")}\n>>> theirs (${r.theirsLabel})`).join("\n\n"),
    }))
    .filter(() => ctx !== null);
}

export const gitCommands: readonly SlashCommand[] = [
  {
    name: "git",
    summary: "Git status, diffs, review, staging and commits: /git help",
    run: async (args, ctx) => {
      const tokens = splitArgs(args);
      const name = (tokens[0] ?? "help").toLowerCase();
      const rest = tokens.slice(1);
      if (name === "help" || name === "") return { blocks: [text("GIT COMMANDS", HELP)] };
      const g = need(ctx);
      if (!("manager" in g)) return { blocks: [g] };
      const m = g.manager;
      try {
        switch (name) {
          case "status":
            return { blocks: [view({ type: "status", status: await m.status() })] };
          case "diff":
            return { blocks: [view({ type: "diff", diff: await m.diff(diffTarget(rest)) })] };
          case "branches":
          case "branch-list":
            return { blocks: [view({ type: "branches", branches: await m.branches(true) })] };
          case "log": {
            const n = rest[0] !== undefined && /^\d+$/.test(rest[0]) ? Number(rest[0]) : undefined;
            const path = n === undefined ? rest[0] : rest[1];
            const r = await m.log({ ...(n !== undefined ? { limit: n } : {}), ...(path ? { path } : {}) });
            return { blocks: [view({ type: "log", commits: r.commits, limit: r.limit })] };
          }
          case "show": {
            if (rest.length === 0) return { blocks: [notice("warn", "Which commit? Use /git show <commit>, for example /git show HEAD~1")] };
            const c = await m.commit(rest[0] as string);
            const d = await m.diff({ kind: "commit", rev: rest[0] as string });
            return { blocks: [view({ type: "commit", commit: c }), view({ type: "diff", diff: d })] };
          }
          case "remotes":
          case "remote":
            return { blocks: [view({ type: "remotes", remotes: await m.remotes() })] };
          case "conflicts": {
            const sub = (rest[0] ?? "").toLowerCase();
            if (sub === "" || sub === "show") {
              const c = await m.conflicts();
              return { blocks: [view({ type: "conflicts", status: c.status, report: c.report })] };
            }
            if (sub === "explain") {
              if (!g.explainer || ctx.chat.backend === null) return { blocks: [notice("info", "No AI provider is connected, so the conflict cannot be explained. /git conflicts shows the conflicting lines.")] };
              const files = await conflictFiles(g, ctx);
              if (files.length === 0) return { blocks: [notice("info", "There are no conflict regions to explain. /git conflicts shows the current state.")] };
              const res = await g.explainer({ files: files.slice(0, 5) }, ctx.signal);
              if (res.status !== "ok") return { blocks: [notice("warn", res.status === "failed" ? res.message : "Cancelled.")] };
              return { blocks: [text("GIT CONFLICT EXPLAINED", res.explanation.split("\n"), "Written by the AI from the conflicting lines. Nothing was changed; check it against the code.")] };
            }
            if (sub === "resolve") {
              const file = rest[1];
              if (!file) return { blocks: [notice("warn", "Which file? Use /git conflicts resolve <file>. See /git conflicts for the list.")] };
              const c = await m.conflicts();
              const hit = c.status.conflicted.find((e) => e.path === file.replace(/\\/g, "/").replace(/^\.\//, ""));
              if (!hit) return { blocks: [notice("warn", `${safeText(file)} is not one of the conflicted files. See /git conflicts.`)] };
              if (ctx.chat.backend === null) return { blocks: [notice("info", "No AI provider is connected, so a resolution cannot be proposed. Resolve the markers by hand and stage the file with /git stage.")] };
              const request = `Resolve the merge conflict in ${hit.path}. Read the file, then edit ONLY that file so every conflict marker (<<<<<<<, =======, >>>>>>>) is removed and the result keeps the intent of both sides where they can coexist; where they cannot, keep the side that matches the rest of the code and say which. Do not stage or commit anything.`;
              const task = await ctx.agent.startTask(request, ctx.signal);
              return { blocks: [notice("info", "A resolution is being planned as an ordinary task: you review the plan, then the exact diff, and nothing changes until you approve each."), ...outcomeBlocks(ctx, task)] };
            }
            return { blocks: [notice("warn", "Use /git conflicts, /git conflicts explain, or /git conflicts resolve <file>.")] };
          }
          case "review":
            return { blocks: [view({ type: "review", review: await m.review() })] };
          case "restore":
          case "discard":
            return { blocks: [view({ type: "restore", preview: await m.restorePreview(rest) })] };
          case "stage":
          case "add":
            return { blocks: opBlocks(g, g.hold(await m.prepareStage(rest))) };
          case "unstage":
            return { blocks: opBlocks(g, g.hold(await m.prepareUnstage(rest))) };
          case "commit": {
            let message = args.trim().slice(tokens[0]?.length ?? 0).trim();
            if (message.length >= 2 && (message[0] === '"' || message[0] === "'") && message.endsWith(message[0] as string)) message = message.slice(1, -1).trim();
            if (message !== "") return { blocks: opBlocks(g, g.hold(await m.prepareCommit(message))) };
            if (ctx.chat.backend === null) return { blocks: [notice("info", "Give a message: /git commit <message>. (No AI provider is connected to suggest one.)")] };
            const s = await m.suggestMessage(ctx.signal);
            const op = g.hold(await m.prepareCommit(s.message.full));
            return { blocks: [notice("info", "This message was suggested by the AI from your staged diff. To use your own wording: /git commit <message>."), ...opBlocks(g, op)] };
          }
          case "branch":
          case "checkout-new": {
            if (rest.length !== 1) return { blocks: [notice("warn", "Which name? Use /git branch <name>, for example /git branch feature/login. (/git branches lists them.)")] };
            return { blocks: opBlocks(g, g.hold(await m.prepareBranchCreate(rest[0] as string))) };
          }
          case "switch": {
            if (rest.length !== 1) return { blocks: [notice("warn", "Which branch? Use /git switch <name>. (/git branches lists them.)")] };
            return { blocks: opBlocks(g, g.hold(await m.prepareSwitch(rest[0] as string))) };
          }
          case "approve":
            if (rest.length > 0 && rest[0]?.toLowerCase() !== "confirm") return { blocks: [notice("warn", "Use /git approve (no extra words are needed).")] };
            return approve(g, ctx);
          case "reject":
          case "cancel":
            return { blocks: [g.discard() ? notice("info", "Rejected. Nothing was changed.") : notice("info", "No Git change was waiting.")] };
          default:
            return { blocks: [notice("warn", `Unknown /git option "${safeText(name)}". /git help lists them.`)] };
        }
      } catch (e) {
        return fail(e);
      }
    },
  },
];
