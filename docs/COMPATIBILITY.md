# Compatibility matrix

Status words are strict:

- **Verified** – the code was actually run on that platform (by CI or by hand) and the result was observed.
- **Partially verified** – some behaviour was run for real; the rest is simulated or unchecked.
- **Unverified** – designed for, but never run there. Do not read this as "works".

| Platform | Status | What was actually observed |
| --- | --- | --- |
| Ubuntu 24.04 x64 (development sandbox, Node 22.23.4) | **Verified** | Full automated suite (1441 tests), type-check, bundled CLI end to end, packed tarball extracted into a temporary prefix and run (`--version`, `doctor`, `init`, `config`, piped `chat`, `diagnostics`), config preserved across reinstall |
| Ubuntu x64, GitHub runner, Node 22 and 24 | **Partially verified** | Real CI run (2026-12-03): `npm install` and `tsc --noEmit` passed. Lint failed (56 errors, since fixed locally); tests and build were skipped, so they have **not** been observed on the runner yet. |
| Linux ARM64 (Ubuntu 24.04 ARM runner, Node 22 and 24) | **Partially verified** | Same CI run: install and type-check passed natively on ARM64; tests/build not yet observed. |
| Windows Server runner (Windows 10/11 family), Node 22 and 24 | **Partially verified** | Same: install and type-check passed on `windows-latest`; tests/build not yet observed. PowerShell vs CMD behaviour is not distinguished by CI (it uses bash). |
| macOS (Apple Silicon runner), Node 22 and 24 | **Partially verified** | Same: install and type-check passed on `macos-latest`; tests/build not yet observed. |
| macOS Intel | **Unverified** | No Intel runner is used. |
| Android Termux | **Unverified** | Detection and config paths are unit-tested with fake environments. No device run. |
| Debian, other Linux distributions, Alpine/musl | **Unverified** | |
| Windows 10 specifically, Windows CMD/PowerShell interactively | **Unverified** | |

"Unsupported" is reserved for platforms known not to work; none is currently known. Node.js older than 22 is unsupported by `engines`.

Update this table only from observed results (a CI run link or a pasted `zg diagnostics --json`).

## Requirements

- Node.js 22 or newer (CI matrix: 22 and 24). npm for installing.
- No native modules: all runtime dependencies (`commander`, `zod`, `chalk`, `@modelcontextprotocol/sdk`) are pure JavaScript, which is what keeps Termux and ARM64 viable. This is by inspection of `package.json`; it was not checked against a real install on those systems.
- Git is optional (needed only for the Git features). Termux: `pkg install git`.

## Setup notes

- **Linux / macOS:** `npm install -g .` from `cli/` after `npm run build`, or run `node dist/index.js`.
- **Termux:** `pkg install nodejs-lts git`, then the same. The config directory is under `~/.config/zero-gravity`.
- **Windows:** PowerShell or CMD with Node 22+. Config lives under `%APPDATA%`. Set keys with `$env:NAME="..."` (PowerShell) or `set NAME=...` (CMD); `zg` only reads names, never prints values.

## Checking your own machine

```bash
zg doctor
zg diagnostics --json     # attach this to compatibility reports; it contains no secret values
zg status
zg version
```

## Testing providers

Automated tests use mocks and local loopback servers only (auth failure, rate limit, timeout, malformed and interrupted streams, cancellation). **No live provider has been tested.** To try one yourself, set the provider's key in your environment (never in a file you commit) and run `zg providers`.

## Performance (measured on the 2-core development sandbox; your hardware will differ)

| Measurement | Before Phase 14 | After |
| --- | --- | --- |
| Search, ~medium fixture | 237 ms | 21 ms |
| Search, 18,004-file fixture | 1360 ms | 132 ms (119 ms in the last run) |
| Context retrieval, medium | 224 ms | 4 ms |
| Cancel-to-return during indexing, 18k files | ~700 ms | 6 ms |
| `--version` (bundled, code-split) | not recorded | 36 ms |
| `config list` | not recorded | 80 ms |
| `--help` (loads every command) | not recorded | 169 ms |

Reproduce: `cd cli && npx tsx scripts/stress.mts large`. Fixtures are generated in a temp directory and deleted. These are not Core Web Vitals or website scores; none were measured.

## Development and testing

```bash
cd cli && npm ci && npm run typecheck && npm run lint && npm test && npm run build
```
