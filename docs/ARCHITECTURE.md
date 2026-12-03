# Architecture

## Principles

- **Two independent apps.** `cli/` and `website/` share no code or dependencies and build separately.
- **Portable by default.** Only Node.js built-ins for OS interaction. No native modules, no assumption of Bash, systemd or Docker.
- **Pure core, thin edges.** Platform detection and path resolution are pure functions over injected input (`DetectInput`, `PathInput`), so any OS can be simulated in tests without touching the host.
- **No secrets.** Config is validated with a strict schema; credential-looking keys and values are refused; error output is redacted.
- **No surprise execution.** No phase so far runs shell commands or modifies user files.

## CLI (`cli/src`)

| Module | Responsibility |
| --- | --- |
| `cli/` | Entry (`index.ts`, with Node-version guard), program wiring (`program.ts`), error boundary (`main.ts`), `commands/` for `doctor`, `init`, `config`, and `context.ts` (injectable dependencies) |
| `core/` | Version constants, diagnostics (`runDiagnostics`) |
| `platform/` | `detect.ts` (OS, Android vs Termux, arch, Node, shell, terminal) and `paths.ts` (per-OS config directory) |
| `config/` | `schema.ts` (Zod), `keys.ts` (get/set with validation), `manager.ts` (load/save/init) |
| `chat/` | `chat-loop.ts` (readline loop, incremental streaming), `engine.ts` (`runTurn`: completion rules), `runtime.ts` (session provider/model/connection state), `session.ts` (in-memory session + usage), `message.ts`, `slash-commands.ts` (async; commands return data), `output.ts`, `view.ts`, `backends/mock-backend.ts` (tests only, never wired into the CLI) |
| `agent/` | Phase 5 agent engine: planning, validation, dependency resolution, execution, permission gate, tool gateway interface, `execution/fs-gateway.ts`, reporting. See [AGENT.md](AGENT.md) |
| `filesystem/` | Phase 6: path validation, ignore rules, scanner, reader, search, edit engine, diff engine, change planner/applier, backups, permissions. See [FILESYSTEM.md](FILESYSTEM.md) |
| `ui/` | Banner/startup screen, `renderer.ts` (pure data-to-string), `style.ts` (colour palette), `symbols.ts` (Unicode/ASCII), `spinner.ts`, `terminal.ts` (width, TTY, clear) |
| `execution/` | Phase 7: command model, parser, risk policy, validator, executable resolver, process manager, cancellation, output collector, engine, session history. See [EXECUTION.md](EXECUTION.md) |
| `git/` | Phase 8: repository detection, status, diff, log, branches, remotes, conflicts, review ledger, staging/commit planning, approvals, Git runner over the Phase 7 engine, manager facade |
| `memory/` | Phase 9: memory types/schemas, privacy policy (sensitive-text detection), store (atomic writes, backups, recovery), migration, index, search, summary, memory manager, session manager |
| `utils/` | Safe atomic filesystem writes, error types, secret redaction |
| `providers/` | Phase 3. `types.ts` (normalized `StreamEvent`, `ProviderError`...), `backend.ts` (`ChatBackend` + `guardStream`), `registry.ts` (descriptors, status, model catalogs), `secret.ts`, `errors.ts`, `endpoint.ts` (URL/identifier validation), `auth.ts` (env credentials), `http.ts` and `sse.ts` (transport), one folder per adapter (`openai`, `anthropic`, `gemini`, `ollama`, `openai-compatible`) |
| `tools/`, `memory/` | **Extension points only.** Interfaces and doc comments, no behaviour |

### Data flow

`index.ts` (guard) → `main.run` (error boundary) → `buildProgram(ctx)` → command → `ConfigManager` / `runDiagnostics` → output through `ctx.stdout`.

`createContext()` is the single place that touches the real environment (`process.env`, `os.homedir()`), which is what makes the commands testable.

### Chat design

Commands return structured `OutputBlock`s; `ui/renderer.ts` turns them into text. The loop owns I/O only. Control characters are stripped from all displayed text. Slash commands are handled before any provider call and cannot reach one.

### Provider design (Phase 3)

- **One interface.** Everything depends on `ChatBackend { chat(messages, options): AsyncIterable<StreamEvent>; validateConnection(); listModels() }`. Provider wire formats never leave `providers/<name>/`.
- **Completion contract.** `StreamEvent` is `text | usage | error | done`. A turn is complete only on `done` (`chat/engine.ts`); `guardStream` guarantees exactly one terminal event and turns a stream that just ends into `stream-interrupted`. Partial text is display-only and never stored.
- **Transport.** `fetch` with `redirect: "manual"`, header timeout, `AbortSignal` cancellation; retries are decided one layer up, in the stream engine. Streaming bodies are parsed incrementally (`sse.ts`, NDJSON) and cancelled on exit.
- **Credentials.** Read from `env` by `auth.ts` into a `Secret`; revealed only when building a request header. The `fetch` and `env` used are injected through `CliContext`, so unit tests never touch the network or real keys.
- **State.** `ChatRuntime` holds the provider/model selected for the session (never written to config). Config (`schema.ts`, version 2) holds selection and endpoint settings only.
- **Adding a provider.** Implement `ChatBackend`, add a `ProviderDescriptor` to `registry.ts`, add its id to `BUILTIN_PROVIDER_IDS`, and test it with `tests/helpers/fake-fetch.ts`.

### Streaming and context (Phase 4)

- `cli/src/streaming/`: `stream-event.ts` (unified events, runtime validation, ordering), `stream-engine.ts` (adapts any `ChatBackend`; idle timeout, cancellation, bounded retry), `stream-controller.ts` (per-attempt abort + timer lifecycle), `stream-errors.ts` (retry policy), `stream-parser.ts` (SSE/NDJSON re-exports). `chat/engine.ts` `runTurn` is a thin wrapper that maps the final event to a result.
- `cli/src/context/`: `context-builder.ts` (payload + sequence validation), `context-manager.ts` (budget, warnings, calibration, compaction orchestration), `context-policy.ts` / `context-window.ts` (thresholds, budget), `token-counter.ts` (heuristic + calibration), `compaction.ts` (planning, `Compactor` interface, AI and excerpt strategies), `context-errors.ts`.
- `cli/src/ui/stream-renderer.ts`: incremental, resize-aware wrapping. The session (`chat/session.ts`) owns messages, the compaction note and the archive; provider adapters are unchanged.

### Extension plan

- New slash commands are entries in `defaultCommands` (`chat/slash-commands.ts`).
- Tools will be registered in `tools/`, marked `mutating` or not, and gated by `approvalMode`.
- `approvalMode` already exists in the config schema but has no effect until tools exist.

## Website (`website/`)

Next.js App Router, TypeScript, Tailwind CSS v4. Fully static content: no API routes, database or server-side secrets.

- `lib/site.ts` is the single source for the repo URL, site URL, package name and the `npmPublished` flag that controls "coming soon" labels.
- `lib/*.ts` hold content as data (features, roadmap, releases, platforms, docs) so status claims are edited in one place.
- Honest-status rules are encoded in data: `releases` is empty until a real release exists; platforms are labelled tested / simulated / untested.

## Dependencies

CLI runtime: `commander`, `zod`, `chalk`, and (Phase 10) the official `@modelcontextprotocol/sdk` (MIT); no provider SDKs. Everything else is dev tooling (`typescript`, `tsup`, `vitest`, `eslint`, `tsx`).
Website runtime: `next`, `react`, `react-dom`. Styling via `tailwindcss` and `@tailwindcss/postcss`.

## MCP layer (Phase 10)

`cli/src/mcp/` wraps the official SDK: `transport` (argv-only stdio spawn with a small safe environment, Streamable HTTP with same-origin redirects), `client` (one connection), `manager` (connect/refresh/disconnect, no duplicate launches, no auto-reconnect), `permissions` (name-based risk, annotations can only raise it), `tool-adapter` (schema validation, result normalisation), `auth` (OAuth loopback + state check, owner-only token store), `resource-manager`, `prompt-manager`, `service` (shared by CLI and chat) and `catalog/` (18 integrations). The agent reaches it through the `mcp-call` capability and `McpToolGateway` (`agent/execution/mcp-gateway.ts`), modelled on the Git gateway: propose, validate, classify, preview, `/task approve-step`, call once. Only `src/mcp/` imports the SDK.

## Extensions (Phase 11)

`cli/src/extensions/` holds three systems behind one `ExtensionService` (shared by the CLI commands and the chat):

- `skills/`: manifest parser/validator, discovery, loader, registry (precedence, duplicates, dependency and cycle checks), manager (install/update/remove, activation) and 14 built-ins. Guidance is injected by `withGuidance`, which appends fenced *untrusted* text to the first system message of every provider call.
- `plugins/`: manifest, registry (fingerprint check), manager (lifecycle, trust statement, audit), `plugin-process.ts` (the only place that starts a process, argument list, no shell, minimal env, timeouts) and an embedded JSON-lines host that runs inside the plugin process. Plugin tools reach the agent through `PluginToolSource`, a `ToolSource` that shares the MCP gateway's validation, risk, preview and approval pipeline.
- `agents/`: definition schema, registry, `RestrictedGateway` (only removes capabilities), `ConflictGuard`, `CustomAgentManager` (runs with their own `AgentController`, depth/concurrency/time limits) and `Collaboration` (team proposal, review, held assignments).
- `state.ts`/`safe-fs.ts`/`yaml-lite.ts`: atomic writes, backups, damaged-file recovery, audit log, safe archive reading and a restricted YAML subset.

## Security (Phase 13)

`cli/src/security/` is the single decision point. `SecurityEngine.authorize()` is called by `FilesystemManager.apply/restore/readForModel`, `CommandEngine.execute`, `GitManager.apply`, `McpToolGateway` (MCP and plugin tools) and, through `RestrictedGateway`, agent steps (an `AsyncLocalStorage` task context supplies the ceiling and marks requests as the agent's). Order of evaluation: mandatory protections → project policy → mode/level effect → risk, taint, actor → remembered approvals. Every decision and outcome goes to the hash-chained `AuditLog`. The engine is injected with `setSecurity()` (or a gateway option); without it the earlier layers behave exactly as in Phase 12. Full description: [SECURITY-SYSTEM.md](SECURITY-SYSTEM.md).

## Advanced coding (Phase 12)

Eleven modules under `cli/src/`, all behind one `AdvancedService` (`workflows/service.ts`, shared by the CLI commands and the chat; built by `workflows/factory.ts`):

- `intelligence/`: language adapters (`adapters-js|c|web`, `languages.ts` registry), comment/string masking, import graph and cycles (`graph.ts`), project facts, references, architecture summary, `CodeIntel` facade, `ai-assist.ts` (provider call with the untrusted-data rules).
- `indexing/`: scanner (Phase 6 walker and ignore rules), store (one JSON file per project, atomic writes, damaged-file recovery), `Indexer` (incremental by size/mtime then SHA-256, cancellation-safe). `search/`: keyword/symbol search and bounded context retrieval (fenced untrusted).
- `lsp/`: `catalog` (names only), `jsonrpc` framing, `lsp-process.ts` (the only place that starts a server: argument list, no shell, minimal environment), `LspManager` (answers labelled semantic or textual, with fallback).
- `refactoring/`, `debugging/`, `testing/`, `review/`, `dependencies/`, `documentation/`, `workflows/`: analysis and drafting only. Changes become Phase 6 `FileOperation`s staged with `FilesystemManager.plan` and applied only by `AdvancedService.apply` after an explicit approval call.
- Reads use the Phase 6 reader; Git diffs use Phase 8 `GitManager`; no module imports `child_process` except `lsp-process.ts` (`tests/portability.test.ts`).
