import { promises as fsp, type Dirent } from "node:fs";
import path from "node:path";
import { IgnoreRules } from "./ignore-manager";
import { sensitiveReason } from "./sensitive-files";
import type { PathValidator } from "./path-validator";

export type EntryKind = "file" | "dir" | "symlink";

export interface ScanEntry {
  /** Workspace-relative, "/" separators. */
  rel: string;
  kind: EntryKind;
  size?: number;
  protected: boolean;
}

export interface WalkOptions {
  startRel?: string;
  maxDepth: number;
  maxEntries: number;
  /** Stops the walk early; the entries found so far are returned and `truncated` is set. */
  signal?: AbortSignal;
}

export interface WalkResult {
  entries: ScanEntry[];
  truncated: boolean;
}

const IGNORE_FILE_LIMIT = 100_000;

async function readIgnoreFile(abs: string): Promise<string | null> {
  try {
    const st = await fsp.lstat(abs);
    if (!st.isFile() || st.size > IGNORE_FILE_LIMIT) return null;
    return await fsp.readFile(abs, "utf8");
  } catch {
    return null;
  }
}

/** Build the ignore rules for a workspace: defaults, extra settings, root .gitignore and .zgignore. */
export async function loadIgnoreRules(root: string, extra: { dirs: readonly string[]; patterns: readonly string[] }): Promise<IgnoreRules> {
  const rules = new IgnoreRules(true);
  for (const d of extra.dirs) rules.addPattern("", `${d.replace(/^\/+|\/+$/g, "")}/`);
  for (const p of extra.patterns) rules.addPattern("", p);
  for (const name of [".gitignore", ".zgignore"]) {
    const text = await readIgnoreFile(path.join(root, name));
    if (text !== null) rules.addFile("", text);
  }
  return rules;
}

/**
 * Deterministic (sorted) breadth-limited walk of the workspace. Never leaves the root, never follows
 * symbolic links (they are reported but not entered), skips ignored paths without reading them.
 */
export async function walk(v: PathValidator, rules: IgnoreRules, opts: WalkOptions): Promise<WalkResult> {
  const entries: ScanEntry[] = [];
  let truncated = false;
  const startRel = opts.startRel ?? "";
  const startAbs = startRel === "" ? v.root : (await v.resolveExisting(startRel, { allowRoot: true, allowSensitive: true })).abs;

  async function visit(dirAbs: string, dirRel: string, depth: number): Promise<void> {
    if (truncated) return;
    if (opts.signal?.aborted) {
      truncated = true;
      return;
    }
    if (dirRel !== "") {
      const nested = await readIgnoreFile(path.join(dirAbs, ".gitignore"));
      if (nested !== null) rules.addFile(dirRel, nested);
    }
    let items: Dirent[];
    try {
      items = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      if (truncated) return;
      if (opts.signal?.aborted) {
        truncated = true;
        return;
      }
      const rel = dirRel === "" ? item.name : `${dirRel}/${item.name}`;
      const isDir = item.isDirectory();
      if (rules.ignored(rel, isDir || item.isSymbolicLink())) continue;
      if (item.isSymbolicLink()) {
        entries.push({ rel, kind: "symlink", protected: sensitiveReason(rel) !== null });
      } else if (isDir) {
        entries.push({ rel, kind: "dir", protected: false });
        if (depth < opts.maxDepth) await visit(path.join(dirAbs, item.name), rel, depth + 1);
      } else if (item.isFile()) {
        let size: number | undefined;
        try {
          size = (await fsp.lstat(path.join(dirAbs, item.name))).size;
        } catch {
          /* vanished */
        }
        entries.push({ rel, kind: "file", ...(size !== undefined ? { size } : {}), protected: sensitiveReason(rel) !== null });
      } else continue;
      if (entries.length >= opts.maxEntries) {
        truncated = true;
        return;
      }
    }
  }

  await visit(startAbs, startRel, 1);
  return { entries, truncated };
}

// ---- project discovery ---------------------------------------------------------------------------

export interface ProjectInfo {
  root: string;
  types: string[];
  markers: string[];
  sourceDirs: string[];
  configFiles: string[];
  isGitRepo: boolean;
  recognized: boolean;
}

const MARKERS: readonly { file: string; type: string }[] = [
  { file: "package.json", type: "Node.js" },
  { file: "tsconfig.json", type: "TypeScript" },
  { file: "pyproject.toml", type: "Python" },
  { file: "requirements.txt", type: "Python" },
  { file: "setup.py", type: "Python" },
  { file: "Cargo.toml", type: "Rust" },
  { file: "go.mod", type: "Go" },
  { file: "pom.xml", type: "Java (Maven)" },
  { file: "settings.gradle", type: "Gradle" },
  { file: "settings.gradle.kts", type: "Gradle" },
  { file: "build.gradle", type: "Gradle" },
  { file: "build.gradle.kts", type: "Gradle" },
  { file: "Gemfile", type: "Ruby" },
  { file: "composer.json", type: "PHP" },
];
const SOURCE_DIRS = ["src", "lib", "app", "apps", "packages", "components", "pages", "tests", "test", "spec", "docs", "public", "scripts", "cmd", "internal"];
const CONFIG_FILES = ["package.json", "tsconfig.json", "pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", "pom.xml", "settings.gradle", "settings.gradle.kts", "build.gradle", "build.gradle.kts", "gradle.properties", ".gitignore", ".zgignore", ".editorconfig", "vite.config.ts", "vite.config.js", "next.config.js", "next.config.mjs", "tailwind.config.ts", "tailwind.config.js", "eslint.config.js", ".eslintrc.json", ".prettierrc", "jest.config.js", "vitest.config.ts", "Dockerfile", "Makefile", "README.md"];

async function exists(p: string, dir?: boolean): Promise<boolean> {
  try {
    const st = await fsp.lstat(p);
    return dir === undefined ? true : dir ? st.isDirectory() : st.isFile();
  } catch {
    return false;
  }
}

/** Recognise what kind of project a directory is. A folder with no markers is reported as unrecognised, not as a project. */
export async function detectProject(root: string): Promise<ProjectInfo> {
  const types = new Set<string>();
  const markers: string[] = [];
  for (const m of MARKERS) {
    if (await exists(path.join(root, m.file), false)) {
      types.add(m.type);
      markers.push(m.file);
    }
  }
  const android = (await exists(path.join(root, "app", "src", "main", "AndroidManifest.xml"), false)) || (await exists(path.join(root, "app", "build.gradle"), false)) || (await exists(path.join(root, "app", "build.gradle.kts"), false));
  if (android && types.has("Gradle")) {
    types.delete("Gradle");
    types.add("Android (Gradle)");
  }
  const sourceDirs: string[] = [];
  for (const d of SOURCE_DIRS) if (await exists(path.join(root, d), true)) sourceDirs.push(d);
  const configFiles: string[] = [];
  for (const f of CONFIG_FILES) if (await exists(path.join(root, f), false)) configFiles.push(f);
  const isGitRepo = await exists(path.join(root, ".git"));
  return { root, types: [...types], markers, sourceDirs, configFiles, isGitRepo, recognized: markers.length > 0 || isGitRepo };
}

const ROOT_MARKERS = [".git", ...MARKERS.map((m) => m.file)];

/**
 * Find the project root for a start directory: the nearest ancestor with a project marker. It never
 * climbs into the home directory or the filesystem root. With no marker, the start directory itself is used.
 */
export async function findProjectRoot(start: string, homedir: string): Promise<{ root: string; detected: boolean }> {
  let cur = path.resolve(start);
  const home = path.resolve(homedir);
  for (;;) {
    if (cur === home || path.dirname(cur) === cur) break;
    for (const m of ROOT_MARKERS) if (await exists(path.join(cur, m))) return { root: cur, detected: true };
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return { root: path.resolve(start), detected: false };
}
