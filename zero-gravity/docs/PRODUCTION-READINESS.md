# Production readiness (Phase 15)

Status key: **PASS** observed in this environment · **CI-PASS** observed in a real GitHub Actions run · **NOT RUN** could not be run here · **OPEN** needs the maintainer.

## Release checklist (state on 2026-12-06)

Evidence is the maintainer's GitHub Actions run after commit "ci: run installed entry point directly on Windows" (all jobs green, as reported by the maintainer; the logs of the final green run were not seen by the assistant) plus local output pasted by the maintainer.

| # | Item | Status | Evidence / what is missing |
| --- | --- | --- | --- |
| 1 | Production audit | PASS | Findings below |
| 2 | CLI build | CI-PASS | tsup build ran in CI and on the maintainer's machine |
| 3 | Website build | CI-PASS | typecheck, lint, route check, build, audit, license check green |
| 4 | Type checking | CI-PASS | all matrix jobs |
| 5 | Linting | CI-PASS | all matrix jobs |
| 6 | Automated tests | CI-PASS | real vitest on Ubuntu x64/ARM64, macOS (Apple Silicon), Windows Server; Node 22 and 24 |
| 7 | Regression tests | CI-PASS | part of the suite |
| 8 | Security tests | CI-PASS | part of the suite |
| 9 | Package contents reviewed | PASS | 73 files, about 385 kB packed, 1.4 MB unpacked; no maps, tests, env files or keys |
| 10 | npm package name verified | PASS (2026-12-06) | `release:check --registry`: "zero-gravity" (unscoped) was REJECTED by npm on 2026-12-06 as too similar to "zerogravity"; the package is now @zero-gravity/zero-gravity (needs the npm organization "zero-gravity"). Names can be taken at any time; it is re-checked at publish |
| 11 | Version verified | PASS | 0.1.0 consistent (`release:check`) |
| 12 | Executable tested | CI-PASS | packed tarball installed into a temporary prefix and run on every matrix job. On Windows the installed entry point is run with `node` directly, not the `zg.cmd` shim |
| 13 | Termux | UNVERIFIED | no device run |
| 14 | Windows | PARTIAL | tests + tarball install green on Windows Server (bash). PowerShell/CMD and the real `zg.cmd` shim not run |
| 15 | Linux | VERIFIED | x64 and ARM64 runners |
| 16 | macOS | VERIFIED (Apple Silicon) | Intel unverified |
| 17 | README and docs | PASS | |
| 18 | Changelog | PASS | `cli/CHANGELOG.md` |
| 19 | GitHub workflows reviewed | PARTIAL | `ci.yml` has run green. `release.yml` (trusted publishing) has never run |
| 20 | Vercel configuration reviewed | PARTIAL | maintainer reports a deployment; not independently verified here |
| 21 | Secrets excluded | PASS | tarball scan in `release:check` and CI |
| 22 | Known limitations documented | PASS | see below |
| 23 | Lockfiles committed | PASS | `cli/package-lock.json`, `website/package-lock.json` |

**Ready to publish only after the maintainer's explicit approval of this checklist.** Nothing has been published, tagged or deployed by the assistant.

## Accepted risks (decision for the maintainer)

- **zod 3.x advisory GHSA-mrhx-c7xc-m3w5** (high; memory exhaustion when validating very large arrays). No 3.x patch exists; the fix is zod 4.6.6+, a breaking upgrade not yet migrated or tested. CI runs `npm run audit:gate`, which fails on any other high/critical production advisory and records this one in `cli/audit-allowlist.json` with a reason and a review date (2027-03-01). zg validates its own configuration and server messages with zod; treat this as a real, documented risk, not a fix.
- **Windows is partially verified** (see item 14).
- **Trusted publishing (OIDC) is configured on npm only after the first publish**; the first release is done manually (`docs/RELEASING.md`).

## Audit findings

1. (Resolved 2026-12-06: lockfiles are committed.) Earlier finding: no lockfiles were committed (`cli/`, `website/`). `release.yml` uses `npm ci` and will fail without them; CI falls back to `npm install`. Generate and commit both lockfiles. (Could not be done offline.)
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
