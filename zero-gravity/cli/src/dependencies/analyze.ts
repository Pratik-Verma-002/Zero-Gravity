import type { CodeIntel } from "../intelligence/code-intel";
import { parseCargoLock, parseCargoToml, parseGoMod, parseGradle, parsePackageJson, parsePackageLock, parsePom, parsePyproject, parseRequirements } from "./parsers";
import type { Dep, DependencyReport, Locked } from "./types";

const LOCKS: Record<string, string> = { "package-lock.json": "npm", "yarn.lock": "yarn", "pnpm-lock.yaml": "pnpm", "bun.lock": "bun", "bun.lockb": "bun", "poetry.lock": "poetry", "Pipfile.lock": "pipenv", "go.sum": "go", "Cargo.lock": "cargo" };
const NODE_BUILTINS = new Set(["fs", "path", "os", "url", "util", "http", "https", "net", "tls", "crypto", "stream", "events", "child_process", "zlib", "readline", "assert", "buffer", "process", "timers", "worker_threads", "module", "v8", "vm", "dns", "tty", "perf_hooks", "async_hooks", "test"]);

const TOOLING = /^(eslint|@eslint\/|prettier|typescript-eslint|@typescript-eslint\/|babel|@babel\/|postcss|tailwindcss|stylelint|husky|lint-staged|ts-node|ts-jest|jest-|@jest\/)/;
const base = (p: string): string => p.split("/").pop() ?? p;
const dirOf = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

function usedPackages(intel: CodeIntel, files: { path: string; imports: { spec: string }[] }[], dir: string): Set<string> {
  const used = new Set<string>();
  for (const f of files) {
    if (dir && !f.path.startsWith(`${dir}/`)) continue;
    for (const i of f.imports) {
      if (/^[./]/.test(i.spec)) continue;
      const s = i.spec.replace(/^node:/, "");
      const m = s.startsWith("@") ? /^(@[^/]+\/[^/]+)/.exec(s) : /^([^/]+)/.exec(s);
      if (m) used.add(m[1]!.toLowerCase().replace(/_/g, "-"));
    }
  }
  void intel;
  return used;
}

/** Reads manifests and lockfiles through the safe reader. Nothing is installed, updated or removed; no network is used. */
export async function analyzeDependencies(intel: CodeIntel, o: { signal?: AbortSignal } = {}): Promise<DependencyReport> {
  const data = await intel.data(o.signal);
  const all = Object.keys(data.files);
  const manifestPaths = (await intel.manifestFiles()).filter((p) => /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?)$/.test(p));
  const extra = all.filter((p) => /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?)$/.test(p) && !/node_modules\//.test(p));
  const manifests = [...new Set([...manifestPaths, ...extra])].sort();
  const lockPaths = [...new Set([...(await intel.manifestFiles()), ...all].filter((p) => LOCKS[base(p)] !== undefined))].sort();

  const direct: Dep[] = [];
  const scripts: DependencyReport["scripts"] = [];
  const pms = new Set<string>();
  const hasWorkspaces: string[] = [];
  for (const m of manifests) {
    const t = await intel.read(m);
    if (t === null) continue;
    const b = base(m);
    if (b === "package.json") {
      const r = parsePackageJson(t, m);
      direct.push(...r.deps);
      for (const s of r.scripts) scripts.push({ manifest: m, ...s });
      if (r.pm) pms.add(r.pm);
      if (r.workspaces) hasWorkspaces.push(m);
    } else if (/^requirements/.test(b)) direct.push(...parseRequirements(t, m));
    else if (b === "pyproject.toml") direct.push(...parsePyproject(t, m));
    else if (b === "go.mod") direct.push(...parseGoMod(t, m));
    else if (b === "Cargo.toml") direct.push(...parseCargoToml(t, m));
    else if (b === "pom.xml") direct.push(...parsePom(t, m));
    else direct.push(...parseGradle(t, m));
  }
  for (const l of lockPaths) pms.add(LOCKS[base(l)]!);
  if (manifests.some((m) => base(m) === "package.json") && !lockPaths.some((l) => ["npm", "yarn", "pnpm", "bun"].includes(LOCKS[base(l)]!)) ) pms.add("npm");

  // Locked (transitive) data where readable.
  const locked: Locked[] = [];
  let transitiveSource: string | null = null;
  for (const l of lockPaths) {
    const t = await intel.read(l);
    if (t === null) continue;
    if (base(l) === "package-lock.json") {
      const r = parsePackageLock(t);
      if (r) {
        locked.push(...r);
        transitiveSource ??= l;
      }
    } else if (base(l) === "Cargo.lock") {
      locked.push(...parseCargoLock(t));
      transitiveSource ??= l;
    }
  }
  const directNames = new Set(direct.map((d) => `${d.ecosystem}:${d.name}`));
  const byName = new Map<string, Set<string>>();
  for (const p of locked) (byName.get(`${p.ecosystem}:${p.name}`) ?? byName.set(`${p.ecosystem}:${p.name}`, new Set()).get(`${p.ecosystem}:${p.name}`)!).add(p.version);
  const duplicates = [...byName.entries()].filter(([, v]) => v.size > 1).map(([k, v]) => ({ name: k.split(":").slice(1).join(":"), versions: [...v].sort() })).sort((a, b) => b.versions.length - a.versions.length || (a.name < b.name ? -1 : 1));
  const transitiveCount = transitiveSource ? new Set(locked.map((p) => `${p.ecosystem}:${p.name}`)).size - [...directNames].filter((n) => byName.has(n)).length : null;

  // Same package declared with different ranges in different manifests.
  const conflicts: string[] = [];
  const specs = new Map<string, Map<string, string[]>>();
  for (const d of direct) {
    const k = `${d.ecosystem}:${d.name}`;
    const m = specs.get(k) ?? new Map<string, string[]>();
    m.set(d.spec, [...(m.get(d.spec) ?? []), d.manifest]);
    specs.set(k, m);
  }
  for (const [k, m] of specs) if (m.size > 1) conflicts.push(`${k.split(":").slice(1).join(":")} is required as ${[...m.entries()].map(([s, f]) => `${s} (${[...new Set(f)].join(", ")})`).join(" and ")}`);
  // peer dependency not satisfied by declaring package present
  for (const d of direct) if (d.group === "peer" && !direct.some((x) => x.name === d.name && x.group !== "peer" && x.manifest === d.manifest)) conflicts.push(`${d.manifest}: peer dependency ${d.name}@${d.spec} is not also installed by this package (the consumer must provide it)`);

  // Unused: a declared npm package never imported by any indexed file in its package folder. Heuristic, said so.
  const unused: DependencyReport["unused"] = [];
  const files = Object.values(data.files).map((f) => ({ path: f.path, imports: f.imports }));
  const scriptText = scripts.map((s) => `${s.manifest}\u0000${s.command}`).join("\n");
  const configText = all.filter((p) => /(^|\/)[^/]*(config|rc)[^/]*\.(c?js|mjs|ts|json|ya?ml)$|^\.[a-z]+rc/.test(p)).join("\n");
  for (const d of direct) {
    if (d.ecosystem !== "npm" || d.group === "peer") continue;
    const dir = dirOf(d.manifest);
    const used = usedPackages(intel, files, dir);
    if (used.has(d.name.toLowerCase()) || NODE_BUILTINS.has(d.name)) continue;
    if (d.name.startsWith("@types/")) {
      const target = d.name.slice(7).replace("__", "/");
      if (used.has(target) || used.has(`@${target.replace("/", "/")}`) || target === "node") continue;
    }
    if (TOOLING.test(d.name) || (d.name === "typescript" && all.some((p) => /(^|\/)tsconfig[\w.-]*\.json$/.test(p)))) continue;
    const cli = d.name.replace(/^@[^/]+\//, "");
    if (new RegExp(`(^|[\\s;&|"'/\\u0000])${cli.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$|["'])`).test(scriptText) || configText.toLowerCase().includes(d.name.toLowerCase())) continue;
    unused.push({ name: d.name, manifest: d.manifest, evidence: `no import of "${d.name}" in indexed source files${dir ? ` under ${dir}/` : ""}, and it is not named in package scripts` });
  }

  const missingLock: string[] = [];
  for (const m of manifests) {
    const dir = dirOf(m);
    const siblings = new Set(lockPaths.filter((l) => dirOf(l) === dir).map((l) => LOCKS[base(l)]));
    if (base(m) === "package.json" && !siblings.size && !lockPaths.some((l) => dirOf(l) === "" && ["npm", "yarn", "pnpm", "bun"].includes(LOCKS[base(l)]!) && hasWorkspaces.length)) missingLock.push(m);
    if (base(m) === "Cargo.toml" && !siblings.has("cargo") && !lockPaths.some((l) => base(l) === "Cargo.lock")) missingLock.push(m);
  }

  const suggestions: string[] = [];
  if (unused.length) suggestions.push(`Check ${unused.length} package(s) that look unused (list above). Confirm each before removing: dynamic loading, config files and tools run by name are not always visible to zg.`);
  if (duplicates.length) suggestions.push(`${duplicates.length} package(s) appear in more than one version in ${transitiveSource}. Your package manager's dedupe command may reduce this (run it yourself or via approved /exec).`);
  if (missingLock.length) suggestions.push(`No lockfile next to ${missingLock.join(", ")}: installs may not be reproducible.`);
  if (pms.size > 1 && ["npm", "yarn", "pnpm", "bun"].filter((x) => pms.has(x)).length > 1) suggestions.push("More than one JavaScript package manager has lockfiles here; pick one to avoid drift.");
  if (conflicts.length) suggestions.push("Align the differing version ranges listed under conflicts.");

  return {
    manifests,
    lockfiles: lockPaths,
    packageManagers: [...pms].sort(),
    direct,
    transitive: { count: transitiveCount, source: transitiveSource },
    duplicates,
    unused,
    conflicts,
    missingLock,
    scripts,
    suggestions,
    limits: ["Newer versions and known vulnerabilities are NOT checked: that needs a registry or advisory database, and zg does not contact one for this. Use your package manager's own outdated/audit command (through approved /exec).", "Transitive packages are counted only from package-lock.json and Cargo.lock; other lockfiles are listed but not parsed.", "'Unused' is a heuristic from import statements and script text; zg cannot see dynamic loading."],
  };
}

export function renderDependencies(r: DependencyReport, width = 80): string {
  const out: string[] = [];
  out.push(`Package managers: ${r.packageManagers.join(", ") || "none detected"}`, `Manifests: ${r.manifests.join(", ") || "none"}`, `Lockfiles: ${r.lockfiles.join(", ") || "none"}`, "");
  const groups = new Map<string, Dep[]>();
  for (const d of r.direct) groups.set(`${d.manifest} (${d.ecosystem})`, [...(groups.get(`${d.manifest} (${d.ecosystem})`) ?? []), d]);
  out.push(`Direct dependencies: ${r.direct.length}`);
  for (const [k, ds] of groups) {
    out.push(`  ${k}`);
    for (const g of ["runtime", "dev", "peer", "optional", "build"] as const) {
      const x = ds.filter((d) => d.group === g);
      if (x.length) out.push(...wrapList(`${g}: ${x.map((d) => `${d.name}@${d.spec}`).join(", ")}`, width, "    "));
    }
  }
  out.push("", r.transitive.count === null ? "Transitive: not available (no readable lockfile)." : `Transitive: about ${r.transitive.count} more package(s), from ${r.transitive.source}.`);
  if (r.duplicates.length) out.push("", "Packages in several versions:", ...r.duplicates.slice(0, 15).map((d) => `  ${d.name}: ${d.versions.join(", ")}`));
  if (r.unused.length) out.push("", "Possibly unused (heuristic):", ...r.unused.map((u) => `  ${u.name}  [${u.manifest}] ${u.evidence}`));
  if (r.conflicts.length) out.push("", "Conflicts:", ...r.conflicts.map((c) => `  ${c}`));
  if (r.scripts.length) out.push("", `Scripts (${r.scripts.length}):`, ...r.scripts.slice(0, 20).map((s) => `  ${s.manifest}: ${s.name} = ${s.command}`));
  if (r.suggestions.length) out.push("", "Suggestions (zg changes nothing itself):", ...r.suggestions.map((s) => `  - ${s}`));
  out.push("", ...r.limits.map((l) => `Note: ${l}`));
  return out.join("\n");
}

function wrapList(s: string, w: number, ind: string): string[] {
  const out: string[] = [];
  let cur = ind;
  for (const part of s.split(/(?<=,) /)) {
    if ((cur + part).length > w && cur.trim()) {
      out.push(cur.trimEnd());
      cur = ind + "  ";
    }
    cur += part + " ";
  }
  if (cur.trim()) out.push(cur.trimEnd());
  return out;
}

