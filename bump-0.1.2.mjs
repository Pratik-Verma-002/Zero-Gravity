// Run from the repo root:  node bump-0.1.2.mjs
// Sets version 0.1.2 in cli/package.json, website/package.json and website/lib/site.ts,
// and turns "## [Unreleased]" in cli/CHANGELOG.md into "## [0.1.2] - <today>" with the new entries.
// It publishes nothing and touches nothing else.
import { readFileSync, writeFileSync } from "node:fs";

const V = "0.1.2";
const today = new Date().toISOString().slice(0, 10);
const edit = (file, fn) => {
  const before = readFileSync(file, "utf8");
  const after = fn(before);
  if (after === before) console.log(`unchanged  ${file}`);
  else { writeFileSync(file, after); console.log(`updated    ${file}`); }
};

for (const f of ["cli/package.json", "website/package.json"]) {
  edit(f, (s) => s.replace(/("version":\s*")\d+\.\d+\.\d+(")/, `$1${V}$2`));
}
edit("website/lib/site.ts", (s) => s.replace(/(\bversion:\s*")\d+\.\d+\.\d+(")/, `$1${V}$2`));

const added = [
  "- Providers: OpenRouter and Groq; seven providers in total.",
  "- `zg provider setup`: guided setup (provider, hidden key entry, key checked with a read-only request before saving, model picked from the live list). Offered on first run.",
  "- `zg auth set` and `zg auth remove`; `zg auth status` shows where each key comes from (the value is never shown).",
  "- API keys can be saved in the OS key store (macOS Keychain, Linux Secret Service via `secret-tool`, Windows DPAPI). An environment variable always wins. Not available on Termux.",
  "- New chat input: multi-line box with the provider and model shown, Alt+Enter / Ctrl+J for a new line, history, and a `/` command panel that filters as you type.",
  "- Custom Markdown prompt commands (`/name`, `$ARGUMENTS`, `$1`..`$9`, `/commands`), `@file` mentions (`@src/a.ts#10-20`) and `zg run \"prompt\"` for one-shot use.",
];
edit("cli/CHANGELOG.md", (s) => {
  if (s.includes(`## [${V}]`)) return s;
  const start = s.indexOf("## [Unreleased]");
  if (start < 0) { console.log("no [Unreleased] heading found; CHANGELOG left alone"); return s; }
  const next = s.indexOf("\n## [", start + 5);
  let body = s.slice(start, next < 0 ? s.length : next);
  const rest = s.slice(next < 0 ? s.length : next);
  body = body.replace("## [Unreleased]", `## [${V}] - ${today}`);
  const m = /\n### Added\n/.exec(body);
  if (m) {
    body = body.slice(0, m.index + m[0].length) + added.join("\n") + "\n" + body.slice(m.index + m[0].length);
  } else {
    body = body.replace(/\s*$/, "\n") + "\n### Added\n" + added.join("\n") + "\n";
  }
  return s.slice(0, start) + body.replace(/\s*$/, "\n") + (rest ? "\n" + rest.replace(/^\n/, "") : "");
});
console.log(`\nDone. Next: cd cli && npm install && npm run release:check`);
