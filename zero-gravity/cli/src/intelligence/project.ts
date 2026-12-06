import path from "node:path";
import type { IndexData } from "../indexing/types";
import type { Graph } from "./graph";

export type ReadText = (rel: string) => Promise<string | null>;

export interface Detected {
  name: string;
  evidence: string;
}

export interface ProjectFacts {
  languages: { id: string; files: number; lines: number }[];
  frameworks: Detected[];
  buildSystems: Detected[];
  packageManagers: Detected[];
  entryPoints: { path: string; reason: string }[];
  monorepo: string | null;
}

const NODE_FRAMEWORKS: Record<string, string> = { react: "React", next: "Next.js", vue: "Vue", nuxt: "Nuxt", svelte: "Svelte", "@angular/core": "Angular", express: "Express", fastify: "Fastify", "@nestjs/core": "NestJS", koa: "Koa", electron: "Electron", "react-native": "React Native", astro: "Astro", "solid-js": "Solid", commander: "Commander (CLI)", hono: "Hono" };
const NODE_BUILD: Record<string, string> = { vite: "Vite", webpack: "webpack", tsup: "tsup", esbuild: "esbuild", rollup: "Rollup", parcel: "Parcel", turbo: "Turborepo", typescript: "TypeScript compiler (tsc)", "@swc/core": "SWC" };
const PY_FRAMEWORKS: Record<string, string> = { django: "Django", flask: "Flask", fastapi: "FastAPI", pytest: "pytest", numpy: "NumPy", pandas: "pandas", torch: "PyTorch", tensorflow: "TensorFlow", sqlalchemy: "SQLAlchemy" };

const has = (files: Set<string>, rel: string): boolean => files.has(rel);

/** Reads manifests and the file list to say what kind of project this is. Every claim carries the file it came from. */
export async function detectFacts(data: IndexData, graph: Graph, read: ReadText, extraFiles: readonly string[] = []): Promise<ProjectFacts> {
  const files = new Set([...Object.keys(data.files), ...extraFiles]);
  const langs = new Map<string, { files: number; lines: number }>();
  for (const f of Object.values(data.files)) {
    if (f.language === "json" || f.language === "markdown" || f.language === "yaml" || f.language === "toml") continue;
    const e = langs.get(f.language) ?? { files: 0, lines: 0 };
    e.files++;
    e.lines += f.lines;
    langs.set(f.language, e);
  }
  const frameworks: Detected[] = [];
  const buildSystems: Detected[] = [];
  const packageManagers: Detected[] = [];
  const entryPoints: { path: string; reason: string }[] = [];
  let monorepo: string | null = null;

  const manifests = [...files].filter((f) => /(^|\/)package\.json$/.test(f) && !f.includes("node_modules/")).slice(0, 12);
  for (const m of manifests) {
    const text = await read(m);
    if (!text) continue;
    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      continue;
    }
    const deps = { ...(pkg["dependencies"] as object | undefined), ...(pkg["devDependencies"] as object | undefined), ...(pkg["peerDependencies"] as object | undefined) } as Record<string, string>;
    for (const [d, n] of Object.entries(NODE_FRAMEWORKS)) if (d in deps) frameworks.push({ name: n, evidence: `${m}: ${d}` });
    for (const [d, n] of Object.entries(NODE_BUILD)) if (d in deps) buildSystems.push({ name: n, evidence: `${m}: ${d}` });
    if (pkg["workspaces"]) monorepo = `${m} declares workspaces`;
    const dir = path.posix.dirname(m) === "." ? "" : `${path.posix.dirname(m)}/`;
    const add = (rel: unknown, reason: string): void => {
      if (typeof rel !== "string") return;
      const p = path.posix.normalize(`${dir}${rel}`.replace(/^\.\//, ""));
      entryPoints.push({ path: p, reason: `${m} ${reason}` });
    };
    add(pkg["main"], "main");
    add(pkg["module"], "module");
    const bin = pkg["bin"];
    if (typeof bin === "string") add(bin, "bin");
    else if (bin && typeof bin === "object") for (const v of Object.values(bin)) add(v, "bin");
    const scripts = (pkg["scripts"] ?? {}) as Record<string, string>;
    for (const key of ["start", "dev"]) {
      const mm = /(?:node|tsx|ts-node|bun|deno run)\s+(?:--[\w-]+(?:=\S+)?\s+)*([\w./-]+\.[cm]?[jt]sx?)/.exec(scripts[key] ?? "");
      if (mm) add(mm[1], `scripts.${key}`);
    }
  }
  if (has(files, "pnpm-lock.yaml") || has(files, "pnpm-workspace.yaml") || extraFiles.includes("pnpm-lock.yaml")) packageManagers.push({ name: "pnpm", evidence: "pnpm-lock.yaml" });
  if (extraFiles.includes("yarn.lock")) packageManagers.push({ name: "Yarn", evidence: "yarn.lock" });
  if (extraFiles.includes("package-lock.json")) packageManagers.push({ name: "npm", evidence: "package-lock.json" });
  if (extraFiles.includes("bun.lockb") || extraFiles.includes("bun.lock")) packageManagers.push({ name: "Bun", evidence: "bun.lock" });
  if (manifests.length && packageManagers.length === 0) packageManagers.push({ name: "npm (assumed: no lockfile found)", evidence: "package.json" });
  if (has(files, "tsconfig.json")) buildSystems.push({ name: "TypeScript project (tsconfig.json)", evidence: "tsconfig.json" });

  const pyText = `${(await read("requirements.txt")) ?? ""}\n${(await read("pyproject.toml")) ?? ""}`.toLowerCase();
  for (const [d, n] of Object.entries(PY_FRAMEWORKS)) if (new RegExp(`(^|[\\s"'\\[,])${d}([\\s"'=<>~!\\],;]|$)`, "m").test(pyText)) frameworks.push({ name: n, evidence: pyText.includes(d) ? "requirements.txt / pyproject.toml" : "" });
  if (has(files, "pyproject.toml") || extraFiles.includes("pyproject.toml")) buildSystems.push({ name: "Python packaging (pyproject.toml)", evidence: "pyproject.toml" });
  if (extraFiles.includes("poetry.lock")) packageManagers.push({ name: "Poetry", evidence: "poetry.lock" });
  else if (pyText.trim()) packageManagers.push({ name: "pip", evidence: "requirements.txt / pyproject.toml" });
  for (const n of ["manage.py", "main.py", "app.py", "__main__.py", "wsgi.py", "asgi.py"]) for (const f of files) if (f === n || f.endsWith(`/${n}`)) entryPoints.push({ path: f, reason: `conventional Python entry file name (${n})` });

  const gradle = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].filter((f) => extraFiles.includes(f) || files.has(f));
  const gtext = (await Promise.all(gradle.map((g) => read(g)))).join("\n");
  if (gradle.length) buildSystems.push({ name: /com\.android\./.test(gtext) ? "Gradle (Android)" : "Gradle", evidence: gradle.join(", ") });
  if (/spring-boot/.test(gtext)) frameworks.push({ name: "Spring Boot", evidence: "Gradle files" });
  if (/com\.android\.(application|library)/.test(gtext)) frameworks.push({ name: "Android", evidence: "Gradle plugin com.android.*" });
  if (extraFiles.includes("pom.xml")) {
    buildSystems.push({ name: "Maven", evidence: "pom.xml" });
    if (/spring-boot/.test((await read("pom.xml")) ?? "")) frameworks.push({ name: "Spring Boot", evidence: "pom.xml" });
  }
  if (has(files, "go.mod") || extraFiles.includes("go.mod")) buildSystems.push({ name: "Go modules", evidence: "go.mod" });
  if (extraFiles.includes("Cargo.toml") || has(files, "Cargo.toml")) {
    buildSystems.push({ name: "Cargo", evidence: "Cargo.toml" });
    const ct = (await read("Cargo.toml")) ?? "";
    for (const [d, n] of [["tokio", "Tokio"], ["actix-web", "Actix Web"], ["axum", "Axum"], ["rocket", "Rocket"]] as const) if (new RegExp(`^${d}\\b`, "m").test(ct)) frameworks.push({ name: n, evidence: "Cargo.toml" });
  }
  if (extraFiles.includes("CMakeLists.txt")) buildSystems.push({ name: "CMake", evidence: "CMakeLists.txt" });
  if (extraFiles.includes("Makefile")) buildSystems.push({ name: "Make", evidence: "Makefile" });
  if (extraFiles.includes("Dockerfile")) buildSystems.push({ name: "Docker", evidence: "Dockerfile" });

  // conventional and code-derived entry points
  for (const f of Object.values(data.files)) {
    if (f.language === "go" && f.notes.some((n) => n === "package main") && f.symbols.some((s) => s.name === "main" && s.kind === "function")) entryPoints.push({ path: f.path, reason: "Go package main with func main" });
    else if (f.language === "rust" && /(^|\/)src\/(main|lib)\.rs$/.test(f.path)) entryPoints.push({ path: f.path, reason: `Rust crate root (${path.posix.basename(f.path)})` });
    else if ((f.language === "java" || f.language === "kotlin") && f.symbols.some((s) => s.name === "main" && (s.kind === "method" || s.kind === "function"))) entryPoints.push({ path: f.path, reason: "defines a main function" });
    else if ((f.language === "c" || f.language === "cpp") && f.symbols.some((s) => s.name === "main" && s.kind === "function")) entryPoints.push({ path: f.path, reason: "defines main()" });
    else if ((f.language === "typescript" || f.language === "javascript") && /(^|\/)src\/(index|main|cli\/index)\.[cm]?[jt]sx?$/.test(f.path)) entryPoints.push({ path: f.path, reason: "conventional entry file name" });
  }
  if (extraFiles.some((f) => f.endsWith("AndroidManifest.xml"))) entryPoints.push({ path: extraFiles.find((f) => f.endsWith("AndroidManifest.xml")) as string, reason: "Android manifest (declares activities)" });
  void graph;
  const seen = new Set<string>();
  const uniq = entryPoints.filter((e) => (seen.has(e.path) ? false : (seen.add(e.path), true)));
  const dedupe = (l: Detected[]): Detected[] => l.filter((d, i) => l.findIndex((x) => x.name === d.name) === i);
  return { languages: [...langs.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.lines - a.lines), frameworks: dedupe(frameworks), buildSystems: dedupe(buildSystems), packageManagers: dedupe(packageManagers), entryPoints: uniq, monorepo };
}
