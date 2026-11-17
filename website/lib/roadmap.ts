export type PhaseStatus = "planned" | "in-progress" | "completed";

export interface Phase {
  number: number;
  title: string;
  summary: string;
  status: PhaseStatus;
}

/**
 * Phases 1 to 3 follow the project briefs. Phases 4 to 15 are a PROVISIONAL
 * outline and should be edited to match the real plan. Only change a status
 * to "completed" after the phase has been reviewed and approved.
 */
export const phases: Phase[] = [
  { number: 1, title: "Foundation, website and deployment", summary: "CLI scaffold, platform detection, configuration, diagnostics, official website, CI and Vercel readiness.", status: "completed" },
  { number: 2, title: "Terminal UI and interactive chat", summary: "Interactive chat, slash commands, in-memory sessions and a cross-platform terminal UI.", status: "completed" },
  { number: 3, title: "AI providers and streaming", summary: "OpenAI, Anthropic, Gemini, Ollama and OpenAI-compatible endpoints behind one interface, with real streaming, environment-variable credentials and normalized errors. Awaiting review.", status: "in-progress" },
  { number: 4, title: "Project awareness", summary: "Read-only file listing, reading and search tools.", status: "planned" },
  { number: 5, title: "File editing", summary: "Diff-based edits with review and approval.", status: "planned" },
  { number: 6, title: "Approval-gated execution", summary: "Running commands only after explicit approval.", status: "planned" },
  { number: 7, title: "Session persistence", summary: "Save, list and resume sessions.", status: "planned" },
  { number: 8, title: "Memory and context", summary: "Project memory and context management.", status: "planned" },
  { number: 9, title: "Skills", summary: "Reusable instruction packs.", status: "planned" },
  { number: 10, title: "MCP integration", summary: "Connect external tool servers.", status: "planned" },
  { number: 11, title: "Advanced terminal UI", summary: "Richer interface features built on the Phase 2 foundation.", status: "planned" },
  { number: 12, title: "Permissions and sandboxing", summary: "Fine-grained permissions and safety controls.", status: "planned" },
  { number: 13, title: "Packaging and publishing", summary: "Verified npm release process.", status: "planned" },
  { number: 14, title: "Extensibility", summary: "Plugins and customisation.", status: "planned" },
  { number: 15, title: "Stabilisation", summary: "Hardening, documentation and a 1.0 release.", status: "planned" },
];
