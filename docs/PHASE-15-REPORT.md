# Phase 15 report — npm publishing and production release (preparation)

Nothing was published, tagged, deployed or version-bumped.

## First: the CI logs you supplied
All 8 CLI jobs failed at ESLint with the same 56 errors (typecheck had passed; tests/build were skipped). Fixed: 13 expression-statements rewritten as `if` blocks; 9 deliberate control-character regexes got scoped, explained `eslint-disable-next-line` comments; 4 irregular-whitespace characters replaced by `\u` escapes (same character set); 2 useless escapes removed; `any` replaced by `unknown` (dependency parsers, test detection) or one explained suppression (language-server JSON); an ASI-ambiguous `[Symbol.asyncIterator]` call split; the two `.mjs` fixtures got Node globals through a config override for those files only. Website: PostCSS override. Dependency Review: skipped on private repositories. Local result: tsc clean, 1441/1441 tests. ESLint itself could not be run here, so the lint fix is confirmed only by reading each reported location.

## Delivered
- `cli/package.json`: name `zero-gravity` (proposed; availability unverified), repository/homepage/bugs from your repository, keywords, `files`, `publishConfig`, `release:check`/`pack:check` scripts, stronger `prepublishOnly`. No `author` (not confirmed). Source maps are no longer emitted.
- `cli/scripts/release-check.mjs`: read-only preflight (versions, metadata, changelog, tarball contents, secrets scan, optional registry name check).
- `cli/{README,CHANGELOG,THIRD-PARTY-NOTICES}.md`, `cli/LICENSE`.
- First-run screen: when no provider is set up it now says so and points to `zg provider` / `zg auth`.
- CI: tarball built and installed globally into a temp prefix on every matrix job; package checks. Release workflow: verify, install-from-tarball test, trusted-publishing (OIDC) publish of the verified tarball, draft GitHub Release; dry run by default; untested.
- Docs: INSTALLATION (per platform, update/downgrade/uninstall), UPGRADING, RELEASING, COMPATIBILITY (now with real CI evidence), PRODUCTION-READINESS (checklist), SECURITY.
- Website: repository link, package name, roadmap (Phase 14 complete, Phase 15 in progress); still "coming soon" for install.

## Measured here
Packed tarball: 73 files, 375 kB (1358 kB unpacked). Extracted into a temporary prefix with only the production dependency closure (93 packages): `zg --version`, `doctor`, `init`, `config`, piped `chat`, `diagnostics --json` ran; reinstall and removal left the config unchanged; a config with an unknown version is refused and left untouched.

## Not done / needs you
Registry name check, lockfiles, real ESLint/vitest/tsup/Next builds, real `npm install -g`, Termux/Windows/macOS runs, trusted-publisher setup, Vercel deployment. Exact manual commands: `docs/RELEASING.md`.
