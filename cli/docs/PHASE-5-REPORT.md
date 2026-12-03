# Phase 5 report: agent engine and task planning

Version 0.1.0. Status: **implemented, awaiting your review. Phase 6 (File System & Code Editing) has not been started.**

## 1. Summary

An in-memory agent engine that analyses a request with the configured AI provider, produces a validated plan, waits for your approval, then runs the plan in dependency order with progress, pause/resume/cancel, failure handling and a deterministic summary. It uses the real Phase 3 provider through the Phase 4 streaming engine and refuses to start (nothing simulated) when none is connected.

**The most important limit:** zg still has no file or command tools. Phase 5 defines the `ToolGateway` interface (empty now) and a `PermissionGate`. Reasoning-only steps run for real; steps needing file or command capabilities are shown with a warning and end *blocked*. A Phase 5 task never changes a file or runs a command. Full detail: [AGENT.md](AGENT.md).

## 2. New files (`cli/`)

- `src/agent/`: `agent-types`, `agent-state`, `agent-events`, `agent-errors`, `agent-engine`, `agent-controller`
- `src/agent/planner/`: `task-analyzer`, `task-planner`, `plan-prompts`, `structured-request`, `json-extract`, `plan-validator`, `dependency-resolver`, `protected-paths`
- `src/agent/execution/`: `execution-engine`, `step-runner`, `permission-gate`, `tool-gateway`, `execution-result`
- `src/agent/reporting/`: `progress-reporter`, `task-summary`
- `src/chat/agent-commands.ts`, `src/ui/agent-renderer.ts`
- Tests: `tests/agent-planning.test.ts`, `agent-execution.test.ts`, `agent-commands.test.ts`, `tests/helpers/agent-fixtures.ts`
- Docs: `docs/AGENT.md`, this report

Not created from the suggested layout: `agent-runtime.ts`, `execution/execution-state.ts`, `planner/task-decomposer.ts` (their roles are covered by `agent-state.ts`, the controller and the provider-generated plan).

## 3. Modified files

`config/schema.ts`, `config/keys.ts` (`agent.*`), `chat/slash-commands.ts` (new context fields, `/clear` resets tasks), `chat/chat-loop.ts` (controller, live rendering, history entry), `chat/output.ts`, `ui/renderer.ts`, `cli/commands/chat.ts`; tests `slash-commands`, `portability`, `helpers/harness`; docs `README`, `CONFIGURATION`, `ARCHITECTURE`, `PLATFORM-SUPPORT`, `TROUBLESHOOTING`; website `lib/roadmap.ts`, `lib/features.ts`, `lib/docs.ts`, `app/page.tsx`, `app/roadmap/page.tsx`.

## 4. New dependencies

None. Runtime dependencies remain `commander`, `zod`, `chalk`.

## 5. Agent architecture

`AgentController` (session API) → `AgentEngine` (analyse → plan → validate → repair) and `ExecutionEngine` (ready-step loop) → `StepRunner` (provider for reasoning steps, `ToolGateway` for capability steps) behind `PermissionGate`. One `AgentEventBus`; the chat UI subscribes. `TaskState` owns all status transitions.

## 6. Planning capabilities

Analysis of objective, category (8 supported), outcome, files, requirements, constraints, risks, missing info, completion criteria, and whether file changes are needed at all; clarifying questions; plans from the request (not templates) with id, title, description, status, dependencies, expected result, risk, completion criteria; Zod schemas plus rule validation (duplicates, unknown/self dependencies, cycles, step limit, weak criteria, unsafe targets, read-only categories, missing verification, risk floors); bounded provider correction; revision that keeps completed work.

## 7. Execution capabilities

Deterministic dependency order, one step at a time, no duplicate execution, statuses pending/ready/running/completed/failed/blocked/skipped/cancelled, failure → blocked dependants, retry (confirmed, max 3 attempts per step, re-approval for changing steps), pause/resume (Ctrl+C or step-by-step), cancel, progress model and display, event stream, honest summary.

## 8. Approval workflow

Plan shown first (steps, risks, steps that may change files, blocked steps); `approve`, `approve step-by-step`, `revise`, `reject`, `cancel`; per-step `approve-step` / `skip-step`; `approvalMode` enforced by the gate (`ask`, `auto-edit`, `read-only`); commands always need their own approval.

## 9. Security protections

Model output is untrusted and validated; no path from model text to a shell or filesystem (the agent code imports neither, checked by a test); structured gateway requests only; protected/absolute/traversal paths rejected at validation and again at the gate; secrets redacted from requests, prompts and results; user text and prior results fenced as data; size and step limits; single-flight operations.

## 10. Test results (actual)

- Full suite: **556 / 556 passing** (Phase 5: 84 new tests across planning, execution and commands, plus portability and agent-config checks; Phases 1-4 tests unchanged and passing).
- `tsc --noEmit` with `--noUnusedLocals --noUnusedParameters`: no errors.
- Mutation checks (temporarily breaking code; tests must fail): cycle detection removed, permission gate bypassed, plan-approval check removed, capability-unavailable check removed. All four were caught. Two initially survived, which led to two extra tests.
- Real-terminal (pty) runs of the bundled CLI against a local fake OpenAI-compatible server: plan → `/plan` → approve → three steps streamed → summary → `/tasks`; step-by-step; Ctrl+C pause then `/task resume`; five exit scenarios (after task, paused, mid-step, while planning, `/exit`) all exited with status 0.
- Bugs found by those runs and fixed: a failed analysis was described as "a step failed" and offered an impossible retry; `/task revise` after that failure crashed the state machine; the blocked-step warning listed capabilities the step did not need.

## 11. Build results

- Verification bundle with esbuild: success, `zg --version` prints 0.1.0.
- `npm install` from a lockfile, the real `tsup` build, real `vitest`, ESLint and the Next.js website build **could not be run**: the environment is offline and the repo has no lockfile. Tests ran through a `node:test` shim for `vitest`. The website was only checked with `scripts/check-routes.mjs` (no broken internal links).

## 12. Known limitations

See [AGENT.md](AGENT.md#known-limitations). In short: no file/command tools yet; plan quality depends on the model; no project reading during planning; in-memory only; commands run one at a time; an interrupted step restarts from its beginning; no live-provider testing.

## 13. Platform status

Linux only was exercised (offline, mock providers, fake server, pty). Nothing was run on Termux, Windows or macOS; a static test checks that agent code has no platform-specific paths, process spawning or filesystem access.
