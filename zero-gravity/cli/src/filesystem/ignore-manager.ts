/** Directories that are never entered, whatever any ignore file says (negation cannot bring them back). */
export const ALWAYS_IGNORED_DIRS: readonly string[] = [".git", "node_modules"];
/** Default exclusions. Overridable by the user's own `!pattern` lines. */
export const DEFAULT_IGNORED_DIRS: readonly string[] = ["dist", "build", "coverage", ".next", ".nuxt", ".cache", ".turbo", ".gradle", "__pycache__", ".venv", "venv", ".pytest_cache", ".mypy_cache", ".idea"];

interface Rule {
  base: string;
  negate: boolean;
  dirOnly: boolean;
  re: RegExp;
}

function globToRegex(glob: string, anchored: boolean): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slashAfter = glob[i + 2] === "/";
        re += slashAfter ? "(?:.*/)?" : ".*";
        i += slashAfter ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end === -1) re += "\\[";
      else {
        const body = glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\");
        re += `[${body}]`;
        i = end;
      }
    } else if (c === "\\" && i + 1 < glob.length) {
      re += (glob[i + 1] as string).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      i += 1;
    } else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${re}$`, "i");
}

/**
 * A practical subset of .gitignore semantics (comments, `!` negation, trailing `/` for directories,
 * leading `/` anchors, `*`, `?`, `[..]`, `**`), plus built-in defaults, .zgignore and configured patterns.
 */
export class IgnoreRules {
  readonly #rules: Rule[] = [];

  constructor(defaults = true) {
    if (defaults) for (const d of DEFAULT_IGNORED_DIRS) this.addPattern("", `${d}/`);
  }

  addPattern(base: string, line: string): void {
    let p = line.replace(/\r$/, "");
    if (p.trim() === "" || p.startsWith("#")) return;
    p = p.replace(/(?<!\\)\s+$/, "");
    const negate = p.startsWith("!");
    if (negate) p = p.slice(1);
    const dirOnly = p.endsWith("/");
    if (dirOnly) p = p.slice(0, -1);
    if (p === "") return;
    const anchored = p.startsWith("/") || p.includes("/");
    if (p.startsWith("/")) p = p.slice(1);
    try {
      this.#rules.push({ base, negate, dirOnly, re: globToRegex(p, anchored) });
    } catch {
      /* an unparseable pattern is skipped rather than failing the whole scan */
    }
  }

  /** Add the lines of an ignore file that lives in directory `base` ("" for the project root). */
  addFile(base: string, text: string): void {
    for (const line of text.split("\n").slice(0, 5_000)) this.addPattern(base, line);
  }

  /** Is this workspace-relative path ignored? Ancestors are checked too, so a file inside an ignored directory is ignored. */
  ignored(rel: string, isDir: boolean): boolean {
    const parts = rel.split("/").filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      const sub = parts.slice(0, i + 1).join("/");
      const dir = last ? isDir : true;
      if (dir && ALWAYS_IGNORED_DIRS.includes((parts[i] as string).toLowerCase())) return true;
      if (this.#matches(sub, dir)) return true;
    }
    return false;
  }

  #matches(rel: string, isDir: boolean): boolean {
    let result = false;
    for (const r of this.#rules) {
      if (r.dirOnly && !isDir) continue;
      let local = rel;
      if (r.base !== "") {
        if (!rel.startsWith(`${r.base}/`)) continue;
        local = rel.slice(r.base.length + 1);
      }
      if (r.re.test(local)) result = !r.negate;
    }
    return result;
  }
}
