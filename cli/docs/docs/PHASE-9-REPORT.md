# Phase 9 report: Memory and session management

Status: implemented, awaiting your review. Phase 10 (MCP integration) has **not** been started.

## 1. Summary
Persistent memory (project notes and global preferences, off until enabled), saved sessions (on by default, local, redacted, retention-aware), automatic session summaries with a safe no-AI fallback, resume with project validation and context-budget integration, search over notes and sessions, redacted Markdown/JSON export and validated import, versioned files with backups, recovery and migration, `zg memory` / `zg sessions` commands, and `/memory` / `/session` / `/sessions` in the chat.

## 2. New files (cli/)
`src/memory/`: `memory-types`, `memory-policy` (sensitive-text detection, limits), `memory-store` (layout, project identity, atomic storage, backups, recovery), `memory-migration`, `memory-index`, `memory-search`, `memory-summary`, `memory-manager`, `session-manager`, `index`. Chat: `src/chat/memory-session.ts` (controller: save as you chat, resume, finalize), `memory-commands.ts`. CLI: `src/cli/memory-context.ts`, `commands/memory.ts`, `commands/sessions.ts`. Tests: `memory-core`, `memory-chat`, `memory-cli`. Docs: `MEMORY.md`, `SESSIONS.md`, `PRIVACY.md`, this report.

## 3. Existing files modified
`config/schema.ts`, `config/keys.ts` (memory.* and sessions.*); `chat/session.ts` (`onMessage`, `restore`, mutable id); `chat/chat-loop.ts` (memory option, system-prompt notes, start-up resume, exit summary); `chat/slash-commands.ts`; `ui/renderer.ts` (goodbye line states whether the session was saved); `cli/program.ts`, `cli/commands/chat.ts` (`launchChat` accepts `resume`); tests `slash-commands`, `cli` (session id normalisation), `portability`, `helpers/harness`; docs (README, CONFIGURATION, ARCHITECTURE, PLATFORM-SUPPORT, TROUBLESHOOTING, AGENT, FILESYSTEM unchanged) and website roadmap/features/docs/badge (Phase 8 marked completed, Phase 9 in progress, Phase 10 = MCP integration).

## 4. New CLI commands
`zg memory [status|list|search|show|add|edit|delete|clear|enable|disable]`; `zg sessions [list|show|resume|search|rename|export|import|delete|cleanup]`. (`add` and `import` are additions beyond your list: without them nothing could be created or imported.)

## 5. New slash commands
`/memory` (+ `list|search|show|add|delete|status|enable|disable|help`), `/session` (+ `new|list|show|resume|rename|summarize|export|delete|help`), `/sessions`.

## 6. Storage architecture
`<data folder>/{global/preferences.json, projects/<id>/{memory.json,index.json}, sessions/<id>/{metadata.json,messages.jsonl,summary.md}, backups/memory/, exports/}`; the data folder is the existing platform config folder. Versioned JSON (`version: 1`), atomic writes, 3 backups, damaged files set aside and recovered, newer-format files never overwritten; project id = hash of the real folder path (case-insensitive on Windows).

## 7. Privacy and security measures
Memory off by default; saving sessions is a documented default that can be turned off and says so at start and exit. Secret patterns are refused in notes and redacted in sessions, summaries and exports (cannot be disabled); owner-only file permissions; project isolation by path; session ids validated (no path traversal); deletes always need confirmation (`--yes` without a terminal); deleting a note purges backups; retention only offers deletion; summaries use only visible messages (no reasoning); saved notes are labelled as context, not commands. No new dependency, no network use in `src/memory`.

## 8. Test results
**975 / 975 passing** (914 earlier + 61 new: 37 memory-core, 13 memory-chat, 10 memory-cli, 1 portability). Caveat: run with the local node:test shim for vitest, not real vitest. Eight mutation checks (redaction before save, resume project check, sensitive refusal, delete confirmation, import overwrite guard, memory-off guard, backup purge, chat delete confirmation) each made tests fail and were reverted. End-to-end with the bundled CLI against a fake local LLM: memory enable/add/refusal/list, a chat that saved and summarised, `sessions list/show/search`, resume with history restored, and refusal from another project. That run found and fixed a bug: piped input typed while the start-up resume ran was lost.

## 9. Build results
`tsc --noEmit` clean apart from the two pre-existing notices (`tsup`, `vitest/config` not installed). **Not run:** real vitest, ESLint, tsup build, lockfile install, Next.js website build (no network). `check-routes` passes. Live providers were not used: AI summaries were exercised only against scripted/fake backends.

## 10. Known limitations
Detection of secrets is pattern-based (see MEMORY.md); files are not encrypted; running agent tasks are not saved or restored; no semantic search; `memory.autoSummarize` is reserved (session summaries use `sessions.autoSummarize`); memory notes can't be edited from the chat (CLI only); resuming selects the earlier provider only if it is ready, and never switches saved settings; an AI summary at exit sends the session to your provider; messages are saved when a turn completes, so a crash loses at most the turn in progress; sessions of a moved/renamed folder are a different project; message files are read whole into memory (64 MB cap).

## 11. Previous phases
All earlier tests still pass unchanged except two intentional test edits: `cli.test.ts` normalises the new session-id start-up line, and `slash-commands.test.ts` adds `memory: null` to its context. The Phase 2 chat banner text, all earlier commands and the provider, context, agent, filesystem, execution and Git code paths are unchanged in behaviour (chat output gains one dim "Session … saved …" line only when run through `zg`).

## Platforms
Real runs: Linux only. Windows, macOS, Termux layouts are produced by pure code and unit-tested with simulated platforms; not run on those systems.
