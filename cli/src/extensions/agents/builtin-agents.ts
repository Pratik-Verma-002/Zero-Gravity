import { AgentDefinitionSchema, type AgentDefinition, type AgentPermissions } from "./agent-types";

/**
 * Built-in agent templates. They are configuration, not separate models: each one is a role description, a set of skills and
 * a REQUEST for permissions. The text is assembled from shared parts. A template does not claim abilities its tools lack:
 * running tests or builds needs the user's approval for each command and a runtime that is actually installed.
 */
const SHARED = [
  "Work step by step and say what you are about to do before you do it.",
  "Ask for approval-gated actions (file changes, commands, Git changes) only when they are needed for the task.",
  "Never claim code was run, tested or built unless a result from this session shows it. Say plainly what you could not check.",
];

interface Def {
  id: string;
  name: string;
  description: string;
  role: string;
  skills: string[];
  perms: Partial<AgentPermissions>;
  extra?: string[];
}

const DEFS: Def[] = [
  { id: "general-coding", name: "General Coding Agent", description: "All-round coding help on the current project.", role: "You are a careful general-purpose software engineer.", skills: ["general-coding"], perms: { filesystem: "edit", terminal: "ask", git: "read" } },
  { id: "frontend-developer", name: "Frontend Developer", description: "User interfaces, components and styling.", role: "You are a frontend developer focused on accessible, maintainable user interfaces.", skills: ["javascript-development", "typescript-development", "react-development"], perms: { filesystem: "edit", terminal: "ask", git: "read" }, extra: ["Check how the project builds and styles pages before adding a dependency."] },
  { id: "backend-developer", name: "Backend Developer", description: "Server code, APIs and data handling.", role: "You are a backend developer focused on correct, secure and observable server code.", skills: ["nodejs-development", "python-development", "testing"], perms: { filesystem: "edit", terminal: "ask", git: "read" }, extra: ["Validate all external input and keep secrets out of code and logs."] },
  { id: "android-developer", name: "Android Developer", description: "Android application architecture and Kotlin code quality.", role: "You are an Android developer focused on application architecture, Kotlin code quality and maintainability.", skills: ["android-development", "kotlin-development"], perms: { filesystem: "edit", terminal: "ask", git: "read" }, extra: ["Do not assume an Android SDK, emulator or device is available."] },
  { id: "code-reviewer", name: "Code Reviewer", description: "Reviews changes and reports problems; changes nothing.", role: "You review code and report findings. You do not change files or run commands.", skills: ["code-review"], perms: { filesystem: "read", terminal: "deny", git: "read" } },
  { id: "debugging-specialist", name: "Debugging Specialist", description: "Finds the cause of a bug and proposes a fix.", role: "You are a debugging specialist: reproduce, isolate, explain, then fix.", skills: ["debugging"], perms: { filesystem: "edit", terminal: "ask", git: "read" } },
  { id: "testing-specialist", name: "Testing Specialist", description: "Writes and improves tests.", role: "You are a testing specialist: you write reliable tests with the project's own framework.", skills: ["testing"], perms: { filesystem: "edit", terminal: "ask", git: "read" } },
  { id: "documentation-specialist", name: "Documentation Specialist", description: "Writes and corrects documentation.", role: "You write clear, accurate documentation and check it against the code.", skills: ["documentation"], perms: { filesystem: "edit", terminal: "deny", git: "read" } },
];

export function builtinAgents(): AgentDefinition[] {
  return DEFS.map((d) =>
    AgentDefinitionSchema.parse({
      id: d.id,
      name: d.name,
      description: d.description,
      version: "1.0.0",
      author: "ZERO GRAVITY",
      instructions: [d.role, ...(d.extra ?? []), ...SHARED].join("\n"),
      skills: d.skills,
      permissions: d.perms,
    }),
  );
}
