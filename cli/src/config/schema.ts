import { z } from "zod";

export const THEMES = ["default", "mono"] as const;
/**
 * Approval modes are stored now so the setting exists from day one.
 * They have no effect until a later phase adds tool execution.
 */
export const APPROVAL_MODES = ["ask", "auto-edit", "read-only"] as const;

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
