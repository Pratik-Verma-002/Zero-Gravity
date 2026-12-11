export type FeatureStatus = "implemented" | "planned";

export interface Feature {
  slug: string;
  title: string;
  description: string;
  status: FeatureStatus;
}

export const features: Feature[] = [
  // Implemented (verified by running the CLI and its automated tests).
  {
    slug: "interactive-chat",
    title: "Interactive terminal chat",
    description:
      "Run zg to open a styled chat session with clear message separation, timestamps and status messages. Streams real AI replies from the provider you choose, and says so plainly when none is connected.",
    status: "implemented",
  },
  {
    slug: "slash-commands",
    title: "Slash commands",
    description: "/help, /exit, /quit, /clear, /history, /status, /version, plus /provider, /model, /models, /connect, /disconnect and /usage. Case-insensitive, and never sent to an AI provider.",
    status: "implemented",
  },
  {
    slug: "in-memory-sessions",
    title: "Session history",
    description: "Each run has a unique session id, creation time and ordered message history.",
    status: "implemented",
  },
  {
    slug: "terminal-compatibility",
    title: "Terminal compatibility",
    description:
      "Plain line-based input (no full-screen mode), NO_COLOR support, Unicode fallback to ASCII, piped input, resize-aware layout, Ctrl+C and Ctrl+D handling.",
    status: "implemented",
  },
  {
    slug: "cli-foundation",
    title: "CLI foundation",
    description: "The zg command with --help, --version, doctor, init and config, plus clear error handling.",
    status: "implemented",
  },
  {
    slug: "platform-detection",
    title: "Platform detection and diagnostics",
    description:
      "Detects OS, Android vs Termux, CPU architecture, Node.js version, shell and terminal capabilities. zg doctor reports it with human and JSON output.",
    status: "implemented",
  },
  {
    slug: "configuration",
    title: "Configuration manager",
    description: "Validated JSON config in OS-appropriate directories. API keys and tokens are never stored in it.",
    status: "implemented",
  },
  {
    slug: "multi-provider-ai",
    title: "Multi-provider AI",
    description: "OpenRouter, Groq, OpenAI, Anthropic Claude, Google Gemini, Ollama (local) and OpenAI-compatible endpoints behind one interface, with a guided `zg provider setup`. Verified with automated tests and local fake servers; not yet verified against the live services.",
    status: "implemented",
  },
  {
    slug: "streaming-responses",
    title: "Streaming AI responses",
    description: "Replies appear as they are generated through one unified event engine. A response counts as complete only when the provider signals completion; Ctrl+C cancels without leaving the app, partial replies are never saved, and idle timeouts and bounded retry of transient failures (only before any text is shown) are built in. Tested with scripted fake transports; not yet verified against the live services.",
    status: "implemented",
  },
  {
    slug: "context-management",
    title: "Context budgeting and compaction",
    description: "A configurable context window with a reserved reply budget. Token counts before a request are labelled estimates, kept separate from provider-reported usage; oversized requests are refused, not sent. Compaction is manual (/compact ai or /compact excerpt) and originals are archived, never silently dropped.",
    status: "implemented",
  },
  {
    slug: "credential-safety",
    title: "Environment-variable credentials",
    description: "Keys come from environment variables or, if you save one with `zg auth set`, the OS key store (not available on Termux). They are never printed, logged, stored in the config or sent to any host other than the provider's own endpoint.",
    status: "implemented",
  },
  {
    slug: "task-planning",
    title: "Task planning agent",
    description: "/task new analyses a request with your configured provider and proposes a validated plan (dependencies, risks, completion criteria). Nothing runs until you approve; reasoning steps run through the provider, with pause, cancel and retry. Command steps show a preview and run only after you approve them.",
    status: "implemented",
  },
  {
    slug: "file-system-editing",
    title: "File system and code editing",
    description: "Project discovery, safe reading and search inside one workspace folder, and edits shown as a unified diff that change nothing until you approve. Originals are backed up first and can be restored. Secrets (.env, keys), symlink escapes and path traversal are blocked. Tested on Linux only; not yet on Termux, Windows or macOS.",
    status: "implemented",
  },
  {
    slug: "terminal-execution",
    title: "Terminal command execution",
    description: "Commands are shown as a preview with risk and working directory, and run only after you approve. Direct execution without a shell by default, bounded streaming output, timeouts, Ctrl+C cancellation and secret redaction. It is not a sandbox. Tested on Linux only.",
    status: "implemented",
  },
  {
    slug: "git-integration",
    title: "Git integration and diff review",
    description: "Real Git status, diffs, history, branches and conflict inspection. Staging of named files, commits and branch changes are shown as a preview and run only after you approve. No push, pull, force-push, reset or history rewriting. Tested on Linux only.",
    status: "implemented",
  },
  {
    slug: "memory-sessions",
    title: "Memory and saved sessions",
    description: "Chats are saved locally (turn off any time) and can be listed, searched, exported and resumed in the same project. Persistent project memory and global preferences are off until you enable them; secrets are never stored (detection is pattern-based, not perfect). Nothing is deleted without confirmation. Tested on Linux only.",
    status: "implemented",
  },
  {
    slug: "mcp",
    title: "MCP integration and integrations catalog",
    description: "Connect MCP servers (stdio and Streamable HTTP) through the official SDK. Off until enabled; credentials are only environment-variable names or an owner-only OAuth token store; every tool call is validated, risk-classified and approved. A catalog lists 18 services with honest verification status. Tested against local mock servers only; no live vendor server, Windows, macOS or Termux run.",
    status: "implemented",
  },
  {
    slug: "extensions",
    title: "Skills, plugins and custom agents",
    description: "14 built-in skills and 8 agent templates; local install of skills and plugins; skills are untrusted guidance you activate yourself; plugins are third-party code, off until enabled, run in a separate process (Node.js permission model where available; network cannot be restricted); agents never exceed your approvals, with delegation limits and conflict blocking. No marketplace or remote install. Tested on Linux with mocks only.",
    status: "implemented",
  },
  {
    slug: "advanced-coding",
    title: "Advanced coding features",
    description: "Code intelligence from text patterns (TypeScript/JavaScript, Python, Java/Kotlin, C/C++, Go, Rust, HTML/CSS/JSON), an optional local index that never stores secrets, language-server support only for servers you install yourself (zg never installs one and labels fallback results as textual), previewed renames, failure analysis, test discovery and drafts, rule-based code review with confidence levels, dependency analysis (no outdated or vulnerability data) and documentation drafts. Every change is a diff you approve; zg never runs generated code. Tested on Linux with a mock language server; no real language server, Windows, macOS or Termux run.",
    status: "implemented",
  },
  {
    slug: "security",
    title: "Security and permission system",
    description: "One central engine that file changes, commands, Git changes and external (MCP and plugin) tool calls pass through: eight independent permission levels, strict / balanced / custom modes, mandatory protections that no setting or project file can switch off (secret files, .git, project boundary, private-network addresses), approvals bound to the exact operation, a hash-chained audit log with redaction, SSRF checks, prompt-injection caution that raises approval requirements, and secret redaction. It adds checks on top of the earlier approvals; it is not a sandbox, the injection scanner is a heuristic, credentials stay in environment variables (no OS keychain), and no independent security audit or penetration test has been done. Tested on Linux only.",
    status: "implemented",
  },
  // Planned: nothing below exists yet.
  {
    slug: "verified-platforms",
    title: "Verified cross-platform support",
    description: "Linux (x64 and ARM64) and macOS (Apple Silicon) pass the test suite in CI; Windows is partially verified; Termux and Intel macOS have not been run.",
    status: "planned",
  },
];
