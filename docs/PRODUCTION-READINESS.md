# Production readiness (Phase 15)

Status key: **PASS** observed in this environment · **CI-PASS** observed in a real GitHub Actions run · **NOT RUN** could not be run here · **OPEN** needs the maintainer.

## Release checklist

| # | Item | Status | Evidence / what is missing |
| --- | --- | --- | --- |
| 1 | Production audit | PASS | Findings below; no unfinished-work markers or stub features found in `cli/src`, `website/app`, `website/lib` |
| 2 | CLI build | PARTIAL | `tsup` could not run here (no network). The same entry bundled with esbuild (splitting, ESM, node22 target) and ran from a packed tarball. **Run `npm run build` in CI/locally.** |
| 3 | Website build | NOT RUN here; CI-PASS on 2026-12-03 (before this phase's small text edits) | Re-run in CI |
| 4 | Type checking | PASS locally; CI-PASS on 8 platform jobs (2026-12-03) | |
| 5 | Linting | NOT RUN here | CI found 56 errors; all were fixed by hand and cannot be confirmed until ESLint runs in CI |
| 6 | Automated tests | PASS locally: 1441/1441 (node:test shim of the vitest suite) | Real vitest has not run on any runner yet |
| 7 | Regression tests | PASS (part of the suite) | |
| 8 | Security tests | PASS (sec-* suites) | |
| 9 | Package contents reviewed | PASS | 73 files, 375 kB packed, 1358 kB unpacked; only `dist/`, README, LICENSE, CHANGELOG, notices, package.json; no maps/tests/env/keys |
| 10 | npm package name verified | **OPEN** | Cannot reach the registry. Run `npm run release:check -- --registry` |
| 11 | Version verified | PASS | 0.1.0 consistent across CLI, website and changelog (`release:check`) |
| 12 | Executable tested | PASS (Linux x64 sandbox, extracted tarball) | A real `npm install -g` from a registry has not been run; CI now does it from the tarball on every matrix job |
| 13 | Termux | UNVERIFIED | |
| 14 | Windows | PARTIAL | CI install + type-check only |
| 15 | Linux | PARTIAL / VERIFIED x64 sandbox | |
| 16 | macOS | PARTIAL | CI install + type-check only |
| 17 | README and docs | PASS | README, cli/README, INSTALLATION, UPGRADING, RELEASING, COMPATIBILITY, SECURITY |
| 18 | Changelog | PASS | `cli/CHANGELOG.md` |
| 19 | GitHub workflows reviewed | PASS (YAML parses) | Not yet run: the new tarball-install step in CI and `release.yml` |
| 20 | Vercel configuration reviewed | PASS | `website/vercel.json`, `docs/VERCEL-DEPLOYMENT.md`; not deployed |
| 21 | Secrets excluded | PASS | Tarball scan; `.env*` ignored; workflows hold no tokens (trusted publishing) |
| 22 | Known limitations documented | PASS | See below |

**The release is NOT ready to publish:** items 2, 3, 5, 10 and the platform rows must pass in CI first.

## Audit findings

1. **No lockfiles are committed** (`cli/`, `website/`). `release.yml` uses `npm ci` and will fail without them; CI falls back to `npm install`. Generate and commit both lockfiles. (Could not be done offline.)
2. **Website PostCSS advisories** (nested under `next`): added `overrides: { "postcss": "^8.5.23" }`. 8.5.23 is the fix version for the latest of the four advisories (GHSA-fxqj-rqcc-2cmp). Unverified until `npm install` + `npm audit --omit=dev` + build run; regenerate the lockfile after.
3. **CLI install reported 5 vulnerabilities (1 low, 1 moderate, 1 high, 2 critical)**; the advisory detail was not in the logs, and the CLI has only four runtime dependencies, so they are probably in dev tooling. Run `npm audit` and `npm audit --omit=dev` in `cli/` and share the output.
4. `eslint` 9.39.5 prints a deprecation notice; upgrade deliberately.
5. Dependency Review fails on repositories without Dependency graph / Advanced Security; the job now runs only on public repositories.
6. GitHub Actions on Node 20 warnings: `checkout` and `setup-node` moved to v5 (not yet run).
7. `zg doctor` still reports "pre-release, not published to npm": correct today; change after the first real publish.
8. No top-level SIGINT/SIGTERM handler or global unhandled-rejection handler (chat handles Ctrl+C itself).
9. No live AI provider has been tested.
10. Code intelligence is text-pattern based.

## Remaining limitations

See `docs/COMPATIBILITY.md`, the Limitations section of the README and `cli/CHANGELOG.md`.
