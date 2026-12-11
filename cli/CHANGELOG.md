# Changelog

All notable changes to ZERO GRAVITY (`zg`) are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/): MAJOR for incompatible changes, MINOR for backwards-compatible features, PATCH for backwards-compatible fixes.

## [0.1.2] - 2026-12-11

### Added
- Providers: OpenRouter and Groq; seven providers in total.
- `zg provider setup`: guided setup (provider, hidden key entry, key checked with a read-only request before saving, model picked from the live list). Offered on first run.
- `zg auth set` and `zg auth remove`; `zg auth status` shows where each key comes from (the value is never shown).
- API keys can be saved in the OS key store (macOS Keychain, Linux Secret Service via `secret-tool`, Windows DPAPI). An environment variable always wins. Not available on Termux.
- New chat input: multi-line box with the provider and model shown, Alt+Enter / Ctrl+J for a new line, history, and a `/` command panel that filters as you type.
- Custom Markdown prompt commands (`/name`, `$ARGUMENTS`, `$1`..`$9`, `/commands`), `@file` mentions (`@src/a.ts#10-20`) and `zg run "prompt"` for one-shot use.
- New welcome screen in interactive chat: header with logo and title, welcome panel with version badge, feature overview, Quick Tips, a glowing input line with a placeholder, five action buttons and a status line tied to the real connection state. It adapts to terminal width and height and has ASCII and no-colour fallbacks. Piped (non-interactive) runs keep the plain startup text.
- `/links` command: shows where the documentation, source and npm package are.

### Fixed
- Startup text and the session line now wrap on narrow terminals (about 40 columns).
- `zg doctor` no longer says "pre-release, not published to npm" (it did in 0.1.0, which is already on npm).

## [0.1.0] - 2026-12-06

First release, published to npm as `@zero-gravity/zero-gravity`. Windows is partially verified, Termux and Intel macOS are unverified; see `docs/COMPATIBILITY.md`. The zod 3.x memory-exhaustion advisory (GHSA-mrhx-c7xc-m3w5) is an accepted, documented risk.

### Added
- Interactive terminal chat with streaming responses, slash commands, context budgeting and manual compaction.
- Providers: OpenAI, Anthropic, Gemini, Ollama and OpenAI-compatible endpoints. API keys come from environment variables only and are never written to zg's files.
- Agent that plans tasks for approval; reviewed file edits with backups and restore; approved terminal commands; Git status, diffs, staging, commits and branches after approval.
- Local memory and saved, resumable sessions with retention, redaction, export and import.
- MCP client (stdio and Streamable HTTP), an integrations catalog, skills, plugins (separate process) and custom agents.
- Advanced coding helpers: analyze, search, index, explain, debug, review, refactor, test and docs, plus optional language-server support.
- Central security and permission system: eight permission levels, protected files, hash-chained audit log, strict/balanced/custom modes.
- `zg doctor`, `zg diagnostics`, `zg version` and `zg status` (all with `--json`; no secret values).

### Performance
- Lazy loading of the MCP SDK and of command modules, plus code splitting; the index is no longer rewritten when nothing changed; indexing cancels promptly on large projects.

### Fixed
- MCP stdio `command` may now be an absolute Windows path (backslashes, spaces); a bare program name must still be one plain word and shell characters are still refused.
- Pressing Ctrl+D while a response streams no longer causes a "readline was closed" error.

### Known limitations
- Verified only on Ubuntu x64 and (through CI) the runners listed in `docs/COMPATIBILITY.md`. Termux, Windows and macOS behaviour is otherwise unverified.
- No live AI provider has been tested; providers are tested against local fake servers.
- Code intelligence is text-pattern based, not a full parser.
