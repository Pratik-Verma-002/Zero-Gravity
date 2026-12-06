// Generated-fixture benchmark for indexing, search and context retrieval. Run: npx tsx scripts/stress.mts [small|medium|large|all]
// Fixtures are created under the OS temp folder and deleted afterwards; nothing of yours is read.
import { openAdv } from "../tests/helpers/adv-fixtures";
import { cleanupAll } from "../tests/helpers/fs-fixtures";

type Size = { name: string; files: number; depth: number; bigFileKB: number };
const SIZES: Size[] = [
  { name: "small", files: 60, depth: 3, bigFileKB: 0 },
  { name: "medium", files: 2_000, depth: 5, bigFileKB: 200 },
  { name: "large", files: 12_000, depth: 8, bigFileKB: 900 },
];

function body(i: number): string {
  return `import { helper${i % 50} } from "./h${i % 50}";\nexport interface Thing${i} { id: number; name: string }\nexport function useThing${i}(t: Thing${i}): string {\n  return helper${i % 50}(t.name) + String(t.id);\n}\nexport class Service${i} {\n  run(): number {\n    return ${i};\n  }\n}\n`;
}

function make(size: Size): Record<string, string> {
  const files: Record<string, string> = { "package.json": JSON.stringify({ name: "gen", dependencies: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`dep-${i}`, "^1.0.0"])) }), "tsconfig.json": "{}", ".gitignore": "generated/\n*.log\n" };
  for (let i = 0; i < size.files; i++) {
    const dir = Array.from({ length: 1 + (i % size.depth) }, (_, d) => `d${(i >> d) % 7}`).join("/");
    files[`src/${dir}/m${i}.ts`] = body(i);
  }
  if (size.bigFileKB) files["src/big.ts"] = Array.from({ length: Math.ceil((size.bigFileKB * 1024) / 120) }, (_, i) => `export const v${i} = ${i}; // padding padding padding padding\n`).join("");
  for (let i = 0; i < Math.floor(size.files / 4); i++) files[`node_modules/p${i % 40}/f${i}.js`] = `module.exports=${i};\n`;
  for (let i = 0; i < Math.floor(size.files / 4); i++) files[`generated/g${i}.ts`] = `export const g${i} = ${i};\n`;
  return files;
}

const mb = (n: number): number => Math.round(n / 1048576);
async function run(size: Size): Promise<void> {
  const files = make(size);
  const t0 = performance.now();
  const f = await openAdv({ files, advanced: { indexing: { enabled: true, maxFiles: 100_000 } } });
  const gen = performance.now() - t0;
  const rss0 = process.memoryUsage().rss;
  const idx = f.svc.intel.indexer;
  const a = performance.now();
  const first = await idx.update({ persist: false });
  const build = performance.now() - a;
  const b = performance.now();
  const again = await idx.update({ persist: false });
  const incremental = performance.now() - b;
  const s0 = performance.now();
  let hits = 0;
  for (let i = 0; i < 20; i++) hits += (await f.svc.search(`useThing${(i * 37) % size.files}`)).length > 0 ? 1 : 0;
  const search = (performance.now() - s0) / 20;
  const c0 = performance.now();
  await f.svc.search("Service run", { symbol: false, limit: 20 });
  const ctx = performance.now() - c0;
  // cancellation: abort right after the scan starts
  const ac = new AbortController();
  const c1 = performance.now();
  const p = idx.update({ persist: false, rebuild: true, signal: ac.signal });
  setTimeout(() => ac.abort(), 5);
  await p.catch(() => undefined);
  const cancel = performance.now() - c1;
  const rss1 = process.memoryUsage().rss;
  console.log(JSON.stringify({ size: size.name, files: Object.keys(files).length, indexedFiles: (first as { files?: number }).files ?? null, fixtureMs: Math.round(gen), buildMs: Math.round(build), incrementalMs: Math.round(incremental), searchMsEach: Math.round(search * 10) / 10, searchesWithHits: `${hits}/20`, retrievalMs: Math.round(ctx), cancelToReturnMs: Math.round(cancel), rssBeforeMB: mb(rss0), rssAfterMB: mb(rss1), unchanged: (again as { changed?: number }).changed ?? null }));
}

const which = process.argv[2] ?? "all";
for (const s of SIZES) if (which === "all" || which === s.name) await run(s);
cleanupAll();
