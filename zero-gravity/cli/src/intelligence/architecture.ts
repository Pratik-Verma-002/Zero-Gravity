import path from "node:path";
import type { IndexData } from "../indexing/types";
import { findCycles, type Graph } from "./graph";
import type { ProjectFacts } from "./project";

export interface ArchitectureSummary {
  facts: ProjectFacts;
  totals: { files: number; lines: number; symbols: number; testFiles: number };
  modules: { dir: string; files: number; lines: number; languages: string[]; role: string | null; dependsOn: string[] }[];
  hubs: { path: string; importers: number }[];
  largest: { path: string; lines: number }[];
  cycles: string[][];
  externals: { name: string; files: number }[];
  notes: string[];
}

const ROLE: [RegExp, string][] = [
  [/^(tests?|__tests__|spec|e2e)$/i, "tests"],
  [/^(docs?|documentation)$/i, "documentation"],
  [/^(cli|cmd|bin)$/i, "command-line entry points"],
  [/^(api|routes?|controllers?|handlers?|endpoints?)$/i, "request handling"],
  [/^(models?|entities|schemas?|domain)$/i, "data models"],
  [/^(services?|usecases?)$/i, "business logic"],
  [/^(components?|ui|views?|pages?|screens?)$/i, "user interface"],
  [/^(utils?|helpers?|lib|common|shared|core)$/i, "shared code"],
  [/^(config|settings)$/i, "configuration"],
  [/^(db|database|migrations?|repositor(y|ies))$/i, "data access"],
  [/^(scripts?|tools?)$/i, "tooling"],
];

/** The module a file belongs to: the first two path segments under a conventional source root (src, lib, app...). */
export function moduleOf(rel: string): string {
  const parts = rel.split("/");
  if (parts.length === 1) return ".";
  const roots = new Set(["src", "lib", "app", "apps", "packages", "internal", "pkg", "cmd"]);
  const first = parts[0] as string;
  if (roots.has(first) && parts.length > 2) return `${first}/${parts[1]}`;
  return first;
}

export function summarize(data: IndexData, graph: Graph, facts: ProjectFacts): ArchitectureSummary {
  const files = Object.values(data.files);
  const mods = new Map<string, { files: number; lines: number; langs: Set<string>; deps: Map<string, number> }>();
  for (const f of files) {
    const m = moduleOf(f.path);
    const e = mods.get(m) ?? { files: 0, lines: 0, langs: new Set<string>(), deps: new Map<string, number>() };
    e.files++;
    e.lines += f.lines;
    if (f.language !== "json" && f.language !== "markdown") e.langs.add(f.language);
    for (const to of graph.imports.get(f.path) ?? []) {
      const tm = moduleOf(to);
      if (tm !== m) e.deps.set(tm, (e.deps.get(tm) ?? 0) + 1);
    }
    mods.set(m, e);
  }
  const modules = [...mods.entries()]
    .map(([dir, e]) => ({ dir, files: e.files, lines: e.lines, languages: [...e.langs].sort(), role: ROLE.find(([re]) => re.test(path.posix.basename(dir)))?.[1] ?? null, dependsOn: [...e.deps.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k) }))
    .sort((a, b) => b.lines - a.lines);
  const hubs = [...graph.importers.entries()].map(([p, i]) => ({ path: p, importers: i.length })).sort((a, b) => b.importers - a.importers || (a.path < b.path ? -1 : 1)).slice(0, 8);
  const cycles = findCycles(graph).slice(0, 10);
  const notes: string[] = ["Built from the index (text patterns): module boundaries are guessed from folder names and import statements, so treat roles as hints."];
  if (data.truncated) notes.push("The index hit its file limit, so this summary covers only part of the project.");
  if (graph.unresolved.length) notes.push(`${graph.unresolved.length} import(s) could not be matched to a project file or a known package.`);
  return {
    facts,
    totals: { files: files.length, lines: files.reduce((n, f) => n + f.lines, 0), symbols: files.reduce((n, f) => n + f.symbols.length, 0), testFiles: files.filter((f) => f.isTest).length },
    modules,
    hubs,
    largest: files.map((f) => ({ path: f.path, lines: f.lines })).sort((a, b) => b.lines - a.lines).slice(0, 5),
    cycles,
    externals: [...graph.externals.entries()].filter(([k]) => !k.startsWith("node:") && !k.startsWith("<")).map(([name, f]) => ({ name, files: f.length })).sort((a, b) => b.files - a.files).slice(0, 12),
    notes,
  };
}

export function renderArchitecture(a: ArchitectureSummary): string[] {
  const out: string[] = [];
  const f = a.facts;
  out.push(`Files: ${a.totals.files}   Lines: ${a.totals.lines}   Symbols: ${a.totals.symbols}   Test files: ${a.totals.testFiles}`);
  out.push(`Languages: ${f.languages.map((l) => `${l.id} (${l.files} files, ${l.lines} lines)`).join(", ") || "none found"}`);
  if (f.frameworks.length) out.push(`Frameworks: ${f.frameworks.map((x) => `${x.name} [${x.evidence}]`).join("; ")}`);
  if (f.buildSystems.length) out.push(`Build: ${f.buildSystems.map((x) => x.name).join(", ")}`);
  if (f.packageManagers.length) out.push(`Packages: ${f.packageManagers.map((x) => x.name).join(", ")}`);
  if (f.monorepo) out.push(`Monorepo: ${f.monorepo}`);
  if (f.entryPoints.length) out.push("Entry points:", ...f.entryPoints.slice(0, 8).map((e) => `  ${e.path}  (${e.reason})`));
  out.push("Modules (largest first):");
  for (const m of a.modules.slice(0, 12)) out.push(`  ${m.dir.padEnd(24)} ${String(m.files).padStart(4)} files ${String(m.lines).padStart(6)} lines ${m.role ? `[${m.role}] ` : ""}${m.dependsOn.length ? `uses ${m.dependsOn.join(", ")}` : ""}`);
  if (a.hubs.length) out.push("Most-imported files:", ...a.hubs.slice(0, 5).map((h) => `  ${h.path} (${h.importers} importers)`));
  if (a.cycles.length) out.push(`Import cycles: ${a.cycles.length}`, ...a.cycles.slice(0, 3).map((c) => `  ${c.length} files import each other in a loop: ${c.slice(0, 4).join(", ")}${c.length > 4 ? ", ..." : ""}`));
  if (a.externals.length) out.push(`External packages used most: ${a.externals.map((e) => `${e.name} (${e.files})`).join(", ")}`);
  out.push(...a.notes.map((n) => `Note: ${n}`));
  return out;
}
