# Phase 7 report: Terminal command execution engine

Status: implemented, awaiting review. Phase 8 (Git integration and diff preview) has **not** been started.

## 1. Summary
A command is proposed (typed by you, proposed by the AI, or planned by the agent), parsed and risk-assessed as a whole, shown as a COMMAND PREVIEW, and run only after explicit approval, inside the project folder, with a minimal environment, bounded streaming output, timeout and cancellation. It reuses the Phase 5 review/approval flow and the Phase 6 permission gate; there is no second permission system.

## 2. Files created (`cli/`)
- `src/execution/` (15 files + `errors/`): command-types, command-parser, command-policy, command-validator, command-engine, command-approval, command-result, command-session, command-preview, execution-env, executable-resolver, output-stream, process-manager, cancellation, project-facts, errors/execution-errors.
- `src/agent/execution/`: command-gateway, command-proposer, composite-gateway.
- `src/chat/`: exec-session, exec-commands. `src/ui/`: exec-renderer.
- Tests: `tests/exec-core.test.ts`, `exec-agent.test.ts`, `exec-chat.test.ts`, `helpers/exec-fixtures.ts`.
- Docs: `docs/EXECUTION.md`, this report.

## 3. Files modified
Config (`schema.ts`, `keys.ts`); agent (`agent-state`, `agent-events`, `agent-controller`, execution `tool-gateway`, `execution-result`, `step-runner`, `permission-gate`, `execution-engine`, reporting `progress-reporter`, `task-summary`); UI (`agent-renderer`, `renderer`); chat (`output`, `slash-commands`, `chat-loop`); `cli/commands/chat.ts`; test helpers and `slash-commands`/`portability` tests; docs (README, AGENT, ARCHITECTURE, CONFIGURATION, FILESYSTEM, PLATFORM-SUPPORT, TROUBLESHOOTING); website (`lib/roadmap`, `features`, `docs`, `app/page`, `app/roadmap/page`).

## 4. New dependencies
None. Runtime dependencies remain `commander`, `zod`, `chalk`.

## 5. Supported execution modes
Direct execution (program + argument array, no shell) and opt-in shell mode (`execution.shell = ask`, always needs `confirm`). No `eval`. No stdin.

## 6. Approval workflow
Preview, then `/exec approve [confirm]` or `/task approve-step [confirm]`. One approval is one run of one command; the engine re-verifies permissions, id, fingerprint and risk just before starting. Blocked commands cannot be approved. Agent plans cannot bypass approval; the approval flag comes only from recorded task state or the user's own command.

## 7. Risk classification
Low / Medium / High / Blocked, layered (parser, program tables, subcommands and flags, path arguments, redirects, pipelines), conservative, config can only add blocked programs, AI text never an input. Table in [EXECUTION.md](EXECUTION.md).

## 8. Process management
Spawn without shell, process-group termination (SIGTERM, grace, SIGKILL; Windows `taskkill /t` then `/f`), timeouts, Ctrl+C, max concurrency, duplicate prevention, spawn/not-found/permission error classification, bounded head+tail output, live status and elapsed time, history.

## 9. Security protections
Injection-blocking parser; executables resolved from PATH outside the workspace (planted binaries never picked up); cwd and path-argument containment incl. symlink checks; secret-file blocking; env allowlist with credential filtering; output escape stripping and redaction; fixed limits the AI cannot raise; fingerprint re-check; no logging of secrets.

## 10. Test results (actual)
`node --test` over 30 test files: **839 / 839 passing** (Phase 7 adds about 165 tests; Phases 1-6 regression included). `tsc --noEmit` with `noUnusedLocals`/`noUnusedParameters`: no errors. Mutation checks (removing the id match, confirm requirement, fingerprint check, gateway approval guard, timeout clamp, env filter, shell-deny) are each caught by a test; removing the engine's duplicate check is not, because the process manager independently blocks duplicates (a redundant layer). A real pseudo-terminal run of the esbuild bundle against a local fake provider confirmed: typed and AI-proposed commands preview then run, live stdout/stderr, exit codes, blocked `rm -rf .`, high-risk confirm refusal, Ctrl+C cancellation with no orphan process, agent `run-command` step end to end, and clean exits.

## 11. Build results
Verified offline with the tools that were available: esbuild bundle of the CLI (works), tsx, global `tsc`. **Not run** (no network or package installs here): the real `vitest`, ESLint, `tsup` build, lockfile install (`npm ci`), and the Next.js website build. The test runner used a local vitest-compatible shim. The website route check (`check-routes.mjs`) passed; its TypeScript could not be fully checked without `next` installed.

## 12. Known limitations
Not a sandbox (approved programs can do anything your user can); scripts and package scripts not inspected; check-to-spawn race window; pattern-based redaction; a running command blocks the chat (Ctrl+C is the stop path); no stdin; no Phase 8 git features.

## 13. Platform compatibility
Run and tested on Linux only. Windows (cmd/PowerShell, `.cmd`/`.bat`, `taskkill`), macOS and Termux logic is covered by unit tests with injected platforms, not real runs. See [PLATFORM-SUPPORT.md](PLATFORM-SUPPORT.md).
