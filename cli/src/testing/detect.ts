import type { CodeIntel } from "../intelligence/code-intel";
import { isTestPath } from "../indexing/indexer";

export interface Framework {
  name: string;
  language: string;
  evidence: string;
  /** Command line text for you to run through approved command execution (/exec). zg never runs it by itself. */
  command: string | null;
}

export interface TestFile {
  path: string;
  cases: number;
  framework: string | null;
}

export interface Coverage {
  source: string;
  totalLinesPct: number | null;
  files: { path: string; linesPct: number }[];
}

export interface TestOverview {
  frameworks: Framework[];
  testFiles: TestFile[];
  /** Source files with no test file by name or by import. Heuristic. */
  untested: string[];
  coverage: Coverage | null;
  notes: string[];
}

const CASE: Record<string, RegExp> = {
  typescript: /^\s*(?:it|test)(?:\.(?:only|skip|each\([^)]*\)))?\s*\(/,
  javascript: /^\s*(?:it|test)(?:\.(?:only|skip|each\([^)]*\)))?\s*\(/,
  python: /^\s*(?:async\s+)?def\s+test_\w+/,
  go: /^func\s+Test\w+\(/,
  rust: /^\s*#\[(?:tokio::)?test\]/,
  java: /^\s*@(?:Test|ParameterizedTest)\b/,
  kotlin: /^\s*@(?:Test|ParameterizedTest)\b/,
};

export async function detectFrameworks(intel: CodeIntel): Promise<Framework[]> {
  const out: Framework[] = [];
  const data = await intel.data();
  const pkgText = await intel.read("package.json");
  if (pkgText) {
    let pkg: Record<string, unknown> = {};
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      /* damaged package.json: no JS detection */
    }
    const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
    const deps = { ...asRecord(pkg["dependencies"]), ...asRecord(pkg["devDependencies"]) } as Record<string, string>;
    const scriptValue = asRecord(pkg["scripts"])["test"];
    const testScript = typeof scriptValue === "string" ? scriptValue : null;
    const pm = (await intel.facts()).packageManagers[0]?.name.split(" ")[0] ?? "npm";
    for (const [dep, name, cmd] of [["vitest", "Vitest", "npx vitest run"], ["jest", "Jest", "npx jest"], ["mocha", "Mocha", "npx mocha"], ["ava", "AVA", "npx ava"], ["@playwright/test", "Playwright", "npx playwright test"], ["cypress", "Cypress", "npx cypress run"]] as const) {
      if (deps[dep]) out.push({ name, language: "javascript/typescript", evidence: `${dep} in package.json`, command: testScript ? `${pm} test` : cmd });
    }
    if (/node\s+(?:--[\w-]+\s+)*--test\b|node:test/.test(testScript ?? "")) out.push({ name: "node:test", language: "javascript/typescript", evidence: "scripts.test uses node --test", command: `${pm} test` });
    if (out.length === 0 && testScript) out.push({ name: "npm test script", language: "javascript/typescript", evidence: `scripts.test = ${testScript.slice(0, 80)}`, command: `${pm} test` });
  }
  const has = (re: RegExp): string | undefined => Object.keys(data.files).find((p) => re.test(p));
  const py = [has(/(^|\/)pytest\.ini$/), has(/(^|\/)conftest\.py$/), (await intel.read("pyproject.toml"))?.includes("pytest") ? "pyproject.toml" : undefined, (await intel.read("requirements.txt"))?.match(/^pytest/im) ? "requirements.txt" : undefined].find(Boolean);
  if (py) out.push({ name: "pytest", language: "python", evidence: py, command: "python -m pytest" });
  else if (Object.values(data.files).some((f) => f.language === "python" && /(^|\/)test_?[\w]*\.py$|_test\.py$/.test(f.path))) out.push({ name: "unittest", language: "python", evidence: "test_*.py files", command: "python -m unittest discover" });
  if (has(/_test\.go$/)) out.push({ name: "go test", language: "go", evidence: "*_test.go files", command: "go test ./..." });
  if (has(/(^|\/)Cargo\.toml$/)) out.push({ name: "cargo test", language: "rust", evidence: "Cargo.toml", command: "cargo test" });
  const pom = await intel.read("pom.xml");
  if (pom && /junit/i.test(pom)) out.push({ name: "JUnit (Maven)", language: "java/kotlin", evidence: "junit in pom.xml", command: "mvn test" });
  for (const g of ["build.gradle", "build.gradle.kts"]) {
    const t = await intel.read(g);
    if (t && /junit|useJUnitPlatform/i.test(t)) out.push({ name: "JUnit (Gradle)", language: "java/kotlin", evidence: `junit in ${g}`, command: "gradle test" });
  }
  return out;
}

export async function discoverTests(intel: CodeIntel, o: { signal?: AbortSignal } = {}): Promise<TestOverview> {
  const data = await intel.data(o.signal);
  const frameworks = await detectFrameworks(intel);
  const testFiles: TestFile[] = [];
  for (const f of Object.values(data.files)) {
    if (!isTestPath(f.path)) continue;
    const re = CASE[f.language];
    if (!re) continue;
    const text = await intel.read(f.path);
    let cases = 0;
    if (text) for (const l of text.split(/\r?\n/)) if (re.test(l)) cases++;
    testFiles.push({ path: f.path, cases, framework: frameworks.find((fw) => fw.language.includes(f.language.slice(0, 4)) || (f.language === "typescript" && fw.language.startsWith("javascript")))?.name ?? null });
  }
  testFiles.sort((a, b) => (a.path < b.path ? -1 : 1));
  const graph = await intel.graph(o.signal);
  const testedByImport = new Set<string>();
  for (const t of testFiles) for (const dep of graph.imports.get(t.path) ?? []) testedByImport.add(dep);
  const testBases = new Set(testFiles.map((t) => stem(t.path)));
  const untested = Object.values(data.files)
    .filter((f) => !isTestPath(f.path) && CASE[f.language] && f.symbols.some((s) => s.kind === "function" || s.kind === "class" || s.kind === "method") && !testedByImport.has(f.path) && !testBases.has(stem(f.path)))
    .map((f) => f.path)
    .sort();
  const coverage = await readCoverage(intel);
  return { frameworks, testFiles, untested, coverage, notes: ["Test cases are counted from text patterns (it/test/def test_/func Test/@Test); parameterized or generated tests may be undercounted.", "'Untested' means no test file with a matching name or an import of the file was found. It is not a coverage measurement.", coverage ? `Coverage figures come from ${coverage.source} (a file produced by your own test run).` : "No coverage report was found (coverage/coverage-summary.json or lcov.info). Run your tests with coverage first; zg does not estimate coverage."] };
}

function stem(p: string): string {
  return (p.split("/").pop() ?? p).replace(/\.(test|spec)(?=\.)/, "").replace(/^test_/, "").replace(/_test(?=\.)/, "").replace(/\.[^.]+$/, "").toLowerCase();
}

export async function readCoverage(intel: CodeIntel): Promise<Coverage | null> {
  const summary = await intel.read("coverage/coverage-summary.json");
  if (summary) {
    try {
      const j = JSON.parse(summary) as Record<string, { lines?: { pct?: number } }>;
      const files = Object.entries(j).filter(([k]) => k !== "total").map(([k, v]) => ({ path: k.replace(/\\/g, "/").replace(`${intel.root.replace(/\\/g, "/")}/`, ""), linesPct: Number(v.lines?.pct ?? 0) }));
      return { source: "coverage/coverage-summary.json", totalLinesPct: j["total"]?.lines?.pct ?? null, files: files.sort((a, b) => a.linesPct - b.linesPct) };
    } catch {
      /* try lcov */
    }
  }
  const lcov = (await intel.read("coverage/lcov.info")) ?? (await intel.read("lcov.info"));
  if (lcov) {
    const files: Coverage["files"] = [];
    let cur: string | null = null;
    let lf = 0;
    let lh = 0;
    let TF = 0;
    let TH = 0;
    for (const l of lcov.split(/\r?\n/)) {
      if (l.startsWith("SF:")) cur = l.slice(3).replace(/\\/g, "/").replace(`${intel.root.replace(/\\/g, "/")}/`, "");
      else if (l.startsWith("LF:")) lf = Number(l.slice(3));
      else if (l.startsWith("LH:")) lh = Number(l.slice(3));
      else if (l === "end_of_record" && cur) {
        files.push({ path: cur, linesPct: lf ? Math.round((lh / lf) * 1000) / 10 : 100 });
        TF += lf;
        TH += lh;
        cur = null;
      }
    }
    return { source: "lcov.info", totalLinesPct: TF ? Math.round((TH / TF) * 1000) / 10 : null, files: files.sort((a, b) => a.linesPct - b.linesPct) };
  }
  return null;
}

export function renderTestOverview(t: TestOverview, o: { analyze?: boolean } = {}): string {
  const out: string[] = [];
  out.push(t.frameworks.length ? "Test frameworks:" : "Test frameworks: none detected", ...t.frameworks.map((f) => `  ${f.name} (${f.language}) - ${f.evidence}${f.command ? `; run: ${f.command}` : ""}`));
  const total = t.testFiles.reduce((n, f) => n + f.cases, 0);
  out.push("", `Test files: ${t.testFiles.length} (about ${total} cases)`);
  for (const f of t.testFiles.slice(0, 40)) out.push(`  ${f.path}  ${f.cases} case${f.cases === 1 ? "" : "s"}`);
  if (t.testFiles.length > 40) out.push(`  … ${t.testFiles.length - 40} more`);
  if (o.analyze || t.untested.length) {
    out.push("", `Source files without a matching test (${t.untested.length}):`, ...t.untested.slice(0, 30).map((p) => `  ${p}`));
    if (t.untested.length > 30) out.push(`  … ${t.untested.length - 30} more`);
  }
  if (t.coverage) {
    out.push("", `Coverage: ${t.coverage.totalLinesPct ?? "?"}% of lines (from ${t.coverage.source}). Lowest files:`, ...t.coverage.files.slice(0, 10).map((f) => `  ${f.linesPct}%  ${f.path}`));
  }
  out.push("", ...t.notes.map((n) => `Note: ${n}`));
  return out.join("\n");
}
