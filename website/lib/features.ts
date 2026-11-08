export type FeatureStatus = "implemented" | "planned";

export interface Feature {
  title: string;
  description: string;
  status: FeatureStatus;
}

export const features: Feature[] = [
  // Implemented in Phase 1 (verified by running the CLI and its tests).
  {
    title: "CLI foundation",
    description: "The zg command with --help, --version, doctor, init and config, plus clear error handling.",
    status: "implemented",
  },
  {
    title: "Platform detection",
    description:
      "Detects OS, Android vs Termux, CPU architecture, Node.js version, shell and terminal capabilities.",
    status: "implemented",
  },
  {
    title: "Configuration manager",
    description:
      "Validated JSON config in OS-appropriate directories. API keys and tokens are never stored in it.",
    status: "implemented",
  },
  {
    title: "System diagnostics",
    description: "zg doctor reports what it detected on your machine, with human and JSON output.",
    status: "implemented",
  },
  // Planned: nothing below exists yet.
  {
    title: "Multi-provider AI",
    description: "Pluggable AI providers behind one interface.",
    status: "planned",
  },
  {
    title: "AI coding agent",
    description: "An agent that can read your project and propose changes.",
    status: "planned",
  },
  {
    title: "File editing",
    description: "Reviewable, approval-gated edits to files in your project.",
    status: "planned",
  },
  {
    title: "Terminal execution",
    description: "Running commands only with explicit approval.",
    status: "planned",
  },
  {
    title: "MCP integration",
    description: "Connect external tools through the Model Context Protocol.",
    status: "planned",
  },
  {
    title: "Skills",
    description: "Reusable instruction packs for repeatable workflows.",
    status: "planned",
  },
  {
    title: "Session management",
    description: "Save, list and resume conversations.",
    status: "planned",
  },
  {
    title: "Verified cross-platform support",
    description:
      "The code is designed for Linux, macOS, Windows and Termux, but only Linux x64 has been tested on a real system so far.",
    status: "planned",
  },
];
