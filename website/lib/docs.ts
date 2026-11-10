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
      { type: "p", text: "ZERO GRAVITY is at version 0.1.0 (Phase 2). It ships an interactive terminal chat, platform detection, configuration and diagnostics. There is no AI provider support, no coding agent and no command execution yet, so the chat cannot produce AI replies." },
      { type: "h", text: "1. Install from source" },
      { type: "p", text: "The npm package is not published yet, so install from the repository. You need Node.js 22 or newer." },
      { type: "code", text: sourceInstall },
      { type: "h", text: "2. Check your system" },
      { type: "code", text: "zg doctor" },
      { type: "h", text: "3. Create your configuration" },
      { type: "code", text: "zg init\nzg config" },
      { type: "h", text: "4. Open the chat" },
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
      { type: "p", text: "The npm package (provisionally named zero-gravity-cli) is not published yet. See the Installation page for per-platform commands and their current status." },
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
      { type: "h", text: "Current provider status" },
      { type: "p", text: "No AI provider is connected in this version. When you send a message, zg tells you that no provider is available and that provider integration is planned for the next phase. It never fabricates a reply. Your message is kept in the session history only; nothing is sent anywhere." },
      { type: "h", text: "Slash commands" },
      {
        type: "list",
        items: [
          "/help: show available commands",
          "/exit and /quit: leave Zero Gravity",
          "/clear: clear the screen and reset the conversation",
          "/history: show this session's messages",
          "/status: show session, backend and terminal status",
          "/model: show the configured model status",
          "/version: show the version",
        ],
      },
      { type: "p", text: "Commands are case-insensitive. Unknown commands get a suggestion and are never sent as messages." },
      { type: "h", text: "Keys" },
      {
        type: "list",
        items: [
          "Enter: send the line",
          "Ctrl+C: cancel a running request; otherwise clear what you typed; on an empty prompt, exit",
          "Ctrl+D on an empty prompt: exit",
        ],
      },
      { type: "h", text: "Sessions" },
      { type: "p", text: "Each run creates one session with a unique id, a start time and an ordered message history. Sessions live in memory only. They are lost when you exit, and there is no resume yet. Saving and resuming sessions is planned for a later phase." },
      { type: "h", text: "Piped input" },
      { type: "p", text: "When input is not a terminal, zg reads one line at a time, prints plain text without colours, a prompt or screen clearing, and exits at the end of input." },
      { type: "code", text: "printf '/version\\n/exit\\n' | zg" },
      { type: "h", text: "Known limitations" },
      {
        type: "list",
        items: [
          "No AI replies: no provider integration yet.",
          "No streaming display yet. The backend interface is prepared for it.",
          "No persistent history, no resume, no multi-line input.",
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
          "approvalMode: ask, auto-edit or read-only (stored now; takes effect when tools arrive in later phases)",
          "preferences.<name>: small string, number or boolean values",
        ],
      },
      { type: "p", text: "The file is validated on every load. API keys and tokens are never stored here, and zg refuses to save values that look like credentials." },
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
    summary: "Not available yet.",
    blocks: [
      { type: "p", text: "No AI providers are implemented in 0.1.0. The configuration already has defaultProvider and defaultModel fields so settings carry forward, but they do nothing yet. Provider support is planned for a later phase." },
    ],
  },
  {
    slug: "security",
    title: "Security",
    summary: "What Phase 1 does to stay safe.",
    blocks: [
      {
        type: "list",
        items: [
          "No shell commands are executed by zg in this phase, and the chat never modifies your files.",
          "Text typed into or shown by the chat has terminal control characters removed, so it cannot inject escape sequences.",
          "Config files are written atomically with owner-only permissions where the OS supports it, and never through symbolic links.",
          "Credential-looking keys and values are refused by zg config, and error output is scrubbed of common token formats.",
          "All config input is validated with a strict schema; unknown keys are rejected.",
          "The website has no backend, database or secrets.",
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
      { type: "h", text: "The chat never answers" },
      { type: "p", text: "That is expected in this version: no AI provider is connected yet. Run /status to confirm." },
      { type: "h", text: "zg: command not found after npm link" },
      { type: "p", text: "Make sure npm's global bin directory (npm prefix -g, plus /bin on Unix) is on your PATH." },
    ],
  },
];

export function getDoc(slug: string): DocPage | undefined {
  return docPages.find((d) => d.slug === slug);
}
