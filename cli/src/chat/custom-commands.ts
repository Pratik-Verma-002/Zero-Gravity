import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Custom slash commands: a Markdown file is a reusable prompt.
 *   <config folder>/commands/review.md          -> /review          (all projects)
 *   <project>/.zg/commands/team/release.md      -> /team/release    (this project; wins over the global one)
 * The body is the prompt. Optional front matter: `description: ...`.
 * Placeholders: $ARGUMENTS (everything typed after the name), $1..$9 (words; quotes group words; the last placeholder takes the rest).
 * Nothing in a command file is ever executed: no shell, no file inclusion. Built-in commands cannot be replaced.
 */

export interface CustomCommand {
  /** Name without the slash, folders joined by "/". */
  name: string;
  description: string;
  template: string;
  scope: "global" | "project";
  file: string;
}

export interface CustomCommandSet {
  commands: CustomCommand[];
  /** Plain-language notes about files that were skipped. */
  problems: string[];
}

const NAME = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_COMMANDS = 200;
const MAX_DEPTH = 3;

export function splitFrontMatter(text: string): { description: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { description: "", body: text };
  let description = "";
  for (const line of (m[1] ?? "").split(/\r?\n/)) {
    const kv = /^description\s*:\s*(.*)$/.exec(line);
    if (kv) description = (kv[1] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { description, body: text.slice(m[0].length) };
}

async function walk(root: string, scope: "global" | "project", reserved: ReadonlySet<string>, out: Map<string, CustomCommand>, problems: string[]): Promise<void> {
  async function visit(dir: string, prefix: string, depth: number): Promise<void> {
    let entries: string[];
    try {
      entries = (await readdir(dir)).sort();
    } catch {
      return; // no such folder: normal
    }
    for (const entry of entries) {
      const full = path.join(dir, entry);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        problems.push(`${full}: skipped (links are not followed)`);
        continue;
      }
      if (st.isDirectory()) {
        if (depth < MAX_DEPTH) await visit(full, `${prefix}${entry}/`, depth + 1);
        continue;
      }
      if (!st.isFile() || !entry.endsWith(".md")) continue;
      const name = `${prefix}${entry.slice(0, -3)}`.toLowerCase();
      if (!NAME.test(name)) {
        problems.push(`${full}: skipped (use lower-case letters, digits, - and _ in names)`);
        continue;
      }
      if (reserved.has(name)) {
        problems.push(`${full}: skipped (/${name} is a built-in command)`);
        continue;
      }
      if (st.size > MAX_FILE_BYTES) {
        problems.push(`${full}: skipped (larger than ${MAX_FILE_BYTES / 1024} KB)`);
        continue;
      }
      if (out.size >= MAX_COMMANDS && !out.has(name)) {
        problems.push(`${full}: skipped (more than ${MAX_COMMANDS} commands)`);
        continue;
      }
      let text: string;
      try {
        text = await readFile(full, "utf8");
      } catch {
        problems.push(`${full}: could not be read`);
        continue;
      }
      const { description, body } = splitFrontMatter(text);
      if (body.trim() === "") {
        problems.push(`${full}: skipped (empty prompt)`);
        continue;
      }
      out.set(name, { name, description: description || firstLine(body), template: body.trim(), scope, file: full });
    }
  }
  await visit(root, "", 0);
}

function firstLine(body: string): string {
  const l = body.trim().split(/\r?\n/)[0] ?? "";
  return l.length > 70 ? `${l.slice(0, 67)}...` : l;
}

/** Load global then project commands; a project command replaces a global one of the same name. */
export async function loadCustomCommands(input: { globalDir: string | null; projectDir: string | null; reserved: ReadonlySet<string> }): Promise<CustomCommandSet> {
  const map = new Map<string, CustomCommand>();
  const problems: string[] = [];
  if (input.globalDir) await walk(input.globalDir, "global", input.reserved, map, problems);
  if (input.projectDir) await walk(input.projectDir, "project", input.reserved, map, problems);
  return { commands: [...map.values()].sort((a, b) => a.name.localeCompare(b.name)), problems };
}

/** Split typed arguments into words; single or double quotes group words and are removed. */
export function splitArgs(args: string): string[] {
  const words: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(args); m !== null; m = re.exec(args)) words.push(m[1] ?? m[2] ?? m[3] ?? "");
  return words;
}

/** Fill a template. With no placeholder at all, non-empty arguments are added after a blank line. */
export function expandTemplate(template: string, args: string): string {
  const trimmed = args.trim();
  const words = splitArgs(trimmed);
  const positions = [...template.matchAll(/\$([1-9])/g)].map((m) => Number(m[1]));
  const last = positions.length > 0 ? Math.max(...positions) : 0;
  const hasAll = template.includes("$ARGUMENTS");
  // One pass, so text typed by the user is never scanned for placeholders again.
  const out = template.replace(/\$ARGUMENTS|\$([1-9])/g, (_m, d: string | undefined) => {
    if (d === undefined) return trimmed;
    const n = Number(d);
    return n === last ? words.slice(n - 1).join(" ") : (words[n - 1] ?? "");
  });
  if (!hasAll && last === 0 && trimmed !== "") return `${out}\n\n${trimmed}`;
  return out;
}
