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
      { type: "p", text: "ZERO GRAVITY is at version 0.1.0 (Phase 1). It ships the foundation only: there is no AI agent, no AI provider support and no command execution yet." },
      { type: "h", text: "1. Install from source" },
      { type: "p", text: "The npm package is not published yet, so install from the repository. You need Node.js 22 or newer." },
      { type: "code", text: sourceInstall },
      { type: "h", text: "2. Check your system" },
      { type: "code", text: "zg doctor" },
      { type: "h", text: "3. Create your configuration" },
      { type: "code", text: "zg init\nzg config" },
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
    slug: "cli-commands",
    title: "CLI commands",
    summary: "Every command available in 0.1.0.",
    blocks: [
      {
        type: "list",
        items: [
          "zg: show the banner and help",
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
      { type: "p", text: "Designed for is not the same as tested. At 0.1.0 only Ubuntu x64 has been run on a real system. Other platforms have simulated unit tests at most. The Installation page and the repository's docs/PLATFORM-SUPPORT.md track the current status." },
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
          "No shell commands are executed by zg in this phase.",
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
      { type: "h", text: "zg: command not found after npm link" },
      { type: "p", text: "Make sure npm's global bin directory (npm prefix -g, plus /bin on Unix) is on your PATH." },
    ],
  },
];

export function getDoc(slug: string): DocPage | undefined {
  return docPages.find((d) => d.slug === slug);
}
