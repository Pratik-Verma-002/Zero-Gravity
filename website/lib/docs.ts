export type Block =
  | { type: "p"; text: string }
  | { type: "h"; text: string }
  | { type: "code"; text: string }
  | { type: "list"; items: string[] };

export interface DocPage {
  slug: string;
  title: string;
  summary: string;
  blocks: Block[];
}

const sourceInstall = `git clone <repository-url> zero-gravity
cd zero-gravity/cli
npm install
npm run build
npm link
zg --version`;

export const docPages: DocPage[] = [
  {
    slug: "getting-started",
    title: "Getting started",
    summary: "Install from source and check your setup.",
    blocks: [
      { type: "p", text: "ZERO GRAVITY is at version 0.1.0 (Phase 15). It ships an interactive terminal chat with streaming AI providers, context budgeting and manual compaction, an agent that plans tasks for your approval, reads and searches your project and edits files only after you approve a diff and runs terminal commands only after you approve a preview, shows Git status and diffs and stages or commits named files only after you approve a preview (OpenAI, Anthropic, Gemini, Ollama and OpenAI-compatible endpoints), MCP servers, skills, plugins and custom agents, code analysis, search, review, refactoring previews and documentation drafts (text-pattern based, optional language servers), a central security and permission layer (permission levels, protected files, audit log), platform detection, configuration, diagnostics (zg doctor, zg diagnostics) and a documented compatibility matrix (most platforms are unverified). The providers are tested against local fake servers but have not yet been tested against the live services. Command execution has only been tested on Linux." },
      { type: "h", text: "1. Install from source" },
      { type: "p", text: "Install from npm with `npm install -g @zero-gravity/zero-gravity`, or from the repository as shown below. You need Node.js 22 or newer." },
      { type: "code", text: sourceInstall },
      { type: "h", text: "2. Check your system" },
      { type: "code", text: "zg doctor" },
      { type: "h", text: "3. Create your configuration" },
      { type: "code", text: "zg init\nzg config" },
      { type: "h", text: "4. Choose a provider and set its key" },
      { type: "code", text: "zg provider use openai\nexport OPENAI_API_KEY=\"<your-key>\"\nzg auth status" },
      { type: "p", text: "Keys live in environment variables or the OS key store (zg auth set). See AI providers for every provider and shell." },
      { type: "h", text: "5. Open the chat" },
      { type: "code", text: "zg" },
      { type: "p", text: "Type /help inside the chat to see the available commands. See Interactive chat for details." },
    ],
  },
  {
    slug: "installation",
    title: "Installation",
    summary: "Install options and requirements.",
    blocks: [
      { type: "p", text: "Requirements: Node.js 22 or newer and npm. No native dependencies, Bash, systemd or Docker are required." },
      { type: "p", text: "The npm package is @zero-gravity/zero-gravity (version 0.1.0). See the Installation page for per-platform commands and their current status." },
      { type: "h", text: "From source (works today)" },
      { type: "code", text: sourceInstall },
    ],
  },
  {
    slug: "interactive-chat",
    title: "Interactive chat",
    summary: "Launching the chat, slash commands, keys and sessions.",
    blocks: [
      { type: "h", text: "Launch" },
      { type: "code", text: "zg\n# or, identical:\nzg chat" },
      { type: "p", text: "Both open the same interface: a startup screen, then a prompt. The chat uses plain line-based input rather than a full-screen mode, so it behaves the same over SSH and in Termux." },
      { type: "h", text: "Provider and streaming" },
      { type: "p", text: "The startup screen shows the provider, model, connection state and whether streaming is on. A provider that is configured but not yet contacted is shown as configured, not verified, never as connected. Replies stream as they arrive and end with Response complete and the token usage the provider reported. /context shows the budget (estimates are labelled as estimates); /compact previews and /compact ai or /compact excerpt compacts older messages only when you ask. With no provider selected, zg says so and sends nothing. A reply is saved to the session only when it completes; failed, cut-off or cancelled replies are never saved, and neither is the message that triggered them." },
      { type: "h", text: "Slash commands" },
      {
        type: "list",
        items: [
          "/help: show available commands",
          "/exit and /quit: leave Zero Gravity",
          "/clear: clear the screen and reset the conversation",
          "/task new <request>: analyse a request and propose a plan (nothing runs until /task approve)",
          "/plan, /tasks: show the current plan, list this session's tasks",
          "/task status | approve | approve-step [confirm] | skip-step | revise | reject | pause | resume | cancel | retry: control a task",
          "/project, /tree, /read, /search: explore the project folder (read-only, protected files excluded)",
          "/backups, /restore <id> [confirm]: list and restore backups made before changes",
          "/exec run <request>, /exec cmd <program args>, /exec approve [confirm], /exec reject, /exec status|cancel|history|clear|help: preview, approve and run terminal commands inside the project folder",
          "/history: show this session's messages",
          "/status: show session, provider, connection and terminal status",
          "/version: show the version",
          "/provider [id]: list providers, or switch for this session",
          "/model [id]: show or change the model for this session",
          "/models: list models (labelled live, known or local)",
          "/connect: check the connection with a real request",
          "/disconnect: return to the unconfigured state for this session",
          "/usage: show token usage as reported by the provider",
        ],
      },
      { type: "p", text: "Commands are case-insensitive. Unknown commands get a suggestion and are never sent as messages." },
      { type: "h", text: "Keys" },
      {
        type: "list",
        items: [
          "Enter: send the line",
          "Ctrl+C: cancel a streaming response without leaving the app; otherwise clear what you typed; on an empty prompt, exit",
          "Ctrl+D on an empty prompt: exit",
        ],
      },
      { type: "h", text: "Sessions" },
      { type: "p", text: "Each run creates one session with a unique id, a start time and an ordered message history. Sessions are saved on your computer by default (turn off with sessions.autoSave false), kept for 30 days by default, and can be listed, searched, exported and resumed in the same project with zg sessions or /session. Persistent memory is separate and off until you run zg memory enable." },
      { type: "h", text: "Piped input" },
      { type: "p", text: "When input is not a terminal, zg reads one line at a time, prints plain text without colours, a prompt or screen clearing, and exits at the end of input." },
      { type: "code", text: "printf '/version\\n/exit\\n' | zg" },
      { type: "h", text: "Known limitations" },
      {
        type: "list",
        items: [
          "Providers are tested against local fake servers only; live services have not been tested.",
          "Chats are saved locally by default and can be resumed in the same project (sessions.autoSave turns this off); no multi-line input.",
          "Model lists bundled with zg are static and unverified; use /models for a live list.",
          "Wide characters (such as CJK text) may wrap slightly early.",
          "Only Ubuntu x64 has been tested on a real system. Termux, Windows and macOS are untested.",
        ],
      },
      { type: "h", text: "Termux" },
      { type: "p", text: "Install Node.js 22+ (pkg install nodejs-lts), then run zg as usual. If symbols look wrong in your font, run ZG_ASCII=1 zg. Termux has not been tested on a real device yet; please report what you find." },
    ],
  },
  {
    slug: "cli-commands",
    title: "CLI commands",
    summary: "Every command available in 0.1.0.",
    blocks: [
      {
        type: "list",
        items: [
          "zg: open the interactive chat",
          "zg chat: same as zg",
          "zg --help: show usage",
          "zg --version (or -v): print the version",
          "zg doctor [--json]: report detected system details and configuration health",
          "zg init [--force]: create the default config file (--force resets it)",
          "zg config: show the current configuration",
          "zg config get <key> / set <key> <value>: read or change one setting",
          "zg config keys: list settable keys",
          "zg config path: print the config file path",
          "zg config reset --yes: reset to defaults",
          "zg providers [--json]: list providers and local readiness (no network)",
          "zg provider: choose a provider interactively",
          "zg provider list | status [provider] [--check] | use <provider> [--model m] [--endpoint url] [--env-var NAME] [--name text] [--no-key]",
          "zg models [list] [provider] [--live]: list model identifiers",
          "zg auth status: show which keys are set (values never shown)",
          "zg auth logout [provider]: explain how to remove a key from your environment",
          "zg memory [status|list|search|show|add|edit|delete|clear|enable|disable]: persistent notes (off until enabled)",
          "zg mcp [list|add|remove|enable|disable|inspect|connect|disconnect|status|tools|resources|prompts|policy|doctor]: MCP servers (off until enabled)",
          "zg skills [list|search|show|install|update|remove|enable|disable|validate|customize]: reusable guidance for the AI (you activate it)",
          "zg plugins [list|install|update|remove|enable|disable|inspect|validate|doctor|run|restart|config]: third-party plugins (off until enabled; separate process)",
          "zg agents [list|create|show|edit|customize|run|enable|disable|remove|doctor]: custom agents that never exceed your approvals",
          "zg integrations [list|search|categories|inspect|connect|connected|status|disconnect|remove|browse|refresh|doctor]: verified-status catalog of services",
          "zg sessions [list|show|resume|search|rename|export|import|delete|cleanup]: saved chat sessions",
          "zg analyze [--file path | --architecture | --dependencies]: structure, languages, entry points, dependencies",
          "zg search <words> | --symbol <name>: keyword or symbol search over the code index (text patterns, not semantic)",
          "zg index [--rebuild | --clear | --status]: optional local code index (off until advanced.indexing.enabled)",
          "zg explain <file> | --symbol <name>: AI explanation (sends that file to your provider)",
          "zg debug [--file path]: analyze failure output piped in or from a log",
          "zg review [--staged | --diff] [files...] [--ai]: rule-based review with severity, line and confidence",
          "zg refactor [--symbol name --to new] [--path p] [--apply]: suggestions and previewed renames",
          "zg test [discover | analyze | generate <file>]: test discovery, gaps and drafted tests (zg does not run them)",
          "zg docs [generate [kind] | explain <file>]: documentation drafts, previewed before writing",
          "zg lsp [status | servers | configure <language> <command> [args...]]: language servers you installed (zg never installs one)",
          "zg security [status|permissions|policies|protected-paths|grants|revoke|audit|secrets|doctor|reset]: permission levels, remembered approvals, audit log, credential handling",
        ],
      },
      { type: "p", text: "Exit codes: 0 on success, 1 on errors or failed doctor checks. Add --debug to see stack traces for unexpected errors." },
    ],
  },
  {
    slug: "configuration",
    title: "Configuration",
    summary: "Where the config lives and what it can hold.",
    blocks: [
      { type: "h", text: "Location" },
      {
        type: "list",
        items: [
          "Linux and Android/Termux: $XDG_CONFIG_HOME/zero-gravity/config.json, else ~/.config/zero-gravity/config.json (on Termux, ~ is Termux's home)",
          "macOS: ~/Library/Application Support/zero-gravity/config.json",
          "Windows: %APPDATA%\\zero-gravity\\config.json",
          "Any platform: set ZG_CONFIG_DIR to an absolute path to override",
        ],
      },
      { type: "h", text: "Settings" },
      {
        type: "list",
        items: [
          "defaultProvider: lowercase id or null",
          "defaultModel: model name or null",
          "theme: default or mono",
          "streaming: true or false",
          "context.windowSize, context.warnAtPercent, context.replyReserve, context.compaction.enabled / thresholdPercent / keepRecentMessages: the context budget (model tokens and percentages)",
          "network.requestTimeoutSeconds, network.retry.maxAttempts, network.retry.baseDelayMs: idle timeout and bounded retry",
          "systemPrompt: optional standing instructions, or null",
          "approvalMode: ask, auto-edit or read-only (stored now; takes effect when tools arrive in later phases)",
          "ollamaEndpoint: Ollama base URL or null (default http://localhost:11434)",
          "customEndpoint.url, .envVar, .displayName, .requiresKey: the OpenAI-compatible endpoint (envVar is the NAME of a variable, never a key)",
          "preferences.<name>: small string, number or boolean values",
        ],
      },
      { type: "p", text: "The file is validated on every load. Version 1 files are read as version 2 in memory and are only rewritten when you save a setting. API keys and tokens are never stored here, and zg refuses to save values that look like credentials." },
    ],
  },
  {
    slug: "platform-compatibility",
    title: "Platform compatibility",
    summary: "What is designed for, and what is actually tested.",
    blocks: [
      { type: "p", text: "zg is designed for Ubuntu, Debian, other Linux, Android Termux, Windows 10/11, macOS (Intel and Apple Silicon) and x64/ARM64 CPUs, using only portable Node.js APIs." },
      { type: "p", text: "Designed for is not the same as tested. At 0.1.0 only Ubuntu x64 has been run on a real system, including the interactive chat in a real pseudo-terminal. Other platforms have simulated unit tests at most. The Installation page and the repository's docs/PLATFORM-SUPPORT.md track the current status." },
    ],
  },
  {
    slug: "ai-providers",
    title: "AI providers",
    summary: "Providers, API keys, models, streaming and custom endpoints.",
    blocks: [
      { type: "p", text: "Seven providers are implemented: OpenRouter, Groq, OpenAI, Anthropic Claude, Google Gemini, Ollama (local) and any OpenAI-compatible endpoint. They are verified with automated tests and local fake servers. They have NOT been tested against the live services." },
      { type: "h", text: "API keys" },
      { type: "p", text: "Keys are read from environment variables (OPENROUTER_API_KEY, GROQ_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY) first, then from the OS key store if you saved one with zg auth set (macOS Keychain, Linux Secret Service, Windows DPAPI; none on Termux). zg never prints them, logs them, stores them in the config file, or sends them to any host except the provider's own endpoint." },
      { type: "code", text: "# Linux, macOS, Termux (bash/zsh)\nexport OPENAI_API_KEY=\"<your-key>\"\n\n# Windows PowerShell\n$env:OPENAI_API_KEY = \"<your-key>\"\n\n# Windows CMD\nset OPENAI_API_KEY=<your-key>" },
      { type: "p", text: "zg auth status shows which keys are set (never the value) with instructions for your shell. zg auth logout explains how to remove a key; it does not edit your shell configuration." },
      { type: "h", text: "Choosing a provider" },
      { type: "code", text: "zg providers\nzg provider use anthropic --model claude-sonnet-5-5\nzg provider status --check" },
      { type: "p", text: "Without --check, status is local only. --check makes one real request." },
      { type: "h", text: "Ollama" },
      { type: "p", text: "Ollama runs on your machine (default http://localhost:11434). zg detects whether it is reachable and lists installed models. It never installs Ollama and never downloads models; if it is not running, zg tells you how to start or install it yourself." },
      { type: "h", text: "OpenAI-compatible endpoints" },
      { type: "code", text: "zg provider use openai-compatible \\\n  --endpoint https://llm.example.com/v1 \\\n  --model my-model --env-var MY_LLM_KEY" },
      { type: "p", text: "HTTPS is required except for localhost. Redirects are never followed. A built-in provider's key variable cannot be reused for a custom endpoint, and changing the endpoint requires naming the key variable again so a key is never sent to a new host silently. Compatibility varies by server: zg needs POST <url>/chat/completions with the standard stream format, and uses <url>/models only if present." },
      { type: "h", text: "Models" },
      { type: "p", text: "Model lists are labelled by source: known (a static list bundled with zg, not verified for your account), live (from the provider's API) and local (installed in Ollama). zg does not claim a model works until a request succeeds." },
    ],
  },
  {
    slug: "security",
    title: "Security",
    summary: "The permission system, protected files, approvals, audit log and credential handling.",
    blocks: [
      { type: "h", text: "One engine, eight permission levels" },
      {
        type: "list",
        items: [
          "Every file change, command, Git change and external (MCP or plugin) tool call is checked and recorded by one engine before it runs. Agents run inside a task that limits which levels they may use.",
          "Levels: 1 read-only, 2 read and analyze, 3 file modification, 4 command execution, 5 dependency management, 6 Git changes, 7 external services, 8 administrative. Each is set independently; none implies another.",
          "Modes: strict (dependency changes and external services off), balanced (the default: everything beyond reading asks), custom (your own per-level settings). No mode can turn off the protections below, and the active mode is always shown by zg security status.",
          "This layer only adds checks. The earlier approvals (diffs, command previews, Git previews, per-call tool approval) still apply; \"allow\" at a level never skips them.",
        ],
      },
      { type: "h", text: "Always on" },
      {
        type: "list",
        items: [
          "Secret files (.env, private keys, cloud and SSH credentials, tokens, service-account keys) are never written, and never read by the AI, agents or plugins. .git, .zg and node_modules are never written.",
          "Nothing outside the project folder; symbolic links are resolved before the check.",
          "A project's own policy file (.zg/security.json) can only add restrictions. Anything that would loosen a protection is ignored and reported.",
          "Network: only http(s); no credentials in URLs; loopback, private, link-local and cloud-metadata addresses are refused unless you configured a local endpoint yourself (metadata is never allowed); redirects are re-checked and may not downgrade to http.",
          "Text from files, tools, plugins and the web is treated as untrusted data. Wording that looks like instructions to the AI is flagged, and after that every change needs your approval each time. This is a heuristic and will miss some attacks; permission checks never depend on it.",
        ],
      },
      { type: "h", text: "Approvals, audit and secrets" },
      {
        type: "list",
        items: [
          "Approvals are bound to the exact operation, target and command; high-risk, destructive, sensitive and suspicious-context operations can never be remembered. Remembered approvals are visible and revocable (zg security grants, zg security revoke).",
          "The audit log records time, operation, level, target, deciding rule, actor, component, task and result (denied, approved, failed, completed). Secrets are redacted before writing. A hash chain makes edits or deletions in the middle detectable (zg security audit); it does not stop someone who owns the file from deleting it.",
          "API keys come from environment variables or the OS key store and are never written to config, sessions, memory or the audit log. zg has no vault of its own. Redaction is pattern-based and not perfect.",
          "Config files are written atomically with owner-only permissions where the OS supports it. Windows file modes are not inspected.",
          "No independent security audit or penetration test has been done. Tested on Linux only.",
        ],
      },
      { type: "p", text: "Report vulnerabilities privately as described in SECURITY.md in the repository." },
    ],
  },
  {
    slug: "troubleshooting",
    title: "Troubleshooting",
    summary: "Common problems and fixes.",
    blocks: [
      { type: "h", text: "zg requires Node.js 22 or newer" },
      { type: "p", text: "Check node --version and install a current LTS release. On Termux: pkg install nodejs-lts." },
      { type: "h", text: "Config file failed validation" },
      { type: "p", text: "Run zg config path to find the file, fix it, or reset with zg init --force." },
      { type: "h", text: "Config directory not writable" },
      { type: "p", text: "Set ZG_CONFIG_DIR to a writable absolute path, then run zg doctor again." },
      { type: "h", text: "Symbols look garbled or boxes appear in the chat" },
      { type: "p", text: "Your terminal font may lack the symbols. Run ZG_ASCII=1 zg (PowerShell: $env:ZG_ASCII=1; zg) to use plain ASCII." },
      { type: "h", text: "No colours, or colours you do not want" },
      { type: "p", text: "zg honours NO_COLOR and turns colour off when output is not a terminal. Set the theme to mono with zg config set theme mono. FORCE_COLOR=1 forces colour on." },
      { type: "h", text: "Ctrl+C did not exit" },
      { type: "p", text: "Ctrl+C cancels a running request first, then clears typed text, then exits on an empty prompt. Press it again, or use Ctrl+D or /exit." },
      { type: "h", text: "The chat says no provider is connected" },
      { type: "p", text: "Run zg provider use <id>, or /provider <id> inside the chat. Run zg auth status to check your key." },
      { type: "h", text: "API key missing or malformed" },
      { type: "p", text: "Set the environment variable named by zg auth status and restart zg. Remove stray quotes, spaces or line breaks from the value." },
      { type: "h", text: "Authentication failed, rate limit or model not found" },
      { type: "p", text: "Check the key and your account's access. For rate limits, wait and try again. For a bad model name, use /models and /model <id>." },
      { type: "h", text: "Ollama is not reachable" },
      { type: "p", text: "Start it with ollama serve (or open the app) and check zg config get ollamaEndpoint. Install models yourself with ollama pull <name>; zg never downloads them." },
      { type: "h", text: "The conversation is too long for the model" },
      { type: "p", text: "Nothing is discarded automatically. Use /clear to start fresh or choose a model with a larger context window." },
      { type: "h", text: "zg: command not found after npm link" },
      { type: "p", text: "Make sure npm's global bin directory (npm prefix -g, plus /bin on Unix) is on your PATH." },
    ],
  },
];

export function getDoc(slug: string): DocPage | undefined {
  return docPages.find((d) => d.slug === slug);
}
