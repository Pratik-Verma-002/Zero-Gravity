import { ZgError } from "../utils/errors";
import { looksLikeSecretKey, looksLikeSecretValue } from "../utils/redact";
import { ConfigSchema, type Config } from "./schema";

export const SETTABLE_KEYS = [
  "defaultProvider",
  "defaultModel",
  "theme",
  "streaming",
  "approvalMode",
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

  switch (key) {
    case "defaultProvider":
    case "defaultModel":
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
