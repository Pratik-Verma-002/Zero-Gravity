#!/usr/bin/env node
// Dependency audit gate for the published (production) dependencies.
// Fails on any high or critical advisory that is NOT listed, with a written reason, in audit-allowlist.json.
// An allowlist entry is a recorded risk decision, not a fix; it carries a review date and is printed on every run.
//   node scripts/audit-gate.mjs                 runs `npm audit --omit=dev --json` (needs network)
//   node scripts/audit-gate.mjs --input a.json  reads a saved `npm audit --json` report (used by the tests)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const inputIdx = argv.indexOf("--input");
let raw;
if (inputIdx >= 0) raw = readFileSync(argv[inputIdx + 1], "utf8");
else {
  try {
    raw = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["audit", "--omit=dev", "--json"], { cwd: dir, encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    raw = e.stdout; // npm audit exits 1 when it finds something; the report is still on stdout
    if (!raw) {
      console.error(`npm audit could not run: ${String(e.message).split("\n")[0]}`);
      process.exit(2);
    }
  }
}
const report = JSON.parse(raw);
if (report.error) {
  console.error(`npm audit reported an error: ${report.error.summary ?? JSON.stringify(report.error).slice(0, 200)}`);
  process.exit(2);
}
const allow = JSON.parse(readFileSync(path.join(dir, "audit-allowlist.json"), "utf8"));
const found = new Map(); // advisory id -> { pkg, severity, title }
for (const [name, v] of Object.entries(report.vulnerabilities ?? {})) {
  for (const via of v.via ?? []) {
    if (typeof via !== "object" || !via.url) continue;
    const id = via.url.split("/").pop();
    if (["high", "critical"].includes(via.severity)) found.set(id, { pkg: via.name ?? name, severity: via.severity, title: via.title ?? "" });
  }
}
let failed = 0;
const today = new Date().toISOString().slice(0, 10);
for (const [id, a] of found) {
  const rule = allow[id];
  if (!rule) {
    failed++;
    console.log(`FAIL  ${id}  ${a.severity}  ${a.pkg}: ${a.title}`);
  } else {
    console.log(`ACCEPTED  ${id}  ${a.severity}  ${a.pkg}: ${rule.reason}`);
    if (rule.reviewBy && rule.reviewBy < today) console.log(`WARN  the review date ${rule.reviewBy} for ${id} has passed: decide again (upgrade or renew with a new reason).`);
  }
}
for (const id of Object.keys(allow)) if (!found.has(id)) console.log(`NOTE  ${id} is in audit-allowlist.json but no longer reported: remove it.`);
console.log(failed ? `\n${failed} high/critical advisory(ies) not accepted.` : `\nNo unaccepted high/critical advisories in production dependencies (${found.size} reported, ${[...found.keys()].filter((i) => allow[i]).length} accepted).`);
process.exit(failed ? 1 : 0);
