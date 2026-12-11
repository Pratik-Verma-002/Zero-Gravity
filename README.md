# ZERO GRAVITY

An independent AI coding terminal. Command: `zg`.

> **Status: Phase 15 (release preparation), version 0.1.0. Published to npm as `@zero-gravity/zero-gravity`.**
> Providers (OpenAI, Anthropic Claude, Google Gemini, Ollama, OpenAI-compatible) stream through a unified event engine with idle timeouts, bounded retry and cancellation. Conversations are budgeted against a configurable context window, with explicit, user-triggered compaction. All of it is tested with automated fakes and a local test server, **not against the live services** (see [docs/STREAMING.md](docs/STREAMING.md#provider-compatibility)). The agent can plan tasks, read and search your project and, after you approve a diff, edit files with backups. There is no command execution yet.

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

API keys come from **environment variables** (`OPENROUTER_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, or your own variable for a custom endpoint) or, if you save one with `zg auth set`, the **OS key store** (macOS Keychain, Linux Secret Service, Windows DPAPI; not available on Termux). They are never written to zg config files, printed or logged, and `zg` refuses to save credential-looking values in its config.

## Quick start

```bash
export OPENAI_API_KEY="<your-key>"     # PowerShell: $env:OPENAI_API_KEY = "<your-key>"
zg provider use openai
zg auth status                          # confirms the key is set, never shows it
zg
```

Shell instructions for Termux, Ubuntu/Linux, macOS, PowerShell and CMD are in [docs/PROVIDERS.md](docs/PROVIDERS.md).

## Interactive chat

Slash commands (case-insensitive, never sent to a provider; `/memory`, `/session` and `/sessions` are described under Memory below): `/help`, `/exit`, `/quit`, `/clear`, `/history`, `/status`, `/version`, `/provider [id]`, `/model [id]`, `/models`, `/connect`, `/disconnect`, `/usage`, `/context`, `/compact [ai|excerpt]`, `/plan`, `/tasks`, `/task ...`.

- **Streaming:** replies appear as they arrive. A reply is complete only when the provider says so; the chat then prints "Response complete" and the token usage the provider reported.
- **Recovery:** idle timeout (`network.requestTimeoutSeconds`), and automatic bounded retry of transient failures before any text is shown (`network.retry.*`). See [docs/STREAMING.md](docs/STREAMING.md).
- **Context:** `/context` shows the budget (estimates are labelled, provider-reported usage is kept separate); requests over your configured window are refused rather than sent; `/compact` previews and `/compact ai|excerpt` compacts only when you ask. See [docs/CONTEXT.md](docs/CONTEXT.md).
- **Keys:** Enter sends. Ctrl+C cancels a streaming response without leaving the app (otherwise clears typed text, otherwise exits). Ctrl+D on an empty prompt exits.
- **History:** the full ordered conversation is sent with each request. Failed, partial and cancelled replies are never saved. Nothing is trimmed silently (compaction is manual and archives what it removes), and nothing is persisted: sessions are in memory only.
- **Honest status:** a configured provider is shown as "Configured, not verified" until a request succeeds. Use `/connect` for a real check.
- **Terminals:** plain line-based input (no full-screen mode), `NO_COLOR` honoured, ASCII fallback (`ZG_ASCII=1`), piped input works.

### Agent tasks (Phase 5)

`/task new <request>` analyses the request with your configured provider and proposes a validated plan; nothing runs until you `/task approve`. Also `/plan`, `/tasks`, `/task status|pause|resume|cancel|retry|revise|reject`. Reasoning and file-reading steps run for real; file-changing steps show a diff and wait for `/task approve-step`; command steps show a **command preview** and run only after `/task approve-step`, so tasks never run commands. Details: [docs/AGENT.md](docs/AGENT.md).

### Files and code editing (Phase 6)

`/project`, `/tree [folder]`, `/read <path> [first-last]`, `/search [name|ext|text] <query>`, `/backups`, `/restore <id> [confirm]`. Agent steps that change files show a **CHANGE PREVIEW** (unified diff); nothing changes until `/task approve-step`. Originals are backed up first. Works only inside one project folder; `.env`, keys and credentials are protected. Details: [docs/FILESYSTEM.md](docs/FILESYSTEM.md).

### Terminal command execution (Phase 7)

`/exec run <request>` (the AI proposes a command), `/exec cmd <program args>` (you type it), `/exec approve [confirm]`, `/exec reject`, `/exec status|cancel|history [n]|clear|help`. Every command is shown as a **COMMAND PREVIEW** with its exact text, folder and risk, and nothing runs until you approve. Programs run directly (no shell) inside the project folder with a minimal environment, bounded output and a timeout; Ctrl+C cancels. It is not a sandbox. Details: [docs/EXECUTION.md](docs/EXECUTION.md).

### Git integration (Phase 8)

`/git status|diff [staged|commit <rev>|a..b]|branches|log [n]|show <rev>|remotes|conflicts [explain|resolve <file>]|review|restore <file>` read the real repository. `/git stage|unstage <file...>`, `/git commit [message]`, `/git branch|switch <name>` show a **GIT CHANGE PREVIEW** or **COMMIT PREVIEW** and run only after `/git approve`. Named files only (never `add -A`), no amend, no push/pull, no reset/clean, credentials hidden. Details: [docs/GIT.md](docs/GIT.md).

### Memory and saved sessions (Phase 9)

`zg memory [status|list|search|show|add|edit|delete|clear|enable|disable]` and `zg sessions [list|show|resume|search|rename|export|import|delete|cleanup]`; in the chat `/memory …`, `/session …`, `/sessions`. **Persistent memory is off until you enable it**; notes are per project (plus optional global preferences), stored locally, and never include detected secrets. Chats are saved locally by default (`sessions.autoSave`, 30-day retention that only *offers* deletion, summaries at the end) and can be resumed in the same project only. Nothing is deleted without confirmation. Details: [docs/MEMORY.md](docs/MEMORY.md), [docs/SESSIONS.md](docs/SESSIONS.md), [docs/PRIVACY.md](docs/PRIVACY.md).

### MCP integration (Phase 10)

`zg mcp …` and `zg integrations …`; in the chat `/mcp …` and `/integrations …`. **Off until `zg config set mcp.enabled true`.** Uses the official `@modelcontextprotocol/sdk` (stdio and Streamable HTTP, no deprecated SSE). Credentials are never stored in config: only the *name* of an environment variable, or an OAuth token in an owner-only file. Agent tool calls appear as `server.tool`, are validated, risk-classified and need `/task approve-step`. The catalog lists GitHub, GitLab, Bitbucket, Firebase, Supabase, PostgreSQL, MySQL, MongoDB, SQLite, Vercel, Cloudflare, Netlify, AWS, Playwright, Sentry, Linear, Google Drive and Slack with an honest status (several are "details unverified", "restricted" or "community-dependent", and zg ships no config for those). Tested against local mock servers only. Details: [docs/MCP.md](docs/MCP.md), [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

### Skills, plugins and custom agents (Phase 11)

`zg skills|plugins|agents …`; in the chat `/skills`, `/plugins`, `/plugin`, `/agents`, `/agent`. **Skills** are untrusted guidance text (14 built in; activated only by you, never granted permissions). **Plugins** are third-party code: **off until `zg config set extensions.plugins.enabled true`**, installed disabled, run in a separate process with a minimal environment and (where Node.js has it) the permission model; **network cannot be restricted** and without the permission model isolation is process-only. **Custom agents** are roles with their own instructions, skills and permission *requests* that can never exceed your global approvals; delegation has depth, concurrency and time limits, and conflicting edits are blocked. Local folders and archives only: no marketplace, no remote install. Details: [docs/EXTENSIONS.md](docs/EXTENSIONS.md), [docs/SKILLS.md](docs/SKILLS.md), [docs/PLUGINS.md](docs/PLUGINS.md), [docs/PLUGIN-SECURITY.md](docs/PLUGIN-SECURITY.md), [docs/CUSTOM-AGENTS.md](docs/CUSTOM-AGENTS.md).

### Advanced coding features (Phase 12)

`zg analyze|search|index|explain|debug|review|refactor|test|docs|lsp …`; in the chat `/analyze /search --symbol /explain /debug /review /refactor /test /docs /index /lsp`. Code intelligence from **text patterns** for TypeScript/JavaScript, Python, Java/Kotlin, C/C++, Go, Rust and HTML/CSS/JSON (labelled "textual", never "semantic"), an **optional** local index (off by default; never stores secrets or file text), language-server support for servers **you** installed (zg never installs one; falls back to the index and says so), previewed renames, failure analysis, test discovery and drafts, rule-based review with confidence levels, dependency analysis (no outdated/vulnerability data), and documentation drafts. Every change is a diff you approve; nothing is run by zg. Tested on Linux with mocks only; language servers only against a mock. Details: [docs/ADVANCED-CODING.md](docs/ADVANCED-CODING.md).

### Security and permission system (Phase 13)

`zg security [status|permissions|policies|protected-paths|grants|revoke|audit|secrets|doctor|reset]`; in the chat `/security …`. One engine checks and records every file change, command, Git change and external tool call. Eight independent permission levels; **strict / balanced (default) / custom** modes; protections no setting can switch off (secret files, `.git`, project boundary, private-network addresses); a project policy file that can only tighten; approvals bound to the exact operation; a hash-chained, redacted audit log (`zg security audit --export json|csv`); SSRF checks; a prompt-injection tripwire that raises approval requirements; wider secret redaction. It adds to the earlier approvals and is **not a sandbox**; the scanner and redaction are heuristics; keys stay in environment variables (no OS keychain); **no independent audit or penetration test**; Linux only. Details: [docs/SECURITY-SYSTEM.md](docs/SECURITY-SYSTEM.md).

### Known limitations

No live-provider testing yet; token counts before a request are heuristic estimates (provider counting endpoints are not used); markdown is shown as plain text; sensitive-data detection is pattern-based and not perfect; saved files are not encrypted; running agent tasks are not saved or resumed; no multi-line input; file, command and Git tools are tested on Linux only; bundled model lists are static and unverified; custom endpoints must implement the standard `/chat/completions` format.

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

The npm package `@zero-gravity/zero-gravity` (0.1.0) is published; install with `npm install -g @zero-gravity/zero-gravity`. To build from source instead, see [docs/INSTALLATION.md](docs/INSTALLATION.md) and [docs/RELEASING.md](docs/RELEASING.md).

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
