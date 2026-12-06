import { ZgError } from "../utils/errors";
import { looksLikeSecretKey, looksLikeSecretValue } from "../utils/redact";
import { validateDisplayName, validateEndpoint, validateEnvVarName, validateModelId } from "../providers/endpoint";
import { ConfigSchema, type Config } from "./schema";

export const SETTABLE_KEYS = [
  "defaultProvider",
  "defaultModel",
  "theme",
  "streaming",
  "systemPrompt",
  "context.windowSize",
  "context.warnAtPercent",
  "context.replyReserve",
  "context.compaction.enabled",
  "context.compaction.thresholdPercent",
  "context.compaction.keepRecentMessages",
  "network.requestTimeoutSeconds",
  "network.retry.maxAttempts",
  "network.retry.baseDelayMs",
  "agent.enabled",
  "agent.maxSteps",
  "agent.maxPlanRepairs",
  "filesystem.projectRoot",
  "filesystem.maxFileBytes",
  "filesystem.search.maxResults",
  "filesystem.search.maxFilesScanned",
  "filesystem.backups",
  "filesystem.diffPreview",
  "filesystem.permissions.<read|search|create|edit|delete|rename|move>",
  "execution.permission",
  "execution.timeoutSeconds",
  "execution.maxOutputBytes",
  "execution.maxConcurrent",
  "execution.killGraceSeconds",
  "execution.shell",
  "execution.confirmMedium",
  "execution.defaultCwd",
  "execution.envAllowlist",
  "execution.extraBlockedPrograms",
  "git.permission",
  "git.staging",
  "git.commit",
  "git.branches",
  "git.logLimit",
  "git.statusMaxFiles",
  "git.diffMaxLines",
  "git.diffMaxFiles",
  "git.diffMaxBytes",
  "git.conflictMaxRegions",
  "git.conflictPreviewLines",
  "git.suggestCommitMessage",
  "memory.enabled",
  "memory.projectMemory",
  "memory.globalPreferences",
  "memory.autoSave",
  "memory.autoSummarize",
  "memory.excludeSensitiveData",
  "memory.maxEntries",
  "memory.maxEntryChars",
  "sessions.autoSave",
  "sessions.autoSummarize",
  "sessions.retentionDays",
  "sessions.confirmBeforeDelete",
  "sessions.maxMessages",
  "sessions.maxSessions",
  "mcp.enabled",
  "mcp.connectTimeoutSeconds",
  "mcp.requestTimeoutSeconds",
  "mcp.maxResultBytes",
  "mcp.maxResourceBytes",
  "mcp.maxToolsPerServer",
  "extensions.skills.enabled",
  "extensions.skills.maxActive",
  "extensions.skills.maxContextChars",
  "extensions.plugins.enabled",
  "extensions.plugins.startTimeoutSeconds",
  "extensions.plugins.callTimeoutSeconds",
  "extensions.plugins.maxResultBytes",
  "extensions.agents.enabled",
  "extensions.agents.maxDelegationDepth",
  "extensions.agents.maxConcurrent",
  "extensions.agents.timeoutSeconds",
  "extensions.agents.maxRuns",
  "advanced.indexing.enabled",
  "advanced.indexing.maxFiles",
  "advanced.indexing.maxFileBytes",
  "advanced.indexing.contextChars",
  "advanced.lsp.enabled",
  "advanced.lsp.startTimeoutSeconds",
  "advanced.lsp.requestTimeoutSeconds",
  "security.mode",
  "security.levels.<level>",
  "security.audit.enabled",
  "security.audit.retentionDays",
  "security.audit.maxBytes",
  "security.allowSessionGrants",
  "security.allowPersistentGrants",
  "security.grantMinutes",
  "approvalMode",
  "ollamaEndpoint",
  "customEndpoint.url",
  "customEndpoint.envVar",
  "customEndpoint.displayName",
  "customEndpoint.requiresKey",
  "preferences.<name>",
] as const;

const NULLISH = new Set(["", "none", "null", "unset"]);

function parseBoolean(raw: string): boolean {
  const v = raw.toLowerCase();
  if (["true", "on", "yes", "1"].includes(v)) return true;
  if (["false", "off", "no", "0"].includes(v)) return false;
  throw new ZgError(`expected true or false, got "${raw}"`);
}

function parsePreference(raw: string): string | number | boolean {
  const v = raw.toLowerCase();
  if (v === "true") return true;
  if (v === "false") return false;
  if (raw.trim() !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

function validate(candidate: unknown): Config {
  const result = ConfigSchema.safeParse(candidate);
  if (!result.success) {
    const detail = result.error.issues
      .map((i) => `${i.path.join(".") || "value"}: ${i.message}`)
      .join("; ");
    throw new ZgError(`invalid value (${detail})`);
  }
  return result.data;
}

type NestedKind = "int" | "boolean";
const NESTED_KEYS: Readonly<Record<string, NestedKind>> = {
  "context.windowSize": "int",
  "context.warnAtPercent": "int",
  "context.replyReserve": "int",
  "context.compaction.enabled": "boolean",
  "context.compaction.thresholdPercent": "int",
  "context.compaction.keepRecentMessages": "int",
  "network.requestTimeoutSeconds": "int",
  "network.retry.maxAttempts": "int",
  "network.retry.baseDelayMs": "int",
  "agent.enabled": "boolean",
  "agent.maxSteps": "int",
  "agent.maxPlanRepairs": "int",
  "filesystem.maxFileBytes": "int",
  "filesystem.search.maxResults": "int",
  "filesystem.search.maxFilesScanned": "int",
  "filesystem.backups": "boolean",
  "filesystem.diffPreview": "boolean",
  "execution.timeoutSeconds": "int",
  "execution.maxOutputBytes": "int",
  "execution.maxConcurrent": "int",
  "execution.killGraceSeconds": "int",
  "execution.confirmMedium": "boolean",
  "git.logLimit": "int",
  "git.statusMaxFiles": "int",
  "git.diffMaxLines": "int",
  "git.diffMaxFiles": "int",
  "git.diffMaxBytes": "int",
  "git.conflictMaxRegions": "int",
  "git.conflictPreviewLines": "int",
  "git.suggestCommitMessage": "boolean",
  "memory.enabled": "boolean",
  "memory.projectMemory": "boolean",
  "memory.globalPreferences": "boolean",
  "memory.autoSave": "boolean",
  "memory.autoSummarize": "boolean",
  "memory.excludeSensitiveData": "boolean",
  "memory.maxEntries": "int",
  "memory.maxEntryChars": "int",
  "sessions.autoSave": "boolean",
  "sessions.autoSummarize": "boolean",
  "sessions.retentionDays": "int",
  "sessions.confirmBeforeDelete": "boolean",
  "sessions.maxMessages": "int",
  "sessions.maxSessions": "int",
  "mcp.enabled": "boolean",
  "mcp.connectTimeoutSeconds": "int",
  "mcp.requestTimeoutSeconds": "int",
  "mcp.maxResultBytes": "int",
  "mcp.maxResourceBytes": "int",
  "mcp.maxToolsPerServer": "int",
  "advanced.indexing.enabled": "boolean",
  "advanced.indexing.maxFiles": "int",
  "advanced.indexing.maxFileBytes": "int",
  "advanced.indexing.contextChars": "int",
  "advanced.lsp.enabled": "boolean",
  "advanced.lsp.startTimeoutSeconds": "int",
  "advanced.lsp.requestTimeoutSeconds": "int",
  "security.audit.enabled": "boolean",
  "security.audit.retentionDays": "int",
  "security.audit.maxBytes": "int",
  "security.allowSessionGrants": "boolean",
  "security.allowPersistentGrants": "boolean",
  "security.grantMinutes": "int",
  "extensions.skills.enabled": "boolean",
  "extensions.skills.maxActive": "int",
  "extensions.skills.maxContextChars": "int",
  "extensions.plugins.enabled": "boolean",
  "extensions.plugins.startTimeoutSeconds": "int",
  "extensions.plugins.callTimeoutSeconds": "int",
  "extensions.plugins.maxResultBytes": "int",
  "extensions.agents.enabled": "boolean",
  "extensions.agents.maxDelegationDepth": "int",
  "extensions.agents.maxConcurrent": "int",
  "extensions.agents.timeoutSeconds": "int",
  "extensions.agents.maxRuns": "int",
};
const GIT_ENUMS = new Set(["git.permission", "git.staging", "git.commit", "git.branches"]);
const EXEC_ENUMS: Readonly<Record<string, readonly string[]>> = { "execution.permission": ["ask", "deny"], "execution.shell": ["deny", "ask"] };
const EXEC_LISTS = new Set(["execution.envAllowlist", "execution.extraBlockedPrograms"]);

function parseInteger(raw: string): number {
  const t = raw.trim().replace(/[_,]/g, "");
  if (!/^\d+$/.test(t)) throw new ZgError(`expected a whole number, got "${raw}"`);
  return Number(t);
}

/** Return a copy of `config` with the dotted path set to `value` (no validation; callers validate). */
function withPath(config: Config, path: readonly string[], value: unknown): unknown {
  const root = { ...config } as Record<string, unknown>;
  let node = root;
  for (const part of path.slice(0, -1)) {
    node[part] = { ...((node[part] as Record<string, unknown> | undefined) ?? {}) };
    node = node[part] as Record<string, unknown>;
  }
  node[path[path.length - 1] as string] = value;
  return root;
}

/** Read a single key from a config. Throws ZgError for unknown keys. */
export function getConfigValue(config: Config, key: string): unknown {
  if (key in NESTED_KEYS) {
    let node: unknown = config;
    for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
    return node ?? null;
  }
  if (key === "filesystem.projectRoot") return config.filesystem.projectRoot;
  if (key in EXEC_ENUMS || EXEC_LISTS.has(key) || key === "execution.defaultCwd") return (config.execution as Record<string, unknown>)[key.slice("execution.".length)];
  if (GIT_ENUMS.has(key)) return (config.git as Record<string, unknown>)[key.slice("git.".length)];
  if (key.startsWith("filesystem.permissions.")) {
    const v = (config.filesystem.permissions as Record<string, unknown>)[key.slice("filesystem.permissions.".length)];
    if (v === undefined) throw new ZgError(`unknown config key "${key}"`, { hint: `valid keys: ${SETTABLE_KEYS.join(", ")}` });
    return v;
  }
  if (key === "security.mode") return config.security.mode;
  if (key.startsWith("security.levels.")) return (config.security.levels as Record<string, unknown>)[key.slice("security.levels.".length)] ?? null;
  if (key.startsWith("preferences.")) {
    return config.preferences[key.slice("preferences.".length)] ?? null;
  }
  if (key.startsWith("customEndpoint.")) {
    const field = key.slice("customEndpoint.".length);
    const ce = config.customEndpoint as Record<string, unknown> | null;
    if (!["url", "envVar", "displayName", "requiresKey"].includes(field)) {
      throw new ZgError(`unknown config key "${key}"`, { hint: `valid keys: ${SETTABLE_KEYS.join(", ")}` });
    }
    return ce?.[field] ?? null;
  }
  if (key === "version" || !(key in config)) {
    throw new ZgError(`unknown config key "${key}"`, {
      hint: `valid keys: ${SETTABLE_KEYS.join(", ")}`,
    });
  }
  return config[key as keyof Config];
}

/** Return a new config with one key changed. Never mutates the input; always re-validates. */
export function setConfigValue(config: Config, key: string, raw: string): Config {
  if (looksLikeSecretKey(key)) {
    throw new ZgError(`"${key}" looks like a credential setting`, {
      hint: "zg never stores API keys or tokens in its config file.",
    });
  }
  if (looksLikeSecretValue(raw)) {
    throw new ZgError("that value looks like a credential and was not saved", {
      hint: "zg never stores API keys or tokens in its config file.",
    });
  }

  if (key === "security.mode") return validate(withPath(config, ["security", "mode"], raw.toLowerCase()));
  if (key.startsWith("security.levels.")) {
    const lv = key.slice("security.levels.".length);
    if (!["read-only", "analyze", "modify", "command", "dependency", "git", "external", "admin"].includes(lv)) throw new ZgError(`unknown permission level "${lv}"`, { hint: "levels: read-only, analyze, modify, command, dependency, git, external, admin" });
    return validate(withPath(config, ["security", "levels", lv], NULLISH.has(raw.toLowerCase()) ? undefined : raw.toLowerCase()));
  }
  if (key.startsWith("preferences.")) {
    const name = key.slice("preferences.".length);
    return validate({ ...config, preferences: { ...config.preferences, [name]: parsePreference(raw) } });
  }

  if (key === "filesystem.projectRoot") {
    if (NULLISH.has(raw.toLowerCase())) return validate(withPath(config, ["filesystem", "projectRoot"], null));
    return validate(withPath(config, ["filesystem", "projectRoot"], raw));
  }
  if (key in EXEC_ENUMS) return validate(withPath(config, ["execution", key.slice("execution.".length)], raw.toLowerCase()));
  if (GIT_ENUMS.has(key)) return validate(withPath(config, ["git", key.slice("git.".length)], raw.toLowerCase()));
  if (key === "execution.defaultCwd") return validate(withPath(config, ["execution", "defaultCwd"], raw));
  if (EXEC_LISTS.has(key)) {
    const items = NULLISH.has(raw.toLowerCase()) ? [] : raw.split(/[,\s]+/).filter((x) => x !== "");
    return validate(withPath(config, ["execution", key.slice("execution.".length)], items));
  }
  if (key.startsWith("filesystem.permissions.")) {
    const name = key.slice("filesystem.permissions.".length);
    if (!["read", "search", "create", "edit", "delete", "rename", "move"].includes(name)) throw new ZgError(`unknown config key "${key}"`, { hint: `valid keys: ${SETTABLE_KEYS.join(", ")}` });
    return validate(withPath(config, ["filesystem", "permissions", name], raw.toLowerCase()));
  }

  if (key.startsWith("customEndpoint.")) return setCustomEndpointField(config, key.slice("customEndpoint.".length), raw);

  const kind = NESTED_KEYS[key];
  if (kind) {
    const value = kind === "boolean" ? parseBoolean(raw) : parseInteger(raw);
    return validate(withPath(config, key.split("."), value));
  }

  switch (key) {
    case "systemPrompt": {
      if (NULLISH.has(raw.toLowerCase())) return validate({ ...config, systemPrompt: null });
      return validate({ ...config, systemPrompt: raw });
    }
    case "ollamaEndpoint": {
      if (NULLISH.has(raw.toLowerCase())) return validate({ ...config, ollamaEndpoint: null });
      const v = validateEndpoint(raw, { allowInsecureHttp: false });
      if (!v.ok) throw new ZgError(`invalid endpoint: ${v.reason}`);
      return validate({ ...config, ollamaEndpoint: v.value });
    }
    case "defaultModel": {
      if (NULLISH.has(raw.toLowerCase())) return validate({ ...config, defaultModel: null });
      const v = validateModelId(raw);
      if (!v.ok) throw new ZgError(v.reason);
      return validate({ ...config, defaultModel: v.value });
    }
    case "defaultProvider":
      return validate({ ...config, [key]: NULLISH.has(raw.toLowerCase()) ? null : raw });
    case "theme":
    case "approvalMode":
      return validate({ ...config, [key]: raw });
    case "streaming":
      return validate({ ...config, streaming: parseBoolean(raw) });
    default:
      throw new ZgError(`unknown or read-only config key "${key}"`, {
        hint: `valid keys: ${SETTABLE_KEYS.join(", ")}`,
      });
  }
}

function setCustomEndpointField(config: Config, field: string, raw: string): Config {
  const current = config.customEndpoint ?? { url: "", envVar: null, displayName: null, requiresKey: true };
  const nullish = NULLISH.has(raw.toLowerCase());
  switch (field) {
    case "url": {
      const v = validateEndpoint(raw);
      if (!v.ok) throw new ZgError(`invalid endpoint: ${v.reason}`);
      return validate({ ...config, customEndpoint: { ...current, url: v.value } });
    }
    case "envVar": {
      if (nullish) return validate({ ...config, customEndpoint: { ...current, envVar: null } });
      const v = validateEnvVarName(raw);
      if (!v.ok) throw new ZgError(`invalid environment variable name: ${v.reason}`);
      return validate({ ...config, customEndpoint: { ...current, envVar: v.value } });
    }
    case "displayName": {
      if (nullish) return validate({ ...config, customEndpoint: { ...current, displayName: null } });
      const v = validateDisplayName(raw);
      if (!v.ok) throw new ZgError(v.reason);
      return validate({ ...config, customEndpoint: { ...current, displayName: v.value } });
    }
    case "requiresKey":
      return validate({ ...config, customEndpoint: { ...current, requiresKey: parseBoolean(raw) } });
    default:
      throw new ZgError(`unknown config key "customEndpoint.${field}"`, { hint: `valid keys: ${SETTABLE_KEYS.join(", ")}` });
  }
}
