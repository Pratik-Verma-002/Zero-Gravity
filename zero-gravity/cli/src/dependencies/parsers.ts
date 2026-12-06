import type { Dep, Locked } from "./types";

const safeJson = (t: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(t);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

export function parsePackageJson(text: string, manifest: string): { deps: Dep[]; scripts: { name: string; command: string }[]; pm: string | null; workspaces: boolean } {
  const j = safeJson(text);
  if (!j) return { deps: [], scripts: [], pm: null, workspaces: false };
  const deps: Dep[] = [];
  for (const [field, group] of [["dependencies", "runtime"], ["devDependencies", "dev"], ["peerDependencies", "peer"], ["optionalDependencies", "optional"]] as const) {
    for (const [name, spec] of Object.entries((j[field] ?? {}) as Record<string, unknown>)) deps.push({ name, spec: String(spec), group, ecosystem: "npm", manifest });
  }
  const scripts = Object.entries((j["scripts"] ?? {}) as Record<string, unknown>).map(([name, command]) => ({ name, command: String(command).slice(0, 300) }));
  const pm = typeof j["packageManager"] === "string" ? String(j["packageManager"]).split("@")[0]! : null;
  return { deps, scripts, pm, workspaces: Array.isArray(j["workspaces"]) || typeof j["workspaces"] === "object" && j["workspaces"] !== null };
}

/** package-lock.json v2/v3 (the `packages` map). Older lockfiles return null. */
export function parsePackageLock(text: string): Locked[] | null {
  const j = safeJson(text);
  const pk = j?.["packages"] as Record<string, Record<string, unknown> | undefined> | undefined;
  if (!pk) return null;
  const out: Locked[] = [];
  for (const [k, v] of Object.entries(pk)) {
    const m = /node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(k);
    if (m && v && typeof v["version"] === "string") out.push({ name: m[1]!, version: v["version"], ecosystem: "npm" });
  }
  return out;
}

export function parseRequirements(text: string, manifest: string): Dep[] {
  const out: Dep[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.replace(/\s+#.*$/, "").trim();
    if (!l || l.startsWith("#") || l.startsWith("-")) continue;
    const m = /^([A-Za-z0-9_.-]+)(\[[^\]]*\])?\s*((?:[<>=!~]=?|===)[^;]*)?/.exec(l);
    if (m) out.push({ name: m[1]!.toLowerCase().replace(/_/g, "-"), spec: (m[3] ?? "*").trim() || "*", group: "runtime", ecosystem: "pypi", manifest });
  }
  return out;
}

/** Reads `dependencies = [...]` and `[tool.poetry.dependencies]` from pyproject.toml without a TOML library (common shapes only). */
export function parsePyproject(text: string, manifest: string): Dep[] {
  const out: Dep[] = [];
  const arr = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(text);
  if (arr) for (const s of arr[1]!.matchAll(/["']([^"']+)["']/g)) out.push(...parseRequirements(s[1]!, manifest));
  const sec = /\[tool\.poetry\.(dev-)?dependencies\]([\s\S]*?)(?=\n\[|$)/g;
  for (let m = sec.exec(text); m; m = sec.exec(text)) {
    for (const l of m[2]!.split(/\r?\n/)) {
      const kv = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"]*)"|\{[^}]*version\s*=\s*"([^"]*)")/.exec(l);
      if (kv && kv[1]!.toLowerCase() !== "python") out.push({ name: kv[1]!.toLowerCase().replace(/_/g, "-"), spec: kv[2] ?? kv[3] ?? "*", group: m[1] ? "dev" : "runtime", ecosystem: "pypi", manifest });
    }
  }
  return out;
}

export function parseGoMod(text: string, manifest: string): Dep[] {
  const out: Dep[] = [];
  const add = (l: string): void => {
    const m = /^\s*([^\s]+)\s+(v[^\s]+)(\s*\/\/\s*indirect)?/.exec(l);
    if (m && !/^(module|go|require|replace|exclude|toolchain)$/.test(m[1]!)) out.push({ name: m[1]!, spec: m[2]!, group: m[3] ? "optional" : "runtime", ecosystem: "go", manifest });
  };
  const block = /require\s*\(([\s\S]*?)\)/g;
  for (let m = block.exec(text); m; m = block.exec(text)) m[1]!.split(/\r?\n/).forEach(add);
  for (const l of text.split(/\r?\n/)) if (/^require\s+[^(\s]/.test(l)) add(l.replace(/^require\s+/, ""));
  return out;
}

export function parseCargoToml(text: string, manifest: string): Dep[] {
  const out: Dep[] = [];
  const sec = /^\[((?:[\w-]+\.)?(dev-|build-)?dependencies)\]([\s\S]*?)(?=^\[|(?![\s\S]))/gm;
  for (let m = sec.exec(text); m; m = sec.exec(text)) {
    const group = m[2] === "dev-" ? "dev" : m[2] === "build-" ? "build" : "runtime";
    for (const l of m[3]!.split(/\r?\n/)) {
      const kv = /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|\{[^}]*?version\s*=\s*"([^"]*)"[^}]*\}|\{.*\})/.exec(l);
      if (kv) out.push({ name: kv[1]!, spec: kv[2] ?? kv[3] ?? "*", group, ecosystem: "cargo", manifest });
    }
  }
  return out;
}

export function parseCargoLock(text: string): Locked[] {
  return [...text.matchAll(/\[\[package\]\]\s*name = "([^"]+)"\s*version = "([^"]+)"/g)].map((m) => ({ name: m[1]!, version: m[2]!, ecosystem: "cargo" }));
}

export function parsePom(text: string, manifest: string): Dep[] {
  const out: Dep[] = [];
  for (const m of text.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const g = /<groupId>([^<]+)</.exec(m[1]!)?.[1]?.trim();
    const a = /<artifactId>([^<]+)</.exec(m[1]!)?.[1]?.trim();
    if (!g || !a) continue;
    const scope = /<scope>([^<]+)</.exec(m[1]!)?.[1]?.trim();
    out.push({ name: `${g}:${a}`, spec: /<version>([^<]+)</.exec(m[1]!)?.[1]?.trim() ?? "(managed elsewhere)", group: scope === "test" ? "dev" : "runtime", ecosystem: "maven", manifest });
  }
  return out;
}

export function parseGradle(text: string, manifest: string): Dep[] {
  const out: Dep[] = [];
  const re = /^\s*(implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly|kapt|annotationProcessor)\s*\(?\s*["']([^"':]+:[^"':]+)(?::([^"']+))?["']/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ name: m[2]!, spec: m[3] ?? "(managed elsewhere)", group: m[1]!.startsWith("test") ? "dev" : "runtime", ecosystem: "maven", manifest });
  return out;
}
