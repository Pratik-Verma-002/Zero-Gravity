export type PhaseStatus = "planned" | "in-progress" | "completed";

export interface Phase {
  number: number;
  title: string;
  summary: string;
  status: PhaseStatus;
}

/**
 * Phases 1 to 13 follow the project briefs. Phase 15 is awaiting review;
 * later phases are a PROVISIONAL outline. Only change a status
 * to "completed" after the phase has been reviewed and approved.
 */
export const phases: Phase[] = [
  { number: 1, title: "Foundation, website and deployment", summary: "CLI scaffold, platform detection, configuration, diagnostics, official website, CI and Vercel readiness.", status: "completed" },
  { number: 2, title: "Terminal UI and interactive chat", summary: "Interactive chat, slash commands, in-memory sessions and a cross-platform terminal UI.", status: "completed" },
  { number: 3, title: "AI providers", summary: "OpenAI, Anthropic, Gemini, Ollama and OpenAI-compatible endpoints behind one interface, with environment-variable credentials and normalized errors.", status: "completed" },
  { number: 4, title: "Streaming and context management", summary: "Unified streaming engine with timeouts, bounded retry and cancellation; context budgeting, token estimates kept separate from provider-reported usage, and explicit compaction.", status: "completed" },
  { number: 5, title: "Agent engine and task planning", summary: "Task analysis, validated plans, approval, dependency-ordered execution, progress and failure recovery behind a tool interface.", status: "completed" },
  { number: 6, title: "File system and code editing", summary: "Workspace-confined file reading and search, diff-reviewed edits with backups and restore, wired into the agent behind the permission layer.", status: "completed" },
  { number: 7, title: "Terminal command execution", summary: "Command preview, risk classification, explicit approval, bounded streaming output, timeouts and cancellation, wired into the agent behind the same permission layer. Awaiting review.", status: "completed" },
  { number: 8, title: "Git integration and diff preview", summary: "Real Git status, diffs, diff review, named-file staging, approved commits, branches and conflict inspection, behind the same permission and approval layers. No push, pull or history rewriting.", status: "completed" },
  { number: 9, title: "Memory and session management", summary: "Local, user-controlled project memory and global preferences; saved, searchable, resumable sessions with retention, redaction, export and import. Memory is off until enabled.", status: "completed" },
  { number: 10, title: "MCP integration", summary: "Official-SDK MCP client (stdio and Streamable HTTP), a verified-or-honestly-unverified integration catalog, OAuth sign-in, per-tool permissions and approval, resources and prompts as untrusted data. Off until enabled.", status: "completed" },
  { number: 11, title: "Skills, plugins and custom agents", summary: "Untrusted-guidance skills (14 built in), third-party plugins in a separate process with an honest isolation report, and custom agents with delegation limits and conflict handling. Local install only. Plugins are off until enabled.", status: "completed" },
  { number: 12, title: "Advanced coding features", summary: "Text-pattern code intelligence for 9 language families, an optional local index (never stores secrets), language-server support for servers you install (honest fallback, never installs), previewed renames, failure analysis, test discovery and drafts, rule-based review with confidence levels, dependency analysis and documentation drafts. Every change is a diff you approve. Linux and mocks only.", status: "completed" },
  { number: 13, title: "Security and permission system", summary: "One central engine that every file change, command, Git change and external tool call passes through: eight permission levels, strict/balanced/custom modes, protected files, exact-operation approvals, a tamper-evident audit log, network (SSRF) checks, prompt-injection caution and secret redaction. A heuristic layer on top of the earlier approvals, not a sandbox and not a security audit. Linux and mocks only. Awaiting review.", status: "completed" },
  { number: 14, title: "Testing, optimization and compatibility", summary: "Project audit, regression tests across phases, lazy loading and faster startup, large-project benchmarks on generated fixtures, zg diagnostics, CI matrix and an honest compatibility matrix (verified / partial / unverified).", status: "completed" },
  { number: 15, title: "npm publishing and production release", summary: "Package metadata, reproducible build, tarball and install tests, release checklist, release workflow and documentation. Version 0.1.0 was published to npm on 2026-12-06 after the maintainer approved the checklist; review of the phase is pending.", status: "in-progress" },
];