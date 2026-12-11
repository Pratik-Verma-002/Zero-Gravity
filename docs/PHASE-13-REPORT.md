# Phase 13 report: security and permission system

Status: implemented, **awaiting review**. Phase 14 has not been started.

## What was built

- **Central engine** (`cli/src/security/`): one `authorize()` decision point with mandatory protections, project policy (restrict-only), three modes, eight independent permission levels, risk/actor/taint rules, agent task ceilings and exact-match remembered approvals.
- **Hooks** in file changes/restores/model reads, command execution (revalidated right before the process starts), Git changes, external tool calls (MCP and plugins, one call point) and agent steps.
- **Approval model**: exact operation, resource, target, exact command, level, risk, reason, consequences, warnings; choices once / deny / cancel / clarify / session / saved.
- **Audit log**: hash-chained JSONL, redacted, retention and rotation, export json/csv, verify.
- **Network validators** (SSRF), **injection tripwire** with session caution, **wider redaction**, **secret scan**.
- **CLI** `zg security …` (status, permissions, policies, protected-paths, grants, revoke, audit, secrets, doctor, reset), **chat** `/security …`, `zg doctor` integration, config keys `security.*`.
- Docs: [SECURITY-SYSTEM.md](SECURITY-SYSTEM.md) plus README, ARCHITECTURE, CONFIGURATION, PLATFORM-SUPPORT, TROUBLESHOOTING; website roadmap, features, docs, badge.

## Gaps found in Phases 1–12 (inspection)

Permission logic was spread over five separate layers (`FsPermissions`, command approval/policy, `GitPermissions`, MCP tool policy, the agent `PermissionGate`) with no shared record, no modes, no audit trail, no network validation, no injection handling beyond fencing, and narrow redaction patterns. The existing one-time approval tokens and fingerprint re-checks were sound and were **kept**; the engine was added on top.

## Files

New: `cli/src/security/{types,policy,engine,grants,approval,audit,network,injection,context,guards,factory,report,index}.ts`, `cli/src/cli/sec-context.ts`, `cli/src/cli/commands/security.ts`, `cli/src/chat/sec-commands.ts`, tests `sec-core`, `sec-integration`, `sec-cli`, `sec-redact`, `helpers/sec-fixtures.ts`, docs `SECURITY-SYSTEM.md`, `PHASE-13-REPORT.md`.
Modified: `filesystem/filesystem-manager.ts`, `execution/command-engine.ts`, `git/git-manager.ts`, `agent/execution/mcp-gateway.ts`, `extensions/agents/agent-permissions.ts`, `config/{schema,keys}.ts`, `utils/redact.ts`, `chat/{chat-loop,slash-commands}.ts`, `cli/{program,adv-context}.ts`, `cli/commands/{chat,doctor}.ts`, `tests/portability.test.ts`, docs and website files.

## Results (actually run, Linux, Node 22)

| Check | Result |
| --- | --- |
| Full suite (node:test with the local vitest shim) | **1426 / 1426 passed** (1277 existing + 149 new), 0 failed, 0 skipped |
| New tests | sec-core 92, sec-integration 26, sec-cli 14, sec-redact 15, portability +2 |
| `tsc --noEmit` | clean (apart from `tsup`/`vitest` modules not installed here) |
| esbuild bundle of `src/cli/index.ts` and run of `zg security status/doctor/secrets/protected-paths/audit`, `zg config set security.mode` | works |
| Phases 1–12 | all earlier tests still pass with the guards wired in |
| Mutation checks | 11 key guards removed one at a time (secret-file deny, ceiling, admin-user-only, taint, command hook, file hook, Git hook, MCP hook, metadata block, project-can't-loosen, audit chain): every one made tests fail; removing the strict-mode "no remember" line in `evaluate` did not, because `approvalFor` enforces the same rule (redundant layer) |

**Not run (cannot be here):** real vitest, ESLint, tsup build, Next.js build and website type-check (website dependencies are not installed), live providers and live MCP services, real Windows/macOS/Termux devices, any penetration test or independent audit.

## Known limitations and remaining risks

1. Not a sandbox: approved commands run with your user's rights.
2. No independent security audit or penetration test was done; the tests are mine.
3. The injection scanner and secret redaction are heuristics; only tool/plugin output is scanned.
4. "Remember for this session" exists in the engine and approval model (tested) but the Phase 5–11 prompts do not offer it yet.
5. Provider and MCP-over-HTTP endpoint checks from earlier phases are not yet routed through the new URL validator; DNS rebinding is not prevented.
6. (Updated in 0.1.2) Keys may live in the OS key store via `zg auth set`; zg has no vault of its own. See PROVIDERS.md.
7. Audit chain is tamper-evident, not tamper-proof; allowed reads are not logged; a failing log write never blocks an operation.
8. Windows file modes/ACLs are not inspected; everything was run on Linux only.
9. Command-to-level 5 (dependency) classification is heuristic.
10. Website audit gate (postcss via next) and the stale `cli/tests/chat-backends.test.ts` in your own repo (from the earlier CI screenshots) are unchanged by this phase.
