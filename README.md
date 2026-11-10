# ZERO GRAVITY

An independent AI coding terminal. Command: `zg`.

> **Status: Phase 2 (terminal UI and interactive chat), version 0.1.0, in progress.**
> There is **no AI provider support, no coding agent and no command execution** yet. `zg` opens an interactive chat, but with no provider connected it can only tell you so. It never fabricates a reply.

## What works today

| Command | Purpose |
| --- | --- |
| `zg`, `zg chat` | Open the interactive chat (identical) |
| `zg --help`, `zg --version` | Usage and version |
| `zg doctor [--json]` | Report detected OS, Android/Termux, CPU, Node.js, terminal and config health |
| `zg init [--force]` | Create the default config file |
| `zg config [show\|get\|set\|keys\|path\|reset]` | View or change validated settings |

API keys and tokens are never stored in the config, and `zg` refuses values that look like credentials.

## Interactive chat

```bash
zg          # or: zg chat
```

Slash commands (case-insensitive, never sent to a backend): `/help`, `/exit`, `/quit`, `/clear`, `/history`, `/status`, `/model`, `/version`.

- **Keys:** Enter sends. Ctrl+C cancels a running request, otherwise clears what you typed, otherwise exits. Ctrl+D on an empty prompt exits.
- **Sessions:** one in-memory session per run (unique id, start time, ordered history). Nothing is saved; there is no resume yet.
- **Provider status:** none connected. Sending a message explains that provider integration arrives in the next phase (Phase 3). Your message stays in the session history only.
- **Terminals:** plain line-based input (no full-screen mode), `NO_COLOR` honoured, Unicode falls back to ASCII (force with `ZG_ASCII=1`), piped input works (`printf '/version\n/exit\n' | zg`), layout follows terminal resizes.
- **Termux:** use Node.js 22+ (`pkg install nodejs-lts`). Not yet tested on a real device.

### Known Phase 2 limitations

No AI replies, no streaming display (the backend interface is prepared for it), no persistent history or resume, no multi-line input, wide characters (CJK) may wrap slightly early.

## Repository layout

```
zero-gravity/
├── cli/        TypeScript CLI (Node.js 22+, ESM, Commander, Zod, Chalk, Vitest, tsup)
├── website/    Official site (Next.js App Router, TypeScript, Tailwind CSS)
├── docs/       Architecture, installation, platform support, deployment, phase reports
└── .github/    CI workflows, issue and PR templates
```

`cli/` and `website/` are independent: separate `package.json`, separate builds, no shared dependencies.

## Install from source

The npm package (`zero-gravity-cli`, provisional name, availability **not verified**) is **not published yet**.

```bash
git clone <repository-url> zero-gravity
cd zero-gravity/cli
npm install
npm run build
npm link
zg doctor
```

Requires Node.js 22+. On Termux: `pkg install git nodejs-lts` first. On Windows use PowerShell.

## Development

```bash
# CLI
cd cli
npm install
npm run typecheck && npm run lint && npm run test && npm run build

# Website
cd website
npm install
npm run typecheck && npm run lint && npm run check:routes && npm run build
npm run dev
```

Set `NEXT_PUBLIC_REPO_URL` and `NEXT_PUBLIC_SITE_URL` for the website (see `website/.env.example`).

## Platform support

Designed for Ubuntu, Debian, other Linux, Android Termux, Windows 10/11, macOS (Intel and Apple Silicon), x64 and ARM64. Designed for is not tested on. See [docs/PLATFORM-SUPPORT.md](docs/PLATFORM-SUPPORT.md) for what has actually been verified.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Installation](docs/INSTALLATION.md)
- [Platform support](docs/PLATFORM-SUPPORT.md)
- [Vercel deployment](docs/VERCEL-DEPLOYMENT.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## License

MIT. See [LICENSE](LICENSE).
