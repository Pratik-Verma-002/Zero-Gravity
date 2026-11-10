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
      "Run zg to open a styled chat session with clear message separation, timestamps and status messages. There is no AI backend yet, so it says so plainly instead of replying.",
    status: "implemented",
  },
  {
    slug: "slash-commands",
    title: "Slash commands",
    description: "/help, /exit, /quit, /clear, /history, /status, /model and /version. Case-insensitive, and never sent to a backend.",
    status: "implemented",
  },
  {
    slug: "in-memory-sessions",
    title: "In-memory sessions",
    description: "Each run has a unique session id, creation time and ordered message history. Nothing is saved to disk.",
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
  // Planned: nothing below exists yet.
  { slug: "multi-provider-ai", title: "Multi-provider AI", description: "Pluggable AI providers behind one interface. This is the next phase.", status: "planned" },
  { slug: "streaming-responses", title: "Streaming AI responses", description: "Show replies as they are generated. The chat backend interface is already shaped for this.", status: "planned" },
  { slug: "coding-agent", title: "AI coding agent", description: "An agent that can read your project and propose changes.", status: "planned" },
  { slug: "file-editing", title: "File editing", description: "Reviewable, approval-gated edits to files in your project.", status: "planned" },
  { slug: "terminal-execution", title: "Terminal execution", description: "Running commands only with explicit approval.", status: "planned" },
  { slug: "mcp", title: "MCP integration", description: "Connect external tools through the Model Context Protocol.", status: "planned" },
  { slug: "skills", title: "Skills", description: "Reusable instruction packs for repeatable workflows.", status: "planned" },
  { slug: "persistent-sessions", title: "Persistent sessions", description: "Save, list and resume conversations across runs.", status: "planned" },
  {
    slug: "verified-platforms",
    title: "Verified cross-platform support",
    description: "The code is designed for Linux, macOS, Windows and Termux, but only Ubuntu x64 has been tested on a real system so far.",
    status: "planned",
  },
];
