import path from "node:path";
import type { IndexData } from "../indexing/types";

export interface Edge {
  from: string;
  /** The resolved project file, or null for an external package. */
  to: string | null;
  spec: string;
  line: number;
  external: string | null;
}

export interface Graph {
  edges: Edge[];
  /** file -> files it imports (project files only). */
  imports: Map<string, string[]>;
  /** file -> files that import it. */
  importers: Map<string, string[]>;
  /** external package -> files using it. */
  externals: Map<string, string[]>;
  unresolved: Edge[];
}

const JS_EXT = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function externalName(spec: string, lang: string): string {
  if (lang === "typescript" || lang === "javascript") {
    const s = spec.replace(/^node:/, "node:");
    if (s.startsWith("node:")) return s;
    const parts = s.split("/");
    return s.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] as string);
  }
  if (lang === "python") return spec.split(".")[0] as string;
  if (lang === "java" || lang === "kotlin") return spec.split(".").slice(0, 2).join(".");
  if (lang === "c" || lang === "cpp") return spec;
  if (lang === "rust") return spec.split("::")[0] as string;
  return spec.split("/")[0] as string;
}

function resolveRelative(from: string, spec: string, files: Set<string>, exts: readonly string[]): string | null {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  if (files.has(base)) return base;
  const noJs = base.replace(/\.(m|c)?jsx?$/, "");
  for (const b of [base, noJs]) for (const e of exts) if (files.has(b + e)) return b + e;
  for (const e of exts) if (files.has(`${base}/index${e}`)) return `${base}/index${e}`;
  return null;
}

/** Best-effort resolution of an import to a project file. Unresolvable imports are reported, never guessed. */
export function resolveImport(from: string, spec: string, lang: string, files: Set<string>, byBase: Map<string, string[]>): { to: string | null; external: string | null } {
  if (lang === "typescript" || lang === "javascript" || lang === "css" || lang === "html" || lang === "json") {
    if (spec.startsWith(".") || (lang !== "typescript" && lang !== "javascript" && !/^[a-z]+:|^\/\//.test(spec) && !spec.startsWith("@"))) {
      const to = resolveRelative(from, spec, files, lang === "css" ? [".css", ".scss", ".less", ""] : JS_EXT);
      return { to, external: null };
    }
    return { to: null, external: externalName(spec, lang) };
  }
  if (lang === "python") {
    if (spec.startsWith(".")) {
      const dots = /^\.+/.exec(spec)?.[0].length ?? 1;
      let dir = path.posix.dirname(from);
      for (let i = 1; i < dots; i++) dir = path.posix.dirname(dir);
      const rest = spec.slice(dots).replace(/\./g, "/");
      for (const cand of rest ? [`${dir}/${rest}.py`, `${dir}/${rest}/__init__.py`] : [`${dir}/__init__.py`]) if (files.has(cand.replace(/^\.\//, ""))) return { to: cand.replace(/^\.\//, ""), external: null };
      return { to: null, external: null };
    }
    const rel = spec.replace(/\./g, "/");
    for (const f of files) if (f === `${rel}.py` || f.endsWith(`/${rel}.py`) || f === `${rel}/__init__.py` || f.endsWith(`/${rel}/__init__.py`)) return { to: f, external: null };
    return { to: null, external: externalName(spec, lang) };
  }
  if (lang === "java" || lang === "kotlin") {
    const rel = spec.replace(/\.\*$/, "").replace(/\./g, "/");
    for (const ext of [".java", ".kt"]) for (const f of byBase.get(`${path.posix.basename(rel)}${ext}`) ?? []) if (f.endsWith(`${rel}${ext}`)) return { to: f, external: null };
    return { to: null, external: externalName(spec, lang) };
  }
  if (lang === "c" || lang === "cpp") {
    if (spec.startsWith("<")) return { to: null, external: spec };
    const local = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    if (files.has(local)) return { to: local, external: null };
    const found = (byBase.get(path.posix.basename(spec)) ?? []).find((f) => f.endsWith(spec));
    return { to: found ?? null, external: found ? null : spec };
  }
  if (lang === "go") {
    const tail = spec.split("/").slice(-2).join("/");
    for (const f of files) if (f.endsWith(".go") && path.posix.dirname(f).endsWith(tail) && !f.endsWith("_test.go")) return { to: f, external: null };
    return { to: null, external: spec.includes(".") ? spec.split("/").slice(0, 3).join("/") : spec };
  }
  if (lang === "rust") {
    if (spec.startsWith("mod ")) {
      const name = spec.slice(4);
      const dir = path.posix.dirname(from);
      for (const c of [`${dir}/${name}.rs`, `${dir}/${name}/mod.rs`]) if (files.has(c)) return { to: c, external: null };
      return { to: null, external: null };
    }
    if (/^(crate|self|super)::/.test(spec)) {
      const rest = spec.replace(/^(crate|self|super)::/, "").split("::");
      for (let n = rest.length; n > 0; n--) {
        const rel = rest.slice(0, n).join("/");
        for (const f of files) if (f.endsWith(`/${rel}.rs`) || f.endsWith(`/${rel}/mod.rs`) || f === `${rel}.rs`) return { to: f, external: null };
      }
      return { to: null, external: null };
    }
    return { to: null, external: externalName(spec, lang) };
  }
  return { to: null, external: externalName(spec, lang) };
}

export function buildGraph(data: IndexData): Graph {
  const files = new Set(Object.keys(data.files));
  const byBase = new Map<string, string[]>();
  for (const f of files) {
    const b = path.posix.basename(f);
    byBase.set(b, [...(byBase.get(b) ?? []), f]);
  }
  const edges: Edge[] = [];
  const imports = new Map<string, string[]>();
  const importers = new Map<string, string[]>();
  const externals = new Map<string, string[]>();
  const unresolved: Edge[] = [];
  for (const f of Object.values(data.files)) {
    for (const im of f.imports) {
      const r = resolveImport(f.path, im.spec, f.language, files, byBase);
      const e: Edge = { from: f.path, to: r.to, spec: im.spec, line: im.line, external: r.external };
      edges.push(e);
      if (r.to) {
        if (r.to === f.path) continue;
        if (!(imports.get(f.path) ?? []).includes(r.to)) imports.set(f.path, [...(imports.get(f.path) ?? []), r.to]);
        if (!(importers.get(r.to) ?? []).includes(f.path)) importers.set(r.to, [...(importers.get(r.to) ?? []), f.path]);
      } else if (r.external) {
        if (!(externals.get(r.external) ?? []).includes(f.path)) externals.set(r.external, [...(externals.get(r.external) ?? []), f.path]);
      } else unresolved.push(e);
    }
  }
  return { edges, imports, importers, externals, unresolved };
}

/** Groups of files that import each other in a loop (strongly connected components with more than one file). */
export function findCycles(g: Graph): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let i = 0;
  const strong = (v: string): void => {
    index.set(v, i);
    low.set(v, i);
    i++;
    stack.push(v);
    onStack.add(v);
    for (const w of g.imports.get(v) ?? []) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v) as number, low.get(w) as number));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v) as number, index.get(w) as number));
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop() as string;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) out.push(comp.sort());
    }
  };
  for (const v of g.imports.keys()) if (!index.has(v)) strong(v);
  return out;
}

/** Files that depend on `file`, directly or through other files (nearest first). */
export function dependentsOf(g: Graph, file: string, maxDepth = 6): { path: string; depth: number }[] {
  const seen = new Map<string, number>([[file, 0]]);
  let frontier = [file];
  for (let d = 1; d <= maxDepth && frontier.length; d++) {
    const next: string[] = [];
    for (const f of frontier) for (const imp of g.importers.get(f) ?? []) if (!seen.has(imp)) {
          seen.set(imp, d);
          next.push(imp);
        }
    frontier = next;
  }
  seen.delete(file);
  return [...seen.entries()].map(([p, depth]) => ({ path: p, depth })).sort((a, b) => a.depth - b.depth || (a.path < b.path ? -1 : 1));
}
