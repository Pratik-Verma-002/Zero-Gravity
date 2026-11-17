# ZERO GRAVITY

An independent AI coding terminal. Command: `zg`.

> **Status: Phase 3 (real AI providers and streaming), version 0.1.0, awaiting review.**
> OpenAI, Anthropic Claude, Google Gemini, Ollama and OpenAI-compatible endpoints are implemented with real streaming. They are tested with automated fakes and a local test server, **not against the live services** (see [docs/PROVIDERS.md](docs/PROVIDERS.md#verification-status)). There is no coding agent, file editing or command execution yet.

## What works today

| Command | Purpose |
| --- | --- |
| `zg`, `zg chat` | Open the interactive chat (identical) |
| `zg --help`, `zg --version` | Usage and version |
| `zg doctor [--json]` | Report detected OS, Android/Termux, CPU, Node.js, terminal, config and provider readiness |
| `zg init [--force]` | Create the default config file |
| `zg config [show\|get\|set\|keys\|path\|reset]` | View or change validated settings |
| `zg providers [--json]` | List providers and whether each is ready (local, no network) |
| `zg provider` | Choose a provider interactively |
| `zg provider list \| status [provider] [--check] \| use <provider> [--model m]` | Inspect or set the default provider |
| `zg models [list] [provider] [--live]` | List model identifiers (labelled known / live / local) |
| `zg auth status` | Show which API keys are set (values never shown) |
| `zg auth logout [provider]` | Explain how to remove a key from your environment |

API keys are read from **environment variables only** (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, or your own variable for a custom endpoint). They are never stored, printed or logged, and `zg` refuses to save credential-looking values in its config.

## Quick start

```bash
export OPENAI_API_KEY="<your-key>"     # PowerShell: $env:OPENAI_API_KEY = "<your-key>"
zg provider use openai
zg auth status                          # confirms the key is set, never shows it
zg
```

Shell instructions for Termux, Ubuntu/Linux, macOS, PowerShell and CMD are in [docs/PROVIDERS.md](docs/PROVIDERS.md).

## Interactive chat

Slash commands (case-insensitive, never sent to a provider): `/help`, `/exit`, `/quit`, `/clear`, `/history`, `/status`, `/version`, `/provider [id]`, `/model [id]`, `/models`, `/connect`, `/disconnect`, `/usage`.

- **Streaming:** replies appear as they arrive. A reply is complete only when the provider says so; the chat then prints "Response complete" and the token usage the provider reported.
- **Keys:** Enter sends. Ctrl+C cancels a streaming response without leaving the app (otherwise clears typed text, otherwise exits). Ctrl+D on an empty prompt exits.
- **History:** the full ordered conversation is sent with each request. Failed, partial and cancelled replies are never saved. Nothing is trimmed silently, and nothing is persisted: sessions are in memory only.
- **Honest status:** a configured provider is shown as "Configured, not verified" until a request succeeds. Use `/connect` for a real check.
- **Terminals:** plain line-based input (no full-screen mode), `NO_COLOR` honoured, ASCII fallback (`ZG_ASCII=1`), piped input works.

### Known limitations

No live-provider testing yet; no persistent history or resume; no multi-line input; no tool use, agents, file editing or command execution; bundled model lists are static and unverified; custom endpoints must implement the standard `/chat/completions` format.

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
- [AI providers](docs/PROVIDERS.md)
- [Configuration](docs/CONFIGURATION.md)
- [Installation](docs/INSTALLATION.md)
- [Platform support](docs/PLATFORM-SUPPORT.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Vercel deployment](docs/VERCEL-DEPLOYMENT.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## License

MIT. See [LICENSE](LICENSE).
