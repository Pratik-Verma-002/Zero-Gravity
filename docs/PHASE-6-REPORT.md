# Phase 6 report: file system and code editing

Status: implemented, awaiting your review. Phase 7 (terminal command execution) has **not** been started.

## 1. Summary
zg can discover a project, show a tree, read and search files, and create/edit/delete/rename/move files inside one workspace folder. Every change is planned without touching disk, shown as a unified diff, and applied only after you approve it. Originals are backed up first and restorable. The Phase 5 agent uses this through `FsToolGateway`; no command execution exists.

## 2. Files created
- `cli/src/filesystem/` (19 files): errors, sensitive-files, path-validator, ignore-manager, file-metadata, file-reader, project-scanner, directory-tree, file-search, diff-engine, code-editor, operations, fs-permissions, backup-manager, change-planner, change-applier, change-preview, filesystem-manager, workspace.
- `cli/src/agent/execution/{change-proposer,fs-gateway}.ts`, `cli/src/chat/fs-commands.ts`, `cli/src/ui/fs-renderer.ts`.
- Tests: `fs-core` (64), `fs-agent` (25), `fs-diff` (17), `fs-chat` (11), `tests/helpers/fs-fixtures.ts`.
- Docs: `docs/FILESYSTEM.md`, this report.

## 3. Files modified
Config (`schema`, `keys`); agent (`agent-state`, `agent-events`, `agent-controller`, `execution/{tool-gateway,execution-result,step-runner,permission-gate,execution-engine}`, `planner/plan-prompts`, `reporting/{progress-reporter,task-summary}`); chat (`agent-commands`, `output`, `slash-commands`, `chat-loop`, `cli/commands/chat`); UI (`renderer`, `agent-renderer`); test helpers and tests (`agent-commands`, `slash-commands`, `portability`); README, `docs/{AGENT,ARCHITECTURE,CONFIGURATION,PLATFORM-SUPPORT,TROUBLESHOOTING}.md`; website roadmap/features/docs text, home badge, roadmap intro. Website layout, GitHub config and unrelated files untouched.

## 4. New dependencies
None. Runtime dependencies remain `commander`, `zod`, `chalk` (enforced by a test). The diff engine is a custom Myers implementation.

## 5. Filesystem capabilities
Workspace detection (explicit or nearest project marker; never home/root automatically); project type detection; deterministic tree; reads with size limit, streamed line ranges, line numbers, binary/encoding detection; literal search by text/name/extension with case modes and caps; gitignore subset + defaults + `.zgignore` + config ignores; metadata hashes.

## 6. Code-editing capabilities
Create, edit (replace-text, replace-lines, insert-lines, delete-lines, replace-file), delete (files), rename, move. Hash-based stale detection, ambiguity and expected-text checks, refusal to empty a file, LF/CRLF/BOM/permission preservation, atomic writes, post-write verification, rollback on failure.

## 7. Diff preview capabilities
`ZERO GRAVITY — CHANGE PREVIEW` with file name, status, +/- counts, coloured unified diff, totals, truncation notes, final-newline markers, "Nothing has been changed yet", approve/reject hints. A 300-round property test applies generated diffs back to verify them.

## 8. Backup and recovery
Backups saved before any edit/delete, under `<zg data dir>/backups/<hash of root>/<op-id>/`, never overwritten, with manifests; `/backups`, `/restore <id>` (preview) and `confirm`. Restore refuses on any conflict and works once per backup. Failures mid-apply roll back.

## 9. Permission system
Categories read_file, search_files, create_file, edit_file, delete_file, rename_file, move_file. Writes can only be `ask` or `deny`; read-only mode denies all. Approval comes only from recorded task state (`/task approve-step`); deletes need `confirm`. Model output can never approve. Phase 5 `PermissionGate` is still in force; command steps are always blocked.

## 10. Security protections
Canonical containment via `path.relative`, re-checked before each operation; traversal, `~`, URL, drive-relative, control-character and device-name rejection; symlink escape and write-through-link refusal; protected secret files (not configurable); `.git`/`node_modules` write protection; secrets redacted; file contents/model text treated as untrusted data; nothing executed; proposals restricted to the step's declared targets.

## 11. Test results (actual)
Full suite: **674 / 674 pass** (Node's built-in runner with a local compatibility shim for the vitest API). Filesystem files: 117 tests. Seven targeted mutations (stale hash, delete confirmation, backup-before-write, symlink containment, write-through-symlink, target list, approval requirement) were each caught; one initial survivor (gateway approval) led to a new test. Type check: no errors in `src`/`tests` (`--noUnusedLocals --noUnusedParameters`).

## 12. Build results (actual)
- esbuild bundle of the CLI succeeds; run through a real pseudo-terminal against a local fake OpenAI-compatible server: `/project`, `/read .env` (refused), plan with read+modify steps, preview, `/task approve-step`, file changed, `/backups`, `/exit` all behaved as specified; exits cleanly after Ctrl+D/Ctrl+C with a pending preview.
- **Not run:** real `vitest`, ESLint, `tsup`, lockfile install (`npm ci`), Next.js website build. This environment has no network, so these could not be installed. The website text changes were checked only by `scripts/check-routes.mjs` (passes) and a type check of the edited lib files.

## 13. Known limitations
Text search is literal (no regex); no hunk-level approval; directories are never deleted; a small race window remains between final check and write; sensitive-file protection is name-based; backups are unencrypted and never pruned automatically; no live-provider testing; edits are limited to UTF-8 text.

## 14. Platform status
Linux: tested (temp dirs and pseudo-terminal). Termux/Android, Windows PowerShell/CMD, macOS: **not run**; code is pure Node built-ins with static portability checks only.

## Boundary
No Phase 7 work, no command execution, no permission bypass, no unrestricted filesystem access.
