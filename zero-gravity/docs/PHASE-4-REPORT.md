# Phase 4 report: streaming and context management

Version 0.1.0. Status: **implemented, awaiting your review. Phase 5 (Agent Engine & Task Planning) has not been started.**

## 1. Inspection findings

Phase 3 already normalised every provider into `text | usage | error | done` events with strict completion rules, a `ProviderError` model and cancellation, so Phase 4 extends rather than rewrites it. Gaps found: no unified event layer or ordering/validation of provider events; no idle timeout beyond the connection-header timeout; no retry; no context budget, token estimation or compaction; streamed text was only indented, not wrapped, and ignored terminal width. All five providers and every Phase 1-3 behaviour are kept.

## 2. Implementation summary

- **Streaming engine** (`cli/src/streaming/`): unified events (`stream_start`, `text_delta`, `usage_update`, `stream_retry`, `stream_complete`, `stream_error`, `stream_cancelled`), runtime validation of provider events, ordering state machine, per-attempt controller (cancel + idle timer + cleanup), bounded retry with backoff and `Retry-After`. Tool-call event types are reserved but never produced; `thinking_delta` is deliberately absent. Details: [STREAMING.md](STREAMING.md).
- **Terminal renderer** (`ui/stream-renderer.ts`): word-by-word, resize-aware wrapping with hanging indent, preserved line breaks/indentation, control-character stripping, identical output for any chunking.
- **Context management** (`cli/src/context/`): payload builder with sequence validation, budget/thresholds, heuristic token estimator with per-provider+model calibration from reported usage, manager (warn once per level, refuse oversized requests), extensible `Compactor` interface with an AI-summary and a no-AI excerpt strategy, session archive. Details: [CONTEXT.md](CONTEXT.md).
- **Commands:** `/context`, `/compact [ai|excerpt]`, `/history archive`; `/usage` now lists zg's estimates separately from provider-reported usage; `/clear` also clears compaction state.
- **Config (additive, defaults, validated):** `context.windowSize|warnAtPercent|replyReserve|compaction.enabled|thresholdPercent|keepRecentMessages`, `network.requestTimeoutSeconds|retry.maxAttempts|retry.baseDelayMs`, `systemPrompt` (+ existing `streaming`). Existing config files load unchanged and are not rewritten.

Behaviour changes from Phase 3 (documented): transient failures are now retried (bounded, only before any text, can be disabled); streamed text is word-wrapped; `runTurn`/`TurnResult` gained `attempts`.

## 3. Files

**Created:** `cli/src/streaming/{stream-event,stream-engine,stream-controller,stream-errors,stream-parser}.ts`; `cli/src/context/{context-manager,context-builder,context-window,context-policy,token-counter,compaction,context-errors}.ts`; `cli/src/ui/stream-renderer.ts`; tests `streaming`, `stream-renderer`, `context`, `phase4-chat`, `provider-streaming`, `portability`; docs `STREAMING.md`, `CONTEXT.md`, `PHASE-4-REPORT.md`.

**Modified:** `cli/src/chat/{engine,chat-loop,session,slash-commands,output}.ts`, `cli/src/cli/commands/chat.ts`, `cli/src/config/{schema,keys}.ts`, `cli/src/ui/renderer.ts`; tests `chat-loop`, `slash-commands`, `helpers/harness` (new settings plumbing; two chat-loop tests changed because streamed words now appear at word boundaries and `service-unavailable` is now retried); docs README, SECURITY, ARCHITECTURE, CONFIGURATION, PROVIDERS, TROUBLESHOOTING, PLATFORM-SUPPORT; website `lib/{roadmap,features,docs}.ts`, `app/{page,roadmap/page}.tsx` (roadmap now uses your Phase 4/5 titles; Phases 6-15 remain a provisional outline).

**New dependencies:** none (runtime stays `commander`, `zod`, `chalk`).

## 4. Providers with verified streaming

"Verified" here means **scripted fake transports speaking each provider's documented wire format** (automated, 9 scenarios x 5 providers): ordered streaming, arbitrary byte splitting, interrupted connection, missing completion marker, cancellation closing the connection, 429+Retry-After retry then single delivery, 401 not retried, idle timeout, key never in events. **No provider was tested live** (OpenAI, Anthropic, Gemini, real Ollama, any compatible server): no keys or network were available. Streaming was additionally exercised end to end through a real HTTP socket and a real pseudo-terminal against a local fake OpenAI-compatible server.

## 5. Token counting, budgeting, compaction

- Provider-reported usage is authoritative and tracked separately (prompt/completion/total). Pre-request figures are a heuristic estimate (about 4 ASCII chars/token, 1 token per CJK char, 1 per 2 other non-ASCII chars, plus framing), optionally calibrated per provider+model from reported input tokens (ratio clamped 0.5-2). Always labelled; never exact. Provider-official counters: **not implemented** (interface exists).
- Budget = window (your setting) - reply reserve. Warn at 75%, offer compaction at 85%, refuse above 100% (nothing sent, message kept for editing). Nothing is trimmed silently; the latest user message is never removed.
- Compaction is manual. `/compact` previews; `/compact ai` uses a real request to your provider (sends the older messages; labelled AI-written); `/compact excerpt` keeps your own earlier messages verbatim with no AI (labelled "not a summary"). Failure/cancel changes nothing; recent messages (default 6) are never touched; originals go to an in-memory archive.

## 6. Verification actually run (Ubuntu 24.04 x64, Node 22.23.4, offline sandbox)

| Check | Result |
| --- | --- |
| Baseline before changes | 326 / 326 tests passed |
| All automated tests after Phase 4 | **471 / 471 passed** (145 new). Run through a temporary vitest-to-`node:test` shim: the real `vitest` could not be installed offline. Test files use only vitest APIs but **real vitest has not been run** |
| Type check (`tsc --noEmit`, also with `--noUnusedLocals --noUnusedParameters`) | Clean for `src` and `tests` (only the `tsup`/`vitest` config files cannot be checked: packages not installed) |
| Lint | **Not run** (ESLint not installable offline). Manually grepped for `any` and `this` aliasing: none |
| CLI build | **`tsup` not run.** An esbuild bundle of the same entry point was built and used for the manual runs |
| Dependency install from lockfile | **Not possible**: the repo has no lockfile and the sandbox has no network |
| Website build | **Not run** (Next.js not installable). Data files type-check except for missing `process` types; `scripts/check-routes.mjs` passes |
| Mutation checks | 6 deliberate breakages (retry-after-text, sequence validation, compaction range, idle timer, CR handling, double history insert) each made tests fail; code restored |
| Real pseudo-terminal runs | Retry notice then success, multi-turn history, `/context`, `/compact`, `/compact excerpt`, `/usage`, `/exit`; Ctrl+C mid-stream at 50 columns; five exit scenarios (Ctrl+D after reply, after cancel, mid-stream, Ctrl+C twice, `/exit`): process exited every time |
| CLI regression (bundle) | `--version`, `init`, `config set/get/keys` (including a rejected inconsistent value), `doctor`, `providers`, piped chat, non-streaming against a server that ignores `stream:false` (clean "could not understand" error); an existing user config kept its settings when a new key was saved |
| Termux-compatibility | Static test only (`portability.test.ts`: pure-JS dependencies, no child processes/native modules/full-screen modes, no platform paths in Phase 4 code). **Not run on Termux** |

One real bug was found and fixed during testing: the idle timer was initially `unref`'d, which would let Node exit silently while waiting on a hung provider.

## 7. Known issues and limitations

- No live provider test; non-streaming mode and the Ollama/compatible protocols are verified only against fakes.
- Token estimates are heuristic and can be far off; calibration helps only after a provider reports usage.
- Idle timeout also applies to non-streaming requests, so slow non-streamed generations may need a larger `network.requestTimeoutSeconds`.
- Compaction is manual only; AI summaries can omit details; the archive is in memory only.
- Markdown is displayed as plain text. Text already printed is not reflowed on resize. Some `/context` rows are wider than very narrow terminals and wrap by the terminal.
- `zg doctor` does not yet show the Phase 4 settings.
- Phase 3 docs that said "never retried" were updated; older Phase 3 report text still describes Phase 3 behaviour.

## 8. Platform testing status

| Platform | Status |
| --- | --- |
| Ubuntu x64 | Tested (automated + manual pseudo-terminal) |
| Debian, other Linux, Android Termux, Windows PowerShell, Windows CMD, macOS Intel, macOS Apple Silicon | **Not tested**; code written to be portable (see static checks) |
