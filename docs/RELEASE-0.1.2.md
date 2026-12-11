# Release checklist: 0.1.2

Done by the maintainer in their own terminal (never by an assistant): version bump, CHANGELOG, `npm publish`, git tag, GitHub release. No credentials or one-time codes are ever pasted into a chat.

## 1. CHANGELOG (replace the `[Unreleased]` heading with `[0.1.2] - <date>` and add the lines below)

```markdown
### Added
- Providers: OpenRouter and Groq; seven providers in total.
- `zg provider setup`: guided setup (provider, hidden key entry, key checked with a read-only request before saving, model picked from the live list). Offered on first run.
- `zg auth set`, `zg auth remove`; `zg auth status` shows where each key comes from (value never shown).
- API keys can be saved in the OS key store (macOS Keychain, Linux Secret Service via `secret-tool`, Windows DPAPI). An environment variable always wins. Not available on Termux.
- New chat input: multi-line box with provider and model shown, Alt+Enter / Ctrl+J for a new line, history, and a `/` command panel that filters as you type.
- Custom Markdown prompt commands (`/name`, `$ARGUMENTS`, `$1`..`$9`, `/commands`), `@file` mentions (`@src/a.ts#10-20`), and `zg run "prompt"` for one-shot use.

### Changed
- Docs and security reports no longer say that keys can only come from environment variables.
```

(Keep the `### Security` and welcome-screen entries already under Unreleased.)

## 2. Version bump (all four must match; `release:check` verifies)

`cli/package.json`, `website/package.json`, `website/lib/site.ts`, CHANGELOG heading. Then in `cli/`:

```bash
npm install
npm run typecheck && npm run lint && npm test
npm run build
npm audit --omit=dev            # expect 0 vulnerabilities
npm run release:check
npm run pack:check              # the tarball must contain dist, README, LICENSE, CHANGELOG, THIRD-PARTY-NOTICES only
```

## 3. Try it before publishing (once, on each system you have)

```bash
npm pack && npm install -g ./zero-gravity-zero-gravity-0.1.2.tgz
zg --version && zg doctor && zg provider setup && zg run "say hello"
```

## 4. Publish and tag (your own terminal, after `npm login`)

```bash
cd cli && npm publish --access public
git tag v0.1.2 && git push origin v0.1.2
```

## What has and has not been verified

- Automated tests, typecheck and lint pass on Linux (the maintainer's run).
- Key stores: macOS and Linux tested only with simulated system tools; Windows DPAPI never run on Windows; Termux has none.
- No provider (including OpenRouter and Groq) tested against its live service.
- The composer was checked in a pseudo-terminal on Linux and on Termux for the welcome screen; other terminals unverified.
