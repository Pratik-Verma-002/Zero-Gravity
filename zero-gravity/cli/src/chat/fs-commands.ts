import { indexSearch } from "./adv-commands";
import { FsError } from "../filesystem/filesystem-errors";
import type { FilesystemManager } from "../filesystem/filesystem-manager";
import type { SearchMode } from "../filesystem/file-search";
import type { OutputBlock } from "./output";
import type { CommandOutcome, SlashCommand, SlashContext } from "./slash-commands";

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });
const view = (title: string, lines: string[], opts: { diff?: boolean; footer?: string } = {}): OutputBlock => ({ kind: "fs-view", title, lines, diff: opts.diff === true, ...(opts.footer ? { footer: opts.footer } : {}) });

export type ReadArgs = { ok: true; path: string; range?: { start: number; end: number }; allowSensitive: boolean } | { ok: false; error: string };

/** `/read <path> [start-end | start] [allow]` (paths may be quoted to contain spaces). */
export function parseReadArgs(args: string): ReadArgs {
  const tokens = splitArgs(args);
  if (tokens.length === 0) return { ok: false, error: "Which file? Use /read <path> [first-last]." };
  let allow = false;
  let range: { start: number; end: number } | undefined;
  const rest = tokens.slice(1);
  for (const t of rest) {
    if (t.toLowerCase() === "allow") {
      allow = true;
      continue;
    }
    const m = /^(\d+)(?:-(\d+))?$/.exec(t);
    if (!m || range) return { ok: false, error: `Unexpected "${t}". Use /read <path> [first-last] [allow].` };
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : start + 119;
    if (start < 1 || end < start) return { ok: false, error: "The line range must be like 10-40 (first line 1 or more, last not before first)." };
    range = { start, end };
  }
  return { ok: true, path: tokens[0] as string, ...(range ? { range } : {}), allowSensitive: allow };
}

export type SearchArgs = { ok: true; mode: SearchMode; query: string; caseSensitive: boolean } | { ok: false; error: string };

/** `/search [name|ext|text] <query> [--case]` */
export function parseSearchArgs(args: string): SearchArgs {
  let rest = args.trim();
  let caseSensitive = false;
  if (/(^|\s)--case(\s|$)/.test(rest)) {
    caseSensitive = true;
    rest = rest.replace(/(^|\s)--case(?=\s|$)/, " ").trim();
  }
  let mode: SearchMode = "text";
  const m = /^(name|ext|text)\s+([\s\S]+)$/i.exec(rest);
  if (m) {
    mode = (m[1] as string).toLowerCase() as SearchMode;
    rest = (m[2] as string).trim();
  }
  if (rest === "") return { ok: false, error: "Search for what? Use /search <text>, /search name <file name> or /search ext <.ext> (add --case for case-sensitive)." };
  return { ok: true, mode, query: rest, caseSensitive };
}

export function splitArgs(args: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(args); m; m = re.exec(args)) out.push((m[1] ?? m[2] ?? m[3]) as string);
  return out;
}

function needFs(ctx: SlashContext): FilesystemManager | OutputBlock {
  const m = ctx.workspace?.manager;
  if (m) return m;
  return notice("warn", ctx.workspace ? `File access is off: ${ctx.workspace.problem ?? "no project folder"}` : "File access is not set up in this session.");
}

function fail(err: unknown): CommandOutcome {
  if (err instanceof FsError) return { blocks: [notice("error", `${err.message}${err.hint ? ` ${err.hint}` : ""}`)] };
  return { blocks: [notice("error", "The file operation failed unexpectedly.")] };
}

export const fsCommands: readonly SlashCommand[] = [
  {
    name: "project",
    summary: "Show the project folder zg may work in",
    run: async (_a, ctx) => {
      const ws = ctx.workspace;
      if (!ws?.manager) return { blocks: [notice("warn", ws ? `File access is off: ${ws.problem ?? "no project folder"}` : "File access is not set up in this session.")] };
      const info = await ws.manager.project();
      const perms = ws.manager.permissions;
      const lines = [
        `Root:        ${info.root}`,
        `How chosen:  ${ws.explicit ? "filesystem.projectRoot" : ws.detected ? "nearest project folder above where zg started" : "the folder zg started in"}`,
        `Type:        ${info.recognized ? info.types.join(", ") || "Git repository" : "not a recognised project (no package.json, pyproject.toml, Cargo.toml, ...)"}`,
        `Source dirs: ${info.sourceDirs.join(", ") || "none found"}`,
        `Config:      ${info.configFiles.join(", ") || "none found"}`,
        `Git repo:    ${info.isGitRepo ? "yes" : "no"}`,
        `Read/search: ${perms.canRead() ? "allowed" : "off"}`,
        `Changes:     ${perms.canWrite() ? `allowed after your approval of each diff (approval mode: ${ctx.settings.approvalMode})` : "off"}`,
        `Backups:     ${ctx.settings.filesystem.backups ? `on (${ws.manager.backups.location})` : "off"}`,
      ];
      return { blocks: [view("PROJECT", lines, { footer: "zg only works inside this folder. Protected files (.env, keys, credentials) are never read by the agent." })] };
    },
  },
  {
    name: "tree",
    summary: "Show the project's files: /tree [folder]",
    run: async (args, ctx) => {
      const m = needFs(ctx);
      if (!("permissions" in m)) return { blocks: [m] };
      try {
        const folder = splitArgs(args)[0];
        const t = await m.tree({ unicode: ctx.terminal.unicode, ...(folder ? { under: folder } : {}) });
        return { blocks: [view("PROJECT TREE", t.lines, { footer: t.truncated ? "The listing was cut short. Use /tree <folder> to look inside one folder. Ignored folders (.git, node_modules, build output, .gitignore) are not shown." : "Ignored folders (.git, node_modules, build output, .gitignore) are not shown." })] };
      } catch (e) {
        return fail(e);
      }
    },
  },
  {
    name: "read",
    summary: "Show a file with line numbers: /read <path> [first-last]",
    run: async (args, ctx) => {
      const m = needFs(ctx);
      if (!("permissions" in m)) return { blocks: [m] };
      const p = parseReadArgs(args);
      if (!p.ok) return { blocks: [notice("warn", p.error)] };
      try {
        const r = await m.read(p.path, { ...(p.range ? { range: p.range } : {}), allowSensitive: p.allowSensitive });
        const lines = r.content === "" ? ["(empty file)"] : r.content.split("\n");
        const where = r.totalLines === null ? `lines ${r.startLine}-${r.endLine}` : `${r.totalLines} line${r.totalLines === 1 ? "" : "s"}${p.range ? `, showing ${r.startLine}-${r.endLine}` : ""}`;
        return { blocks: [view(`FILE  ${r.path}`, lines, { footer: `${where}. ${r.size.toLocaleString("en-US")} bytes.${p.allowSensitive ? " Read with your explicit permission; nothing was sent to the AI." : ""}` })] };
      } catch (e) {
        return fail(e);
      }
    },
  },
  {
    name: "search",
    summary: "Search text or file names: /search [name|ext] <query> [--case]  |  /search --symbol <name>  |  /search --index <words>",
    run: async (args, ctx) => {
      const viaIndex = indexSearch(args, ctx);
      if (viaIndex) return viaIndex;
      const m = needFs(ctx);
      if (!("permissions" in m)) return { blocks: [m] };
      const p = parseSearchArgs(args);
      if (!p.ok) return { blocks: [notice("warn", p.error)] };
      try {
        const r = await m.search(p.query, { mode: p.mode, caseSensitive: p.caseSensitive });
        const lines = r.matches.length === 0 ? ["No matches."] : r.matches.map((x) => (x.line ? `${x.path}:${x.line}  ${x.text ?? ""}` : x.path));
        const skipped = [r.skipped.binary ? `${r.skipped.binary} binary` : "", r.skipped.tooLarge ? `${r.skipped.tooLarge} too large` : "", r.skipped.protected ? `${r.skipped.protected} protected` : ""].filter(Boolean).join(", ");
        return { blocks: [view(`SEARCH  ${p.mode}: ${p.query}`, lines, { footer: `${r.matches.length} match${r.matches.length === 1 ? "" : "es"} in ${r.filesScanned} files${r.truncated ? " (stopped at the limit)" : ""}${skipped ? `; skipped ${skipped}` : ""}.` })] };
      } catch (e) {
        return fail(e);
      }
    },
  },
  {
    name: "backups",
    summary: "List backups of files changed by zg",
    run: async (_a, ctx) => {
      const m = needFs(ctx);
      if (!("permissions" in m)) return { blocks: [m] };
      const list = await m.backups.list(20);
      if (list.length === 0) return { blocks: [notice("info", "There are no backups for this project yet.")] };
      const lines = list.flatMap((b) => [`${b.id}  ${b.status}  ${b.createdAt.replace("T", " ").slice(0, 19)}`, ...b.files.slice(0, 6).map((f) => `    ${f}`), ...(b.files.length > 6 ? [`    ... and ${b.files.length - 6} more`] : [])]);
      return { blocks: [view("BACKUPS", lines, { footer: "Undo an operation with /restore <id>. Backup contents are never shown." })] };
    },
  },
  {
    name: "restore",
    summary: "Undo an applied change: /restore <id> [confirm]",
    run: async (args, ctx) => {
      const m = needFs(ctx);
      if (!("permissions" in m)) return { blocks: [m] };
      const [id, flag, extra] = splitArgs(args);
      if (!id || extra !== undefined || (flag !== undefined && flag.toLowerCase() !== "confirm")) return { blocks: [notice("warn", "Use /restore <id> to preview, then /restore <id> confirm. List ids with /backups.")] };
      try {
        const r = await m.restore(id, flag !== undefined);
        const lines = r.actions.map((a) => `${a.conflict ? "!" : "-"} ${a.action} ${a.path}${a.conflict ? `   CONFLICT: ${a.conflict}` : ""}`);
        if (r.restored) return { blocks: [view("RESTORED", lines, { footer: `Backup ${id} was restored.` })] };
        if (r.conflicts > 0) return { blocks: [view("RESTORE REFUSED", lines, { footer: "Nothing was changed: some files changed after the operation, and zg will not overwrite your newer work." })] };
        return { blocks: [view("RESTORE PREVIEW", lines, { footer: `Nothing changed yet. Run /restore ${id} confirm to apply.` })] };
      } catch (e) {
        return fail(e);
      }
    },
  },
];
