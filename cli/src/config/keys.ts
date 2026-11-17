import { ZgError } from "../utils/errors";
import { looksLikeSecretKey, looksLikeSecretValue } from "../utils/redact";
import { validateDisplayName, validateEndpoint, validateEnvVarName, validateModelId } from "../providers/endpoint";
import { ConfigSchema, type Config } from "./schema";

export const SETTABLE_KEYS = [
  "defaultProvider",
  "defaultModel",
  "theme",
  "streaming",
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

/** Read a single key from a config. Throws ZgError for unknown keys. */
export function getConfigValue(config: Config, key: string): unknown {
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

  if (key.startsWith("preferences.")) {
    const name = key.slice("preferences.".length);
    return validate({ ...config, preferences: { ...config.preferences, [name]: parsePreference(raw) } });
  }

  if (key.startsWith("customEndpoint.")) return setCustomEndpointField(config, key.slice("customEndpoint.".length), raw);

  switch (key) {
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
