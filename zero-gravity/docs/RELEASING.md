# Releasing

Nothing here runs automatically. **Publishing needs the maintainer's explicit approval of the release checklist** ([PRODUCTION-READINESS.md](PRODUCTION-READINESS.md)).

## 0. Authenticate locally (never paste tokens or OTP codes anywhere else)

```bash
npm login          # opens a browser sign-in; follow the prompts
npm whoami
```

On Termux or a server without a browser, `npm login` prints a URL: open it on any device, sign in there, and the terminal completes the login. Use two-factor authentication on the npm account.

## Package name and scope

The package is `@zero-gravity/zero-gravity` (command `zg`). The unscoped name `zero-gravity` was refused by npm on 2026-12-06 ("too similar to existing package zerogravity"); `release:check --registry` cannot detect that rule, because it only asks whether the exact name exists. A scoped package needs the npm organization `zero-gravity` (free, created at npmjs.com > Add Organization) with your account as an owner, and `npm publish --access public`.

## 1. Preflight (read-only)

```bash
cd cli
npm ci
npm run typecheck && npm run lint && npm test && npm run build
npm run release:check -- --pack --registry   # version/metadata consistency, tarball contents, secrets scan, name availability
npm pack --dry-run                           # lists exactly what would be published
```

`--registry` needs network; a 404 for the name means it is free. If the name exists, stop and choose another (no publishing over someone else's package).

## 2. Version and changelog

Use Semantic Versioning (MAJOR incompatible, MINOR features, PATCH fixes). Update `cli/package.json`, `website/package.json`, `website/lib/site.ts` (`version`) and the `## [x.y.z]` heading in `cli/CHANGELOG.md` together; `release:check` fails if they disagree. `npm version patch|minor|major` can do the package.json part: run it only when you mean to release, because it also creates a git tag when run inside a git repository.

## 3. Publish by hand

```bash
cd cli
npm pack                        # inspect the tarball once more
npm publish --access public     # prepublishOnly re-runs typecheck, lint, tests, build and release:check
git tag v0.1.0 && git push origin v0.1.0
```

Then create a GitHub Release from the tag using the matching CHANGELOG section, set `npmPublished: true` in `website/lib/site.ts`, and only then verify `npm view @zero-gravity/zero-gravity` and `npm install -g @zero-gravity/zero-gravity` on a clean machine.

## Or publish from GitHub Actions

`.github/workflows/release.yml` (manual `workflow_dispatch` on `main`, dry run by default) verifies everything, installs the packed tarball into a clean prefix, then publishes through npm **trusted publishing** (OIDC), so no npm token is stored. One-time setup by the package owner after the first manual publish: npm package settings, Trusted Publisher, GitHub Actions, this repository, workflow `release.yml`, environment `npm-publish`. Create the `npm-publish` environment with required reviewers. **This workflow has not been run, so treat it as untested until a dry run succeeds.**

## Rollback

`npm deprecate @zero-gravity/zero-gravity@<version> "reason"` for a bad release; `npm unpublish` is only allowed in limited cases (within 72 hours or with no dependants). Publish a fixed PATCH version instead.
