# Platform support

See [COMPATIBILITY.md](COMPATIBILITY.md) for the current verified / partially verified / unverified matrix (Phase 14). The table below is older and kept for history.

"Designed for" means the code uses portable APIs and handles the platform's conventions. It does **not** mean tested. This table records only what has actually been done.

| Platform | Status | Evidence |
| --- | --- | --- |
| Ubuntu 24.04, x64 | **Tested on a real system** | All CLI commands run; interactive chat run in a real pseudo-terminal (Ctrl+C, Ctrl+D, /clear, narrow width, ASCII and no-colour modes); 326 automated tests pass (development sandbox, Node 22.23.4); streaming chat run in a real pseudo-terminal against a local fake provider server |
| Debian | Not tested | Expected to behave like Ubuntu |
| Other Linux | Not tested | |
| Linux ARM64 | Not tested | Architecture detection has a simulated unit test |
| Android Termux | Simulated only | Detection (`TERMUX_VERSION`, `PREFIX`, platform `android`) and config path are unit-tested with fake environments. **Needs a real-device run.** |
| Windows 10/11 (PowerShell, CMD) | Simulated only | Win32 path and APPDATA logic unit-tested with fake input. CI matrix includes `windows-latest` (not yet run). Shell detection is a heuristic. |
| macOS Intel / Apple Silicon | Simulated only | Paths and arch logic unit-tested with fake input. CI matrix includes `macos-latest` (not yet run). |

## Test types

- **Simulated:** tests named `[SIMULATED]` pass fake environment data into pure functions. They validate logic only.
- **Actual:** tests named `[ACTUAL host]` and every filesystem test run against whatever machine executes them. The CI matrix (Linux, Windows, macOS) will provide real results for those three once the repository is on GitHub.

## Verifying on your device

```bash
zg doctor --json
```

Please attach the output to a bug report or a compatibility report, especially from Termux, ARM64 and Windows.

## Interactive chat notes

The chat avoids full-screen/alternate-screen modes and raw escape strings (it uses readline helpers), which is intended to keep it reliable in Termux and over SSH. That is a design intent, not a test result. Key handling for Ctrl+C/Ctrl+D is covered by tests using an in-memory terminal ([SIMULATED]) and by a manual run in a real Linux pseudo-terminal. It has not been run in Windows PowerShell/CMD, macOS or Termux.

## Termux notes

- Install Node with `pkg install nodejs-lts`. Termux's own `HOME` is used for the config path (`~/.config/zero-gravity`).
- Node builds on Termux may report `process.platform` as `android`; both that and Termux environment variables are handled, but this is unverified on a device.

## AI providers (Phase 3)

Provider code uses only Node's built-in `fetch`, so there are no platform-specific parts. All five adapters are tested with fake responses and a loopback test server on Ubuntu x64 only. **No live provider (OpenAI, Anthropic, Gemini, a real Ollama server, or a third-party compatible server) has been tested on any platform.** Setting environment variables on Termux, Windows PowerShell, Windows CMD and macOS is documented in [PROVIDERS.md](PROVIDERS.md) but has not been run on those systems.

## Streaming and context (Phase 4)

All Phase 4 code uses only Node built-ins (`fetch`, streams, `AbortController`, `readline`), pure-JavaScript dependencies and no process spawning, native modules or full-screen terminal modes; `tests/portability.test.ts` checks this statically. That is a **code check, not a test on those systems**.

| Platform | Phase 4 status |
| --- | --- |
| Ubuntu / Linux x64 | Automated tests and manual pseudo-terminal runs (streaming, Ctrl+C, Ctrl+D, retry, `/context`, `/compact`, 50- and 80-column output) |
| Android Termux, Debian, Windows PowerShell, Windows CMD, macOS Intel, macOS Apple Silicon | **Not tested** |

### Termux usage

```bash
pkg install nodejs-lts
export OPENAI_API_KEY="..."        # or ANTHROPIC_API_KEY / GEMINI_API_KEY; add to ~/.bashrc to keep it
zg provider use openai
zg                                  # chat
```

- Narrow screens are fine: wrapping follows the terminal width. If symbols look broken, `zg config set theme mono`.
- Use the on-screen keyboard's Ctrl key for Ctrl+C (cancel) and Ctrl+D (exit).
- For a model on the same phone or LAN, `zg provider use ollama --endpoint http://127.0.0.1:11434`. Allow more time for slow devices: `zg config set network.requestTimeoutSeconds 300`.
- Android may suspend Termux in the background, which drops the connection; zg reports an interrupted reply and does not save it. Acquire the Termux wakelock for long replies.

## File system (Phase 6)

File code uses only `node:fs`, `node:path`, `node:crypto`; no child processes or native modules (`tests/portability.test.ts`). Atomic writes use a temp file and rename in the same folder. Mode/permission preservation is best-effort on Windows. Backups live in the zg data directory. Tested on Linux only (temp directories, pseudo-terminal). **Not run on Termux, Windows or macOS.** See [FILESYSTEM.md](FILESYSTEM.md#termux--android).

## Command execution (Phase 7)

Written for Linux, macOS, Windows (PowerShell/CMD) and Termux, but **only run on Linux**. Windows `.cmd`/`.bat` handling, `taskkill` tree termination, Termux detection and macOS paths are covered by unit tests with injected platforms ([SIMULATED]), not by real runs. Programs are started directly, never through bash, so the same command works wherever the program exists. On Termux, programs come from `$PREFIX/bin`; zg does not install anything. Needs real-device and CI runs.

## Git (Phase 8)

Uses the real `git` (2.31+) started directly, never through a shell, so it behaves the same on Linux, macOS, Windows and Termux (`pkg install git`). Hardening uses `/dev/null` or `NUL` for the hooks path by platform. Git code uses no `node:fs`, `process.env` or `child_process` (`tests/portability.test.ts`). Tested on Linux with real temporary repositories only. **Not run on Windows, macOS or Termux.** See [GIT.md](GIT.md#platform-notes-and-termux).

## Memory and sessions (Phase 9)

The data folder comes from the existing platform logic (`ZG_CONFIG_DIR`, `$XDG_CONFIG_HOME` or `~/.config` on Linux and Termux, `~/Library/Application Support` on macOS, `%APPDATA%` on Windows); memory code takes that folder as an argument and joins paths with the target platform's own rules (`tests/memory-core.test.ts` checks Windows, macOS and Termux layouts as pure strings; `tests/portability.test.ts` checks no hard-coded paths, environment or network use). Project identity compares Windows paths case-insensitively. No editor or full-screen mode is needed, so it works in Termux. Run for real on **Linux only**; Windows, macOS and Termux are **not run**. See [PRIVACY.md](PRIVACY.md#termux-android).

## MCP (Phase 10)

Stdio servers are started directly (no shell) from an absolute path or an absolute `PATH` entry; Windows `PATHEXT`, Windows/Termux base environment lists and the Termux hint (`pkg install nodejs`) are covered by unit tests with injected platforms ([SIMULATED]). OAuth on Termux prints a copyable URL and accepts the pasted callback URL; no browser is launched by zg. Run for real on **Linux only**, against local mock servers. **Not run on Windows, macOS or Termux, and not run against any live vendor server.** `src/mcp` has no `child_process`/`process.env` (`tests/portability.test.ts`); the SDK itself spawns the child.

## Agent tasks (Phase 5)

The agent code uses only Node built-ins and the existing dependencies, spawns no processes and uses no native modules or full-screen modes; `tests/portability.test.ts` checks this statically. Task output is plain wrapped text with an ASCII fallback. Tested on Linux only (offline, mock providers and a fake local server through a pseudo-terminal). **Not run on Termux, Windows or macOS.**

## Extensions (Phase 11)

Skills, plugins and agents use the same data folder on every platform; the layout is unit-tested for Linux, macOS, Windows and Termux paths. Plugin isolation uses Node.js's permission model where the installed Node.js has it (verified on Linux, Node 22 only). Not run on real Windows, macOS or Termux devices. Termux is detected separately from Android; see [EXTENSIONS.md](EXTENSIONS.md).

## Security (Phase 13)

Pure Node.js, no native modules. Permission checks use the same path handling as Phase 6. Owner-only file modes (audit log, saved approvals) are applied and checked on Linux, macOS and Termux; **on Windows file modes do not exist and zg does not inspect ACLs**, so `zg security doctor` reports that instead of claiming the files are private. Saved API keys use the OS key store where one exists (macOS Keychain, Linux Secret Service, Windows DPAPI); Termux has none, so use environment variables there. Tested on **Linux only**; not run on Windows 10/11, macOS or Termux devices. See [SECURITY-SYSTEM.md](SECURITY-SYSTEM.md#platform-notes).

## Advanced coding (Phase 12)

Pure Node.js and plain wrapped text (works in small terminals and Termux; no native modules, no full-screen mode). The index and language-server layouts use the existing data-folder logic; Linux/macOS/Windows/Termux path handling is unit-tested as strings. Language servers start without a shell with a reduced environment; on Windows `.cmd`/`.bat` wrappers are not used (configure the `.exe`); on Termux install servers yourself (for example `pkg install clang` for clangd). Run for real on **Linux only**, with a mock language server. **Not run on Windows, macOS or Termux, and not run against real language servers (typescript-language-server, pyright, clangd, gopls, rust-analyzer, …).** See [ADVANCED-CODING.md](ADVANCED-CODING.md).
