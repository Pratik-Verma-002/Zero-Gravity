# Phase 3 report: real AI providers and streaming

Version 0.1.0. Status: **implemented, awaiting your review. Phase 4 has not been started.**

## 1. Architecture assessment (summary)

Phase 2 already had a `ChatBackend` abstraction, structured command output and an injectable context, so Phase 3 extends rather than rebuilds. The old `send(): AsyncIterable<ChatChunk>` interface could not express usage, errors or completion, so it was replaced by `chat(): AsyncIterable<StreamEvent>` (`text | usage | error | done`). `UnconfiguredBackend` became "no backend selected" in the new `ChatRuntime`. Providers use plain `fetch` (no SDKs, no new dependencies).

## 2. What was added

- `cli/src/providers/`: types, errors, `Secret`, endpoint and identifier validation, env-var credentials, SSE/NDJSON transport, HTTP helper, registry, and five adapters (`openai`, `anthropic`, `gemini`, `ollama`, `openai-compatible`).
- `cli/src/chat/`: `engine.ts` (completion rules), `runtime.ts` (session provider/model/connection), async slash commands, incremental streaming in the loop, usage tracking, new output blocks.
- `cli/src/cli/commands/providers.ts`: `providers`, `provider` (interactive / list / status / use), `models`, `auth status|logout`. `doctor` gained a local provider check.
- Config version 2 with in-memory migration from version 1.
- Docs: `PROVIDERS.md`, `CONFIGURATION.md`, `TROUBLESHOOTING.md`; updates to README, INSTALLATION, ARCHITECTURE, PLATFORM-SUPPORT, SECURITY. Website content, roadmap and demo updated.

Dependencies: unchanged (`commander`, `zod`, `chalk`).

## 3. Verified vs not verified

**Verified (run in the development sandbox, Ubuntu 24.04 x64, Node 22.23.4):**

- 326 automated tests pass. They were run through a temporary vitest-to-`node:test` shim because the real `vitest` could not be installed offline; the test files themselves use only vitest APIs and should run unchanged under vitest, but **that has not been confirmed**.
- Type-check of all `src` and `tests` with TypeScript (only the `tsup`/`vitest` config files fail, because those packages are not installed).
- Mutation checks: deliberately breaking (a) the completion rule, (b) redirect refusal, (c) `Secret` redaction makes tests fail (2, 6 and 2 failures); restoring the code returns to the full suite passing.
- A bundle built with esbuild runs: `--version`, `doctor`, `providers`, `provider use/status`, `auth status`, `models`, piped chat, and the full chat in a real pseudo-terminal against a **local fake OpenAI-compatible server** (streaming, multi-turn history of 1 then 3 messages, token usage, Ctrl+C mid-stream, `/usage`, `/history`, Ctrl+D). The fake server saw the expected requests, with no Authorization header because `--no-key` was used.
- Real-socket tests against loopback fake servers: incremental delivery, redirect not followed (second host receives nothing), abort closes the connection, dropped connection reported as interrupted, timeout, refused connection (Ollama `server-unavailable`), 401 with key echoed back by the server is redacted.

**NOT verified:**

- Any live service: OpenAI, Anthropic, Gemini, a real Ollama server, or any real OpenAI-compatible server. The adapters follow the documented wire formats from knowledge; a field name or behaviour may differ in practice. Gated live tests exist (`tests/live-providers.test.ts`) and were **not run** (no keys, no network).
- Bundled model identifiers (`gpt-4o`, `claude-*`, `gemini-2.5-*`...) are from knowledge plus the model names given to this session; they are labelled "known/unverified" and some may be outdated.
- `npm install`, `npm run lint` (ESLint), `npm run build` (tsup) and the real `vitest` run: not possible offline.
- Website: only its data files type-check and `check:routes` passes; a full Next.js build was not possible offline. Content edits are string/data changes.
- Windows PowerShell/CMD, macOS, Termux, ARM64: the environment-variable instructions and behaviour are not tested there. CI (not yet run on GitHub) covers Linux, Windows and macOS.

## 4. Requirement checklist

| # | Requirement | Status |
| --- | --- | --- |
| 1 | Providers: OpenAI, Anthropic, Gemini, Ollama, OpenAI-compatible | Implemented, fake-tested only |
| 2 | Shared `ChatBackend` with `chat()` and `validateConnection()` (plus `listModels()`) | Done |
| 3 | Normalized `StreamEvent` (text, usage, error, done); no reasoning shown | Done; thinking/thought content skipped and tested |
| 4 | Real streaming, AbortController cancellation, cleanup, non-stream fallback | Done and tested (fake and loopback) |
| 5 | Never treat a partial stream as complete | Done: only `done` completes; tested for every adapter |
| 6 | Provider registry with metadata and model catalogs labelled known/live/local | Done |
| 7 | Config v2, Zod, migration, never overwrite | Done and tested |
| 8 | Env-var credentials, no key printing/logging/storing | Done; audited (`reveal()` only builds headers) |
| 9 | Missing-key and per-shell setup docs (Termux, Linux, macOS, PowerShell, CMD) | Docs written; not run on those shells |
| 10 | CLI: `providers`, `provider [list/status/use]`, `models`, `auth status/logout` | Done and tested |
| 11 | Slash: `/provider /model /models /connect /disconnect /usage`; Phase 2 commands kept | Done and tested |
| 12 | History: full ordered, failed/partial never saved, no silent truncation | Done and tested |
| 13 | Normalized errors, no stack traces by default, no auto retry | Done and tested |
| 14 | UI: provider, model, connection state, streaming, "Response complete", usage, cancel | Done; real-pty run |
| 15 | Custom endpoints: HTTPS rule, no credential forwarding, no redirect following | Done and tested |
| 16 | Ollama: reachability, local model list, no auto install/download | Done; fake/loopback only |
| 17 | Deterministic tests; no network/keys; optional gated live tests | Done (live tests not run) |
| 18 | Docs and website updates; tested vs implemented labelled | Done |
| 19 | Boundary: no agents/tools/MCP/memory/execution; npm not published; branding unchanged | Respected |

## 4a. A defect found and fixed during verification

Running the built CLI in a real pseudo-terminal showed that pressing **Ctrl+D while a response was streaming** ended the chat but left the process running (stdin stayed open). It was fixed by releasing stdin when the loop ends, covered by a new test, and all five exit scenarios (after a reply, after a cancel, Ctrl+D mid-stream, cancel then Ctrl+C, `/connect` then `/exit`) were re-run and exit immediately. The simulated-terminal tests alone did not catch it.

## 5. Behaviour decisions you may want to review

- **The user's message is added to history only when the reply completes**, together with that reply. A failed or cancelled turn leaves the history unchanged (so roles stay alternating and nothing partial is stored); the up arrow recalls the message.
- `/provider` and `/model` in chat are **session-only**; `zg provider use` is what saves.
- `/models` queries the provider live (an explicit user action) and falls back to the labelled static list. `zg models` is offline for cloud providers unless `--live`.
- OpenAI requires `[DONE]` to complete; compatible endpoints are also accepted on `finish_reason` (many omit `[DONE]`).
- `ANTHROPIC_BASE_URL`-style overrides are deliberately ignored; only custom endpoints can change hosts.
- Piped EOF lets a running request finish; an interactive Ctrl+D abandons it.

## 6. Known limitations

No live-provider testing; static model lists; no persistent sessions; no multi-line input; token counts are exactly what providers report; Gemini safety blocks surface as a generic invalid-request message; custom endpoints with non-standard parameters or auth are unsupported.

## 7. Next step

Run the live tests with your own keys (`ZG_LIVE_TESTS=1 OPENAI_API_KEY=... npm test -- live-providers`) and `npm install && npm run typecheck && npm run lint && npm test && npm run build` on a machine with network access, and send me the results. I will wait for your explicit approval before starting Phase 4.
