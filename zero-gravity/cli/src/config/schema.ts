import { z } from "zod";
import { SecuritySettingsSchema } from "../security/policy";

export const THEMES = ["default", "mono"] as const;
/**
 * Approval modes are stored now so the setting exists from day one.
 * They have no effect until a later phase adds tool execution.
 */
export const APPROVAL_MODES = ["ask", "auto-edit", "read-only"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

/** Settings for the OpenAI-compatible custom endpoint. Holds the NAME of an env var, never a key. */
export const CustomEndpointSchema = z
  .object({
    url: z.string().min(1).max(300),
    /** Name of the environment variable holding the key (not the key). Null if the server needs none. */
    envVar: z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "must be an environment variable NAME")
      .nullable()
      .default(null),
    displayName: z.string().min(1).max(60).nullable().default(null),
    requiresKey: z.boolean().default(true),
  })
  .strict();

export type CustomEndpoint = z.infer<typeof CustomEndpointSchema>;

export const CONFIG_VERSION = 2 as const;

const int = (min: number, max: number) => z.number().int().min(min).max(max);

/**
 * Context-window settings (Phase 4). Sizes are counts of model tokens. The names avoid the word "token"
 * on purpose: `zg config set` refuses keys that look like credential settings.
 * Nothing here is tied to one provider: the window is whatever the user says the model supports.
 */
export const ContextSettingsSchema = z
  .object({
    /** Context window size to budget against, in tokens. */
    windowSize: int(1_000, 10_000_000).default(128_000),
    /** Warn when the conversation reaches this percentage of the usable window. */
    warnAtPercent: int(1, 99).default(75),
    /** Tokens kept free for the model's reply. */
    replyReserve: int(0, 1_000_000).default(4_096),
    compaction: z
      .object({
        enabled: z.boolean().default(true),
        /** Offer compaction when the conversation reaches this percentage of the usable window. */
        thresholdPercent: int(1, 99).default(85),
        /** Messages at the end of the conversation that compaction never touches. */
        keepRecentMessages: int(2, 200).default(6),
      })
      .strict()
      .default({}),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.warnAtPercent >= c.compaction.thresholdPercent) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["warnAtPercent"], message: "must be lower than compaction.thresholdPercent" });
    }
    if (c.replyReserve >= c.windowSize) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["replyReserve"], message: "must be smaller than windowSize" });
    }
  });

export type ContextSettings = z.infer<typeof ContextSettingsSchema>;

export const NetworkSettingsSchema = z
  .object({
    /** A request fails with a timeout if nothing arrives for this long. */
    requestTimeoutSeconds: int(5, 3_600).default(120),
    retry: z
      .object({
        /** Total attempts including the first. 1 turns retries off. */
        maxAttempts: int(1, 10).default(3),
        baseDelayMs: int(100, 60_000).default(1_000),
      })
      .strict()
      .default({}),
  })
  .strict();

export const AgentSettingsSchema = z
  .object({
    /** Turn the /task commands on or off. */
    enabled: z.boolean().default(true),
    /** Plans with more steps than this are rejected. */
    maxSteps: int(1, 50).default(15),
    /** How many times the model may be asked to correct an invalid analysis or plan. */
    maxPlanRepairs: int(0, 5).default(2),
  })
  .strict();

export type AgentSettings = z.infer<typeof AgentSettingsSchema>;

const readPermission = z.enum(["allow", "deny"]);
/** Writes can only ever be "ask" or "deny": no setting turns file changes into silent changes. */
const writePermission = z.enum(["ask", "deny"]);

export const FilesystemSettingsSchema = z
  .object({
    /** Explicit workspace folder. When null, the project containing the folder zg was started in is used. */
    projectRoot: z.string().min(1).max(1_000).nullable().default(null),
    /** Largest file zg will read or edit in one piece. */
    maxFileBytes: int(1_024, 5_000_000).default(1_000_000),
    search: z
      .object({ maxResults: int(1, 1_000).default(100), maxFilesScanned: int(100, 50_000).default(5_000) })
      .strict()
      .default({}),
    /** Extra directory names to skip (added to the built-in list and .gitignore). */
    ignoredDirs: z.array(z.string().min(1).max(100)).max(100).default([]),
    /** Extra .gitignore-style patterns to skip. */
    ignoredPatterns: z.array(z.string().min(1).max(200)).max(100).default([]),
    backups: z.boolean().default(true),
    /** Show a diff and ask before any change (always true in "ask" approval mode). */
    diffPreview: z.boolean().default(true),
    permissions: z
      .object({
        read: readPermission.default("allow"),
        search: readPermission.default("allow"),
        create: writePermission.default("ask"),
        edit: writePermission.default("ask"),
        delete: writePermission.default("ask"),
        rename: writePermission.default("ask"),
        move: writePermission.default("ask"),
      })
      .strict()
      .default({}),
  })
  .strict();

export type FilesystemSettings = z.infer<typeof FilesystemSettingsSchema>;

/** Names that can never be passed to a child process, whatever the allowlist says. */
export const NEVER_PASS_ENV = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OLLAMA_API_KEY"] as const;
const envName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "must be an environment variable NAME")
  .refine((n) => !/(api[-_]?key|secret|token|passw(or)?d|credential|auth|private)/i.test(n), "names that look like credentials can never be passed to commands")
  .refine((n) => !/^ZG_/i.test(n) && !(NEVER_PASS_ENV as readonly string[]).includes(n.toUpperCase()), "this variable can never be passed to commands");
const programName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/, "must be a program name such as 'curl' (no paths)");

/**
 * Command execution. Every key here can only make things stricter or tune limits: there is no setting
 * that skips approval, disables risk classification or output redaction, or turns off workspace checks.
 */
export const ExecutionSettingsSchema = z
  .object({
    /** "deny" switches command execution off entirely. Commands can never run without per-command approval. */
    permission: z.enum(["ask", "deny"]).default("ask"),
    timeoutSeconds: int(1, 3_600).default(120),
    maxOutputBytes: int(1_024, 5_000_000).default(200_000),
    maxConcurrent: int(1, 4).default(1),
    /** Seconds to wait after a polite stop request before forcing a process to end. */
    killGraceSeconds: int(1, 30).default(3),
    /** Shell syntax (pipes, &&, redirects). "deny" refuses it; "ask" allows it only with the stronger confirmation. */
    shell: z.enum(["deny", "ask"]).default("deny"),
    /** Also require the stronger confirmation for medium-risk commands. */
    confirmMedium: z.boolean().default(false),
    /** Working folder inside the project used when a command does not name one. */
    defaultCwd: z.string().min(1).max(260).default("."),
    /** Extra variable NAMES passed to commands (on top of a small safe default list). */
    envAllowlist: z.array(envName).max(50).default([]),
    /** Extra program names that are always refused (can only add to the built-in list). */
    extraBlockedPrograms: z.array(programName).max(100).default([]),
  })
  .strict();

export type ExecutionSettings = z.infer<typeof ExecutionSettingsSchema>;

/**
 * Git integration. Reading is always safe; every change (staging, committing, creating or switching
 * branches) needs the user's approval of an exact preview. "deny" switches an operation off. No key here
 * can skip an approval, allow force/destructive operations, or turn off URL and secret protection.
 */
export const GitSettingsSchema = z
  .object({
    /** "deny" switches the whole Git integration off. */
    permission: z.enum(["ask", "deny"]).default("ask"),
    /** Staging and unstaging (always previewed and approved when not denied). */
    staging: z.enum(["ask", "deny"]).default("ask"),
    /** Creating commits (always previewed and approved when not denied). */
    commit: z.enum(["ask", "deny"]).default("ask"),
    /** Creating and switching branches (always approved when not denied). */
    branches: z.enum(["ask", "deny"]).default("ask"),
    /** Default number of commits listed by /git log. */
    logLimit: int(1, 200).default(20),
    /** Files listed by /git status before the list is cut short. */
    statusMaxFiles: int(10, 5_000).default(300),
    diffMaxLines: int(50, 50_000).default(800),
    diffMaxFiles: int(1, 500).default(60),
    /** Largest diff read from Git (bytes). Larger output is cut with a notice. */
    diffMaxBytes: int(10_000, 5_000_000).default(1_000_000),
    conflictMaxRegions: int(1, 100).default(20),
    conflictPreviewLines: int(1, 100).default(12),
    /** Let the AI suggest commit messages from the staged diff (the diff is sent to your provider). */
    suggestCommitMessage: z.boolean().default(true),
  })
  .strict();

export type GitSettings = z.infer<typeof GitSettingsSchema>;

/**
 * Persistent memory (Phase 9). OFF until the user turns it on. Sensitive-data exclusion cannot be switched off:
 * the key exists so the policy is visible, and only "true" is accepted.
 */
export const MemorySettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    projectMemory: z.boolean().default(true),
    globalPreferences: z.boolean().default(true),
    /** When memory is on, store a short summary of each finished session as a project memory entry. */
    autoSave: z.boolean().default(false),
    autoSummarize: z.boolean().default(true),
    excludeSensitiveData: z.literal(true, { errorMap: () => ({ message: "sensitive-data exclusion cannot be turned off" }) }).default(true),
    maxEntries: int(10, 2_000).default(500),
    maxEntryChars: int(50, 2_000).default(1_000),
  })
  .strict();
export type MemorySettings = z.infer<typeof MemorySettingsSchema>;

/** Saved chat sessions (Phase 9). Messages are redacted before they are written. */
export const SessionSettingsSchema = z
  .object({
    autoSave: z.boolean().default(true),
    autoSummarize: z.boolean().default(true),
    /** Sessions untouched for this many days are offered for deletion by `zg sessions cleanup`. 0 = keep until deleted. */
    retentionDays: int(0, 3_650).default(30),
    /** Ask before deleting (a delete is never silent either way: it always needs an explicit command). */
    confirmBeforeDelete: z.boolean().default(true),
    maxMessages: int(10, 20_000).default(2_000),
    maxSessions: int(1, 5_000).default(200),
  })
  .strict();
export type SessionSettings = z.infer<typeof SessionSettingsSchema>;

/** Names: server ids are used in tool ids ("server.tool"), so no dots. */
export const mcpServerName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "server names use lowercase letters, digits, '-' or '_' (max 40)");
const mcpEnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "must be an environment variable NAME");

/**
 * One MCP server (Phase 10). Credentials are NEVER stored here: `env` maps a variable the server expects to the NAME of a
 * variable in your own environment, and `credentialEnv` names the variable holding a bearer token for HTTP servers.
 */
export const McpServerSchema = z
  .object({
    transport: z.enum(["stdio", "http"]),
    command: z.string().min(1).max(500).optional(),
    args: z.array(z.string().max(1_000)).max(50).default([]),
    url: z.string().min(1).max(2_000).optional(),
    enabled: z.boolean().default(true),
    /** child variable name -> NAME of a variable in the user's environment (never a value). */
    env: z.record(mcpEnvName, mcpEnvName).default({}),
    /** HTTP: how the server authenticates. "env" sends the variable named in `credentialEnv` as a bearer header. */
    authMethod: z.enum(["none", "env", "oauth"]).default("none"),
    credentialEnv: mcpEnvName.optional(),
    /** Catalog entry this server was created from (informational). */
    integration: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
    /** Only usable from this project folder (absolute path). Absent = usable everywhere. */
    projectPath: z.string().min(1).max(1_000).optional(),
    /** Per-tool decisions. Absent = ask every time. "deny" hides and blocks a tool. */
    toolPolicy: z.record(z.string().min(1).max(128), z.enum(["ask", "allow", "deny"])).default({}),
    /** Capabilities the user switched off for the AI (resources and prompts are never given to the AI automatically). */
    allowResources: z.boolean().default(true),
    allowPrompts: z.boolean().default(true),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.transport === "stdio" && !v.command) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["command"], message: "a stdio server needs a command" });
    if (v.transport === "stdio" && v.url) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["url"], message: "a stdio server has no url" });
    if (v.transport === "http" && !v.url) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["url"], message: "an http server needs a url" });
    if (v.transport === "http" && v.command) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["command"], message: "an http server has no command" });
    if (v.authMethod === "env" && !v.credentialEnv) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["credentialEnv"], message: "authMethod env needs credentialEnv (the NAME of a variable)" });
    if (v.transport === "stdio" && v.authMethod === "oauth") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["authMethod"], message: "OAuth is for http servers only" });
  });
export type McpServerConfig = z.infer<typeof McpServerSchema>;

/**
 * MCP integration (Phase 10). OFF until the user turns it on. Servers are untrusted: nothing here can skip the approval
 * of a tool call, the secret/path protections, or the size limits.
 */
export const McpSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    servers: z
      .record(mcpServerName, McpServerSchema)
      .default({})
      .refine((v) => Object.keys(v).length <= 50, "at most 50 servers"),
    connectTimeoutSeconds: int(1, 300).default(30),
    requestTimeoutSeconds: int(1, 3_600).default(60),
    maxResultBytes: int(1_024, 5_000_000).default(100_000),
    maxResourceBytes: int(1_024, 20_000_000).default(1_000_000),
    maxToolsPerServer: int(1, 1_000).default(200),
  })
  .strict();
export type McpSettings = z.infer<typeof McpSettingsSchema>;

/**
 * Skills, plugins and custom agents (Phase 11). Skills are guidance the user switches on. Plugins are third-party code and stay
 * OFF until enabled. Custom agents never get more than the global approval and permission settings allow.
 */
export const ExtensionsSettingsSchema = z
  .object({
    skills: z
      .object({ enabled: z.boolean().default(true), maxActive: int(1, 20).default(5), maxContextChars: int(1_000, 100_000).default(24_000) })
      .strict()
      .default({}),
    plugins: z
      .object({ enabled: z.boolean().default(false), startTimeoutSeconds: int(1, 120).default(10), callTimeoutSeconds: int(1, 600).default(30), maxResultBytes: int(1_024, 5_000_000).default(100_000) })
      .strict()
      .default({}),
    agents: z
      .object({ enabled: z.boolean().default(true), maxDelegationDepth: int(0, 3).default(1), maxConcurrent: int(1, 8).default(2), timeoutSeconds: int(10, 7_200).default(900), maxRuns: int(1, 500).default(50) })
      .strict()
      .default({}),
  })
  .strict();
export type ExtensionsSettings = z.infer<typeof ExtensionsSettingsSchema>;

/**
 * Advanced coding features (Phase 12). Indexing is OFF for automatic use: with `indexing.enabled` false zg never builds,
 * refreshes or injects an index on its own. Commands the user types (`zg index`, `/index build`) still work and say so.
 * LSP is off until enabled and zg only starts servers that are already installed (or that you configured).
 */
export const AdvancedSettingsSchema = z
  .object({
    indexing: z
      .object({ enabled: z.boolean().default(false), maxFiles: int(10, 200_000).default(20_000), maxFileBytes: int(1_024, 5_000_000).default(1_000_000), contextChars: int(1_000, 200_000).default(12_000) })
      .strict()
      .default({}),
    lsp: z
      .object({
        enabled: z.boolean().default(false),
        startTimeoutSeconds: int(1, 120).default(20),
        requestTimeoutSeconds: int(1, 120).default(15),
        /** language id -> the command that starts its language server. Commands run without a shell. */
        servers: z.record(z.string().regex(/^[a-z][a-z0-9+#-]{0,30}$/), z.object({ command: z.string().min(1).max(300), args: z.array(z.string().max(300)).max(20).default([]) }).strict()).default({}),
      })
      .strict()
      .default({}),
  })
  .strict();
export type AdvancedSettings = z.infer<typeof AdvancedSettingsSchema>;

export type NetworkSettings = z.infer<typeof NetworkSettingsSchema>;

const preferenceKey = z.string().regex(/^[a-zA-Z][\w-]{0,39}$/, "invalid preference name");
const preferenceValue = z.union([z.string().max(200), z.number().finite(), z.boolean()]);

export const ConfigSchema = z
  .object({
    version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
    defaultProvider: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "must be lowercase letters, digits, '-' or '_'")
      .nullable()
      .default(null),
    defaultModel: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[\w.:/@-]+$/, "contains unsupported characters")
      .nullable()
      .default(null),
    /** Ollama base URL; null means http://localhost:11434. */
    ollamaEndpoint: z.string().min(1).max(300).nullable().default(null),
    customEndpoint: CustomEndpointSchema.nullable().default(null),
    theme: z.enum(THEMES).default("default"),
    streaming: z.boolean().default(true),
    context: ContextSettingsSchema.default({}),
    network: NetworkSettingsSchema.default({}),
    agent: AgentSettingsSchema.default({}),
    filesystem: FilesystemSettingsSchema.default({}),
    execution: ExecutionSettingsSchema.default({}),
    git: GitSettingsSchema.default({}),
    memory: MemorySettingsSchema.default({}),
    sessions: SessionSettingsSchema.default({}),
    mcp: McpSettingsSchema.default({}),
    extensions: ExtensionsSettingsSchema.default({}),
    advanced: AdvancedSettingsSchema.default({}),
    security: SecuritySettingsSchema.default({}),
    /** Optional standing instructions sent with every request as the system message. */
    systemPrompt: z.string().min(1).max(4_000).nullable().default(null),
    approvalMode: z.enum(APPROVAL_MODES).default("ask"),
    preferences: z
      .record(preferenceKey, preferenceValue)
      .default({})
      .refine((value) => Object.keys(value).length <= 50, "at most 50 preferences"),
  })
  .strict();

export type Config = z.infer<typeof ConfigSchema>;

/**
 * Upgrade older config objects to the current shape IN MEMORY. Nothing is written
 * to disk here; the file only changes when the user saves a setting.
 * Returns the upgraded object and the version it came from (null if already current).
 */
export function migrateConfig(raw: unknown): { value: unknown; migratedFrom: number | null } {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (obj["version"] === 1) return { value: { ...obj, version: CONFIG_VERSION }, migratedFrom: 1 };
  }
  return { value: raw, migratedFrom: null };
}

export function defaultConfig(): Config {
  return ConfigSchema.parse({});
}
