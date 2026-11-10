# Architecture

## Principles

- **Two independent apps.** `cli/` and `website/` share no code or dependencies and build separately.
- **Portable by default.** Only Node.js built-ins for OS interaction. No native modules, no assumption of Bash, systemd or Docker.
- **Pure core, thin edges.** Platform detection and path resolution are pure functions over injected input (`DetectInput`, `PathInput`), so any OS can be simulated in tests without touching the host.
- **No secrets.** Config is validated with a strict schema; credential-looking keys and values are refused; error output is redacted.
- **No surprise execution.** Phases 1 and 2 run no shell commands and never modify user files.

## CLI (`cli/src`)

| Module | Responsibility |
| --- | --- |
| `cli/` | Entry (`index.ts`, with Node-version guard), program wiring (`program.ts`), error boundary (`main.ts`), `commands/` for `doctor`, `init`, `config`, and `context.ts` (injectable dependencies) |
| `core/` | Version constants, diagnostics (`runDiagnostics`) |
| `platform/` | `detect.ts` (OS, Android vs Termux, arch, Node, shell, terminal) and `paths.ts` (per-OS config directory) |
| `config/` | `schema.ts` (Zod), `keys.ts` (get/set with validation), `manager.ts` (load/save/init) |
| `chat/` | Phase 2. `chat-loop.ts` (readline loop), `session.ts` (in-memory session), `message.ts`, `chat-backend.ts` (backend interface), `slash-commands.ts` (commands return data, no printing), `output.ts` (output block types), `backends/unconfigured-backend.ts` (the only real backend: always reports "not connected") and `backends/mock-backend.ts` (tests only, never wired into the CLI) |
| `ui/` | Banner/startup screen, `renderer.ts` (pure data-to-string), `style.ts` (colour palette), `symbols.ts` (Unicode/ASCII), `spinner.ts`, `terminal.ts` (width, TTY, clear) |
| `utils/` | Safe atomic filesystem writes, error types, secret redaction |
| `providers/`, `tools/`, `memory/` | **Extension points only.** Interfaces and doc comments, no behaviour |

### Data flow

`index.ts` (guard) → `main.run` (error boundary) → `buildProgram(ctx)` → command → `ConfigManager` / `runDiagnostics` → output through `ctx.stdout`.

`createContext()` is the single place that touches the real environment (`process.env`, `os.homedir()`), which is what makes the commands testable.

### Chat design (Phase 2)

Commands return structured `OutputBlock`s; `ui/renderer.ts` turns them into text. The loop owns I/O only. Backends yield `ChatChunk`s from `send()` with an `AbortSignal`, so Phase 3 can add real providers and incremental rendering without changing the interface. Control characters are stripped from all displayed text. Slash commands are handled before any backend call and cannot reach one.

### Extension plan

- Providers will implement `ChatBackend` and be selected by `defaultProvider` (replacing `UnconfiguredBackend` in `cli/commands/chat.ts`).
- New slash commands are entries in `defaultCommands` (`chat/slash-commands.ts`).
- Tools will be registered in `tools/`, marked `mutating` or not, and gated by `approvalMode`.
- `approvalMode` already exists in the config schema but has no effect until tools exist.

## Website (`website/`)

Next.js App Router, TypeScript, Tailwind CSS v4. Fully static content: no API routes, database or server-side secrets.

- `lib/site.ts` is the single source for the repo URL, site URL, package name and the `npmPublished` flag that controls "coming soon" labels.
- `lib/*.ts` hold content as data (features, roadmap, releases, platforms, docs) so status claims are edited in one place.
- Honest-status rules are encoded in data: `releases` is empty until a real release exists; platforms are labelled tested / simulated / untested.

## Dependencies

CLI runtime: `commander`, `zod`, `chalk`. Everything else is dev tooling (`typescript`, `tsup`, `vitest`, `eslint`, `tsx`).
Website runtime: `next`, `react`, `react-dom`. Styling via `tailwindcss` and `@tailwindcss/postcss`.
