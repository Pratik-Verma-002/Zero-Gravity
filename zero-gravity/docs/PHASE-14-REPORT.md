# Phase 14 report — Testing, Optimization & Compatibility

## What could and could not be run here
Run: node:test shim of the vitest suite (1437 tests, 0 fail, 0 skip), `tsc --noEmit` (no errors in source or tests; only the missing `tsup`/`vitest` type packages are reported because dependencies cannot be installed in this sandbox), a static import-cycle check (331 files, 0 cycles), bundling with esbuild `--splitting`, and the stress script on generated fixtures.
**Not run (no network / no install):** real vitest, ESLint, tsup, Next build, website typecheck, `npm audit`, `npm outdated`, license check, live providers, real Windows / macOS / Termux / ARM64. These are covered by CI configuration only; no result is claimed.

## Audit findings (prioritised)
1. **Startup cost (high):** the MCP SDK was loaded eagerly for every command. Fixed with lazy imports, a lazy command table and code splitting.
2. **Index rewritten on every search (high):** fixed (persist only on change; 2 s refresh reuse, invalidated by zg's own writes).
3. **Cancellation latency (medium):** directory walk ignored AbortSignal. Fixed.
4. **Dead code (low):** unused functions/tests removed; `noUnusedLocals/Parameters` enabled.
5. **Stale version text (low):** banner, package metadata, website text.
6. No import cycles; no unfinished-work markers in source (rule-definition text in `review/rules.ts` excluded).

## New / changed
`cli/src/cli/{command-table,program-base,lazy-program}.ts`, `program.ts`, `main.ts`, `index.ts`; `commands/doctor.ts` + `sys-checks.ts` (`zg doctor`, `diagnostics`, `version`, `status`, all `--json`, no secret values); MCP lazy loading; `indexing/indexer.ts`, `workflows/service.ts`; `filesystem/project-scanner.ts` + `indexing/scanner.ts` (signal); `tests/phase14.test.ts` (11 new); `scripts/stress.mts`; `.github/workflows/ci.yml`; `docs/COMPATIBILITY.md`, `PLATFORM-SUPPORT.md`; website roadmap/docs text.

## Measurements (2-core sandbox, Node 22.23.4)
See the table in COMPATIBILITY.md: search 237→21 ms (medium), 1360→132 ms (18k files), retrieval 224→4 ms, cancel-to-return ~700→6 ms; bundled `--version` 36 ms, `config list` 80 ms, `--help` 169 ms (before-values for startup were not recorded). 18k-file full build 6.9 s, RSS ~309 MB.

## Security regression
Phase 13 suites (sec-core, sec-integration, sec-cli, sec-redact) pass unchanged; optimizations did not touch authorization paths. Diagnostics tests assert API key values never appear in output.

## Known gaps / not done
- Provider reliability: existing mock tests cover auth, rate limit, timeout, malformed/interrupted streams and retries; no new provider tests were added this phase.
- Top-level SIGINT/SIGTERM graceful shutdown and a global unhandledRejection handler were not added; existing chat Ctrl+C handling is unchanged.
- Website was edited but not built or typechecked here (dependencies absent).
- Website audit gate (`npm audit` level / Next upgrade) and deleting stale `cli/tests/chat-backends.test.ts` are open decisions for you.
- Cross-platform status: see COMPATIBILITY.md — only Ubuntu x64 sandbox is verified.

## Reproduce
`cd cli && npm ci && npm run typecheck && npm run lint && npm test && npm run build && npx tsx scripts/stress.mts large`
