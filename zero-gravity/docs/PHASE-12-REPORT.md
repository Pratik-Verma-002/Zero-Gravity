# Phase 12 report: Advanced coding features

Status: implemented, awaiting review. Phase 13 has NOT been started.

## 1. Features implemented
Code intelligence (project/language/framework/build/entry-point detection, symbols, imports/exports, import graph with loop detection, textual references, architecture summary, relevant-context retrieval), an optional local index, keyword and symbol search, a language-server layer with honest fallback, refactoring (suggestions with evidence, previewed rename), a debugging assistant, test assistance, a rule-based code review engine, dependency analysis, documentation drafts and AI-assisted explain/plan workflows through the existing provider engine.

## 2. New files (cli/)
`src/intelligence/` (12), `src/indexing/` (5), `src/search/` (2), `src/lsp/` (6), `src/refactoring/` (3), `src/debugging/` (4), `src/testing/` (3), `src/review/` (5), `src/dependencies/` (4), `src/documentation/` (2), `src/workflows/` (5: `ai`, `impact`, `service`, `factory`, `index`), `src/cli/adv-context.ts`, `src/cli/commands/advanced.ts`, `src/chat/adv-commands.ts`; tests `adv-intel`, `adv-lsp`, `adv-features`, `adv-cli`, `helpers/adv-fixtures.ts`, `fixtures/mock-lsp-server.mjs`; docs `ADVANCED-CODING.md` and this report.

## 3. Modified files
`config/schema.ts`, `config/keys.ts` (`advanced.*`), `chat/chat-loop.ts`, `chat/slash-commands.ts`, `chat/fs-commands.ts` (`/search --symbol|--index`), `cli/program.ts`, `cli/commands/chat.ts`, `cli/commands/doctor.ts` (index/LSP checks), `tests/portability.test.ts`, `tests/helpers/harness.ts`, README, ARCHITECTURE, CONFIGURATION, PLATFORM-SUPPORT, TROUBLESHOOTING, website `roadmap`, `features`, `docs`, home and roadmap pages.

## 4. New CLI commands
`zg analyze`, `zg search`, `zg index`, `zg explain`, `zg debug`, `zg review`, `zg refactor`, `zg test [discover|analyze|generate]`, `zg docs [generate|explain]`, `zg lsp [status|servers|configure]` with the options in [ADVANCED-CODING.md](ADVANCED-CODING.md).

## 5. New slash commands
`/analyze /explain /debug /review /refactor /test /docs /index /lsp` plus `/search --symbol <name>` and `/search --index <words>`. **Deviation to know about:** `/search` already existed (Phase 6, exact text/file-name search). To avoid breaking it, the old syntax is unchanged and the Phase 12 search uses those two flags. Approval is by `/refactor apply`, `/test apply`, `/docs apply` (and `discard`).

## 6. Tests (actual results)
Full suite, run with the project's `node:test` shim: **1277 tests, 1277 passed, 0 failed** (the Phase 11 suite was 1172; 105 new). New files: `adv-intel` (25: extractors, detection, graph, search, references, context, indexing incl. incremental, ignores, secrets, damaged index, cancellation, limit), `adv-lsp` (17: framing, environment, availability/fallback, mock-server semantic results, diagnostics, rename preview, timeout, cancellation, shutdown), `adv-features` (40: debugging parsers/analysis, review incl. real Git diffs, dependencies, test assistance, refactoring incl. stale/conflict/ambiguity/limits/read-only mode, docs, explain/plan, injection text), `adv-cli` (21: CLI and chat), plus 2 new portability checks. Guard checks by mutation (each made a test fail, then reverted): cancelled-index guard, language-server environment allow-list, rename `expected` line check, evidence redaction, pending-change approval check, semantic/textual labelling.

## 7. Build and type-check
`tsc --noEmit`: clean (apart from the known tsup/vitest config notices). An esbuild production bundle (`--packages=external`) built and ran `zg --help`, `index --status`, `search --symbol`, `lsp status`, `test discover`. Runtime import graph: no cycles (checked with a script). Website: route and link check passed; edited files parse; **its TypeScript check was not run (website dependencies are not installed here)**.

## 8. Platform compatibility
Linux only, for real. Pure Node.js, no native modules, no full-screen mode, plain wrapped text, no `process.env`/shell/network in the new modules (static test). Windows/macOS/Termux path handling is unit-tested as strings where relevant; **not run on those systems**.

## 9. Bugs found and fixed while testing
A cancelled index run could replace a saved index with an empty one (now never saves); JSON keys were reported as "unused exports"; one-line C functions were missed; members of unexported TypeScript classes were marked exported; a `Cannot find module` error was classified as a generic error instead of a dependency problem; the existing `/search` command name clashed with the new one (resolved as above).

## 10. Limitations
Text-pattern analysis, not semantic: dynamic/generated code, macros and reflection are invisible; references and renames without a language server are textual; renames limited to 20 files and 50 lines per file per change set. **Language servers were tested only against a mock**, never against typescript-language-server, pyright, clangd, gopls, rust-analyzer or others; Windows `.cmd` wrappers are not supported. No outdated-version or vulnerability information (needs a registry/advisory source; none is contacted). Coverage only from a report you generate. Unused-code and duplicate findings are evidence-based hints. AI features (explain, `--ai` review, test drafts, plans) are untrusted model output, verified only by being previewed and by your own test run; they were tested with a scripted provider, **not live providers**. Real ESLint, tsup build and Next build were not run (no network); the earlier Phase tooling caveats still apply.

## 11. Incomplete features
Not implemented as automatic edits (offered as text suggestions only): extract function/variable, split module, consolidate duplicates, naming improvements, architecture changes. No `zg refactor` for non-rename edits. Extract/inline via language server code actions is not implemented. Statement-level semantic checks (for example unused variables) need a language server.

## 12. Exact commands to try (in a project folder)
```
zg analyze            zg analyze --dependencies      zg search --symbol main
zg index --status     zg config set advanced.indexing.enabled true && zg index
zg refactor           zg refactor --symbol greet --to salute        # preview only
zg review --staged    zg test analyze                zg docs generate readme
zg lsp status         npm test 2>&1 | zg debug
```
Tests: `cd cli && node --import tsx --test tests/*.test.ts` (or `npm test`).
