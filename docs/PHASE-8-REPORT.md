# Phase 8 report: Git integration and diff preview

Status: implemented, awaiting your review. Phase 9 (Memory & Session Management) has **not** been started.

## 1. Summary
Real-Git integration on top of the Phase 5/6/7 layers: detection, status, diffs, history, branches, remotes, conflict inspection, change review, named-file staging, approved commits, approved branch create/switch, and agent capabilities `git-read` / `git-change`. No push, pull, fetch, amend, reset, clean, stash, rebase or branch deletion exists.

## 2. Files created (cli/)
`src/git/` (21 modules: errors, text, types, validation, approval, runner, detection, status, diff, log, branch, remote, conflicts, operation, staging, commit, restore, ledger, review, permissions, preview, manager); `src/agent/execution/git-proposer.ts`, `git-gateway.ts`; `src/ui/git-renderer.ts`; `src/chat/git-session.ts`, `git-commands.ts`; tests `git-core`, `git-agent`, `git-chat` and `helpers/git-fixtures.ts`; `docs/GIT.md`, this report.

## 3. Files modified
Config schema/keys (`git.*`); Phase 7 engine (`CommandSource "git"`, `prepareRead`/`executeReadOnly`, validated `extraEnv`, raw stdout collector); Phase 6 `FilesystemManager.setApplyHooks`; agent types, plan validator and prompts, permission gate, tool/composite gateways, step runner, controller, state, events, reporter, summary, renderer; chat loop, slash commands, output blocks, renderer; tests `slash-commands`, `portability`; docs (README, CONFIGURATION, AGENT, ARCHITECTURE, PLATFORM-SUPPORT, TROUBLESHOOTING, FILESYSTEM, EXECUTION); website roadmap/features/docs/badge (Phase 7 completed, Phase 8 awaiting review; later phases renumbered, Phase 9 = Memory & Session Management).

## 4. New dependencies
None (`commander`, `zod`, `chalk` only).

## 5-8. Capabilities
See [GIT.md](GIT.md): Git capabilities (status, diff, log, show, branches, remotes, conflicts), diff review (separation of your changes from zg's, flags for secrets/binary/lock/large), staging/commit workflow (previews, approval, staleness guard, named files only, no unstaged auto-inclusion), branch management (create/switch after approval, dirty-tree refusal, no delete), conflict inspection (markers, AI explanation, resolution via Phase 6 diff).

## 9. Security protections
Narrow read path and fixed write shapes through the Phase 7 engine (no shell, no second command system); environment hardening (no fsmonitor, hooks, gc, prompts, external diff, textconv); argument/path/branch/revision validation; secrets never staged, committed or shown; remote URL credentials stripped; repository text treated as untrusted data; single-use approvals bound to the operation; staleness checks; Phase 6 apply hooks are non-fatal and advisory. Mutation checks (each made tests fail, then reverted): approval-id check, single-use check, secret commit guard, gateway `approved` flag, `extraEnv` validation, URL sanitization.

## 10. Test results
Whole suite: **914 / 914 passing** (839 earlier + 75 new: 62 git-core, 7 git-agent, 5 git-chat, 1 portability). Tests use temporary repositories only. **Caveat:** run with the local node:test shim for vitest, not real vitest (no network). End-to-end: esbuild bundle driven through piped stdin in a temporary repo (status, stage, approve, commit, log, unknown `/git push`); a commit-message quoting bug found there was fixed.

## 11. Build results
`tsc --noEmit`: clean apart from two pre-existing notices (`tsup`, `vitest/config` modules not installed). **Not run:** real vitest, ESLint, tsup build, lockfile install, Next.js website build (no network). Website `scripts/check-routes.mjs` passes. Live providers not tested (commit suggestion and conflict explanation use the scripted backend).

## 12. Known limitations
Repo-defined filter drivers can still run during `git add`; scope is the project folder; ledger is in memory; hooks are intentionally not run for zg's commits; `/git restore` is preview-only; status lists untracked files up to `git.statusMaxFiles`; Git 2.31+ required.

## 13. Platform compatibility
Real runs: Linux only. Windows, macOS and Termux paths are written for (direct spawn, NUL hooks path, no shell) but **not run**.
