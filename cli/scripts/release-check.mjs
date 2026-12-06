#!/usr/bin/env node
// Release preflight. Read-only: it never publishes, tags, bumps versions or changes files.
//   node scripts/release-check.mjs            version / metadata consistency (no build needed)
//   node scripts/release-check.mjs --pack     also inspect the tarball `npm pack --dry-run` would publish (build first)
//   node scripts/release-check.mjs --registry also ask the npm registry about the package name (needs network)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(cliDir, "..");
const args = new Set(process.argv.slice(2));
const results = [];
const check = (id, ok, detail) => results.push({ id, ok, detail });
const read = (p) => readFileSync(p, "utf8");

const pkg = JSON.parse(read(path.join(cliDir, "package.json")));
const site = path.join(root, "website", "lib", "site.ts");
const web = path.join(root, "website", "package.json");

check("name", pkg.name === "@zero-gravity/zero-gravity", `package name is "${pkg.name}"`);
check("version-semver", /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version), `version ${pkg.version}`);
check("bin", pkg.bin?.zg === "./dist/index.js", `bin.zg = ${pkg.bin?.zg}`);
check("type", pkg.type === "module", `type = ${pkg.type}`);
check("engines", /22/.test(pkg.engines?.node ?? ""), `engines.node = ${pkg.engines?.node}`);
check("license", pkg.license === "MIT" && existsSync(path.join(root, "LICENSE")), `license = ${pkg.license}`);
check("repository", typeof pkg.repository?.url === "string" && typeof pkg.bugs?.url === "string" && typeof pkg.homepage === "string", "repository, bugs and homepage are set");
check("no-lifecycle-scripts", !["preinstall", "install", "postinstall"].some((s) => pkg.scripts?.[s]), "no install-time scripts run on the user's machine");
check("runtime-deps-pure-js", Object.keys(pkg.dependencies ?? {}).length > 0, `runtime dependencies: ${Object.keys(pkg.dependencies ?? {}).join(", ")}`);
if (existsSync(web)) check("website-version", JSON.parse(read(web)).version === pkg.version, `website package version ${JSON.parse(read(web)).version}`);
if (existsSync(site)) check("site-version", read(site).includes(`version: "${pkg.version}"`), "website/lib/site.ts version matches");
if (existsSync(site)) check("site-package-name", read(site).includes(`npmPackage: "${pkg.name}"`), "website/lib/site.ts npmPackage matches");
const changelog = path.join(cliDir, "CHANGELOG.md");
check("changelog", existsSync(changelog) && read(changelog).includes(`## [${pkg.version}]`), `CHANGELOG.md has an entry for ${pkg.version}`);
check("notices", existsSync(path.join(cliDir, "THIRD-PARTY-NOTICES.md")), "THIRD-PARTY-NOTICES.md present");
check("readme", existsSync(path.join(cliDir, "README.md")), "cli/README.md present (shown on the npm page)");
const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : null;
if (tag) check("tag-matches", tag === `v${pkg.version}`, `git tag ${tag} vs package version ${pkg.version}`);

if (args.has("--pack")) {
  const entry = path.join(cliDir, "dist", "index.js");
  check("dist-exists", existsSync(entry), "dist/index.js exists (run `npm run build` first)");
  if (existsSync(entry)) {
    check("shebang", read(entry).startsWith("#!/usr/bin/env node"), "dist/index.js starts with the node shebang");
    if (process.platform !== "win32") check("executable-bit-note", true, `mode ${(statSync(entry).mode & 0o777).toString(8)} (npm sets the bin executable bit on install)`);
  }
  let files = [];
  let size = 0;
  let unpacked = 0;
  try {
    const out = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: cliDir, encoding: "utf8", shell: process.platform === "win32" });
    const info = JSON.parse(out)[0];
    files = info.files.map((f) => f.path);
    size = info.size;
    unpacked = info.unpackedSize;
    check("pack-ran", true, `${files.length} files, ${(size / 1024).toFixed(0)} kB packed, ${(unpacked / 1024).toFixed(0)} kB unpacked`);
  } catch (e) {
    check("pack-ran", false, `npm pack --dry-run failed: ${String(e.message).split("\n")[0]}`);
  }
  const bad = files.filter((f) => /(^|\/)(\.env|.*\.map|.*\.pem|.*\.key|.*\.log|.*\.tsbuildinfo)$|^(src|tests|scripts)\//.test(f));
  check("pack-no-junk", bad.length === 0, bad.length ? `unwanted files: ${bad.join(", ")}` : "no source maps, tests, scripts, env files, keys or logs in the tarball");
  const allowed = files.filter((f) => !/^(dist\/|package\.json$|README\.md$|LICENSE$|CHANGELOG\.md$|THIRD-PARTY-NOTICES\.md$)/.test(f));
  check("pack-only-expected", allowed.length === 0, allowed.length ? `unexpected: ${allowed.join(", ")}` : "only dist/, README, LICENSE, CHANGELOG and notices are packed");
  check("pack-size", size < 2 * 1024 * 1024, `packed size ${(size / 1024).toFixed(0)} kB (budget 2048 kB)`);
  const secret = /(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,})/;
  const hits = files.filter((f) => existsSync(path.join(cliDir, f)) && secret.test(read(path.join(cliDir, f))));
  check("pack-no-secrets", hits.length === 0, hits.length ? `secret-like text in: ${hits.join(", ")}` : "no secret-like strings in packed files");
}

if (args.has("--registry")) {
  try {
    const out = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["view", pkg.name, "name", "version", "maintainers", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    check("name-available", false, `"${pkg.name}" ALREADY EXISTS on npm: ${out.replace(/\s+/g, " ").slice(0, 200)}. Pick another name; do not publish over it.`);
  } catch (e) {
    const msg = String(e.stderr ?? e.message);
    check("name-available", /E404/.test(msg), /E404/.test(msg) ? `"${pkg.name}" is not on the registry (free to claim)` : `could not tell: ${msg.split("\n")[0]}`);
  }
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.id.padEnd(22)} ${r.detail}`);
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll checks passed. This does not publish anything.");
process.exit(failed ? 1 : 0);
