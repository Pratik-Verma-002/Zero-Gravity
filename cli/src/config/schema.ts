import { z } from "zod";

export const THEMES = ["default", "mono"] as const;
/**
 * Approval modes are stored now so the setting exists from day one.
 * They have no effect until a later phase adds tool execution.
 */
export const APPROVAL_MODES = ["ask", "auto-edit", "read-only"] as const;

const preferenceKey = z.string().regex(/^[a-zA-Z][\w-]{0,39}$/, "invalid preference name");
const preferenceValue = z.union([z.string().max(200), z.number().finite(), z.boolean()]);

export const ConfigSchema = z
  .object({
    version: z.literal(1).default(1),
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

export function defaultConfig(): Config {
  return ConfigSchema.parse({});
}
