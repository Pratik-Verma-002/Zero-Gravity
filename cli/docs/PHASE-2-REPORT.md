# Phase 2 report: terminal UI and interactive chat

**Status: built and verified as far as the sandbox allows. Awaiting your approval; Phase 3 has not been started.**

## Summary

`zg` and `zg chat` open the same interactive chat. It has a compact Zero Gravity startup screen, a prompt, assistant/notice rendering, a spinner, eight slash commands, in-memory sessions, and graceful Ctrl+C / Ctrl+D handling. No AI provider exists: sending a message shows an explanation and never a fake reply. The website was refreshed (your logo, gold accents, gradient-filled cards, macOS-style red/yellow/green window dots) and its docs updated.

## Files

Created (CLI): `src/chat/{message,session,chat-backend,chat-loop,slash-commands,output}.ts`, `src/chat/backends/{unconfigured-backend,mock-backend}.ts`, `src/cli/commands/chat.ts`, `src/ui/{symbols,terminal,spinner,renderer}.ts`, `src/utils/text.ts`; tests `session`, `slash-commands`, `chat-backends`, `chat-loop`, `ui` and `tests/helpers/harness.ts`.
Modified (CLI): `src/cli/{program,context}.ts`, `src/ui/{style,banner}.ts`, `src/platform/detect.ts` (adds `ZG_ASCII`), `tests/{cli,platform}.test.ts`.
Created (website): `components/{WindowFrame,CopyButton}.tsx`, `public/{logo.webp,mark.webp,og.jpg}`, `app/icon.png` (replaces `icon.svg`).
Modified (website): home, features, installation, roadmap, docs index pages; `layout`, `globals.css`, `Header`, `Footer`, `Logo`, `Terminal`, `ui.tsx`; `lib/{features,roadmap,platforms,docs,site}.ts`.
Docs: README, ARCHITECTURE, INSTALLATION, PLATFORM-SUPPORT, this report.

## Dependencies

None added. The CLI still has three runtime dependencies (commander, zod, chalk) and uses Node's built-in `readline`.

## Verified (Ubuntu 24.04 x64, Node 22.23.4)

- TypeScript typecheck: clean (TypeScript 7.0.2 in the sandbox; the project pins ^5.9).
- 117 automated tests pass, but through a throwaway shim that maps the vitest API onto `node:test` (real vitest could not be installed). A mutation check (breaking slash parsing) made 19 tests fail, so they are not vacuous.
- Bundled build (esbuild stand-in for tsup) runs: `--version`, `--help`, `doctor`, `init`, `config`, `chat`, unknown command.
- Interactive chat in a real pseudo-terminal: startup, messages, every slash command, Ctrl+D, Ctrl+C (clears typed text, then exits), `/exit`, `/clear` (real screen clear), 38-column ASCII/no-colour mode.
- Piped (non-TTY) input: plain output, no escape codes, exits at end of input.
- Website: all 8 page types server-rendered with the real components and the real Tailwind compiler, screenshotted at 1280px and 390px; no horizontal overflow after two fixes found this way. `next/*` were stubbed for this check.

## Not verified

- `npm install`, real `vitest`, `tsup`, `eslint`; `next build`, website typecheck against React/Next types; real Next image handling.
- Windows (PowerShell, CMD), macOS, Termux, Debian, ARM64: not run. Resize handling relies on readline and per-render width reads; not tested in a live terminal resize.
- Spinner animation timing was only unit-tested, not watched on a live request (there is no backend that takes time).
- GitHub Actions, Vercel, npm name availability.

## Known issues and notes

- Phase 1 is shown as "completed" on the website roadmap because you proceeded to Phase 2; change `lib/roadmap.ts` if you disagree.
- Provider status text says "Phase 3" in the CLI. Update it when that phase lands.
- Wide characters may wrap slightly early; there is no multi-line input; `dist/` mock backend is not shipped in the bundle (it is not imported).
- Dependency versions remain unverified against the registry.

## Launch

```bash
cd cli && npm install && npm run build && npm link && zg
```
