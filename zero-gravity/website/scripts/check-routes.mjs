// Verifies every internal link in the source points at a route that exists.
// Runs without any dependencies: `npm run check:routes`.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", "scripts"].includes(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// Static routes: every app/**/page.tsx directory that is not dynamic.
const appDir = path.join(root, "app");
const routes = new Set();
for (const file of walk(appDir)) {
  if (!file.endsWith(`${path.sep}page.tsx`)) continue;
  const rel = path.relative(appDir, path.dirname(file)).split(path.sep).join("/");
  if (rel.includes("[")) continue;
  routes.add(rel === "" ? "/" : `/${rel}`);
}

// Dynamic doc routes come from lib/docs.ts slugs.
const docsSrc = readFileSync(path.join(root, "lib", "docs.ts"), "utf8");
for (const m of docsSrc.matchAll(/slug:\s*"([a-z0-9-]+)"/g)) routes.add(`/docs/${m[1]}`);

const linkPatterns = [
  /href\s*[:=]\s*\{?\s*["'](\/[^"'#?]*)["']/g,
  /href=\{`(\/[^`$#?]*)`\}/g,
];

const problems = [];
let checked = 0;
for (const file of [...walk(path.join(root, "app")), ...walk(path.join(root, "components")), ...walk(path.join(root, "lib"))]) {
  if (!/\.(tsx?|mdx?)$/.test(file)) continue;
  const src = readFileSync(file, "utf8");
  for (const re of linkPatterns) {
    for (const m of src.matchAll(re)) {
      const target = m[1].replace(/\/+$/, "") || "/";
      checked++;
      if (!routes.has(target)) problems.push(`${path.relative(root, file)}: ${m[1]}`);
    }
  }
}

console.log(`Routes found: ${[...routes].sort().join(", ")}`);
console.log(`Internal links checked: ${checked}`);
if (problems.length) {
  console.error("Broken internal links:\n" + problems.map((p) => `  ${p}`).join("\n"));
  process.exit(1);
}
console.log("No broken internal links.");
