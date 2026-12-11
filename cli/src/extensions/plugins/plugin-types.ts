import { z } from "zod";
import { ID_PATTERN, SEMVER } from "../types";

/** Plugin API version this zg implements. A plugin states the version it was written for. */
export const PLUGIN_API_VERSION = "1";

/**
 * What a plugin may ask for. Each entry says honestly how strongly zg can enforce it.
 * There is deliberately NO permission to run commands, write files or read the environment in API version 1.
 */
export const PLUGIN_PERMISSIONS = ["network", "project-read"] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

const Text = (max: number) => z.string().trim().min(1).max(max);
const Name = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/, "use lowercase letters, digits, '_' or '-' (max 32)");

export const PluginToolSchema = z
  .object({
    name: Name,
    description: Text(300),
    /** JSON Schema (type: object) for the arguments. Checked by zg before every call. */
    inputSchema: z.record(z.string(), z.unknown()).default({ type: "object", properties: {} }),
    /** The author's own claim. zg may treat the tool as riskier than this (never as safer than its name suggests). */
    kind: z.enum(["read", "write", "destructive"]).optional(),
  })
  .strict();

export const PluginCommandSchema = z.object({ name: Name, description: Text(200), usage: Text(120).optional() }).strict();

const ConfigOption = z
  .object({ description: Text(200), type: z.enum(["string", "number", "boolean"]).default("string"), default: z.union([z.string().max(200), z.number(), z.boolean()]).optional() })
  .strict();

export const PluginManifestSchema = z
  .object({
    id: z.string().regex(ID_PATTERN, "use lowercase letters, digits and single dashes, starting with a letter").max(48),
    name: Text(80),
    version: z.string().regex(SEMVER, "use a version like 1.0.0"),
    description: Text(300),
    author: Text(100),
    /** Who publishes it, as claimed by the manifest. zg cannot verify this. */
    publisher: Text(100).optional(),
    homepage: z.string().url().max(200).optional(),
    license: Text(40).optional(),
    /** Entry file (JavaScript), relative to the plugin folder. */
    main: Text(120),
    apiVersion: z.literal(PLUGIN_API_VERSION),
    engines: z.object({ node: Text(30).optional() }).strict().prefault({}),
    permissions: z.array(z.enum(PLUGIN_PERMISSIONS)).max(PLUGIN_PERMISSIONS.length).default([]),
    /** Other plugins this one needs: `id` or `id@>=1.0.0`. Nothing is downloaded or installed for it. */
    dependencies: z.array(z.string().regex(/^[a-z][a-z0-9-]*(@[\^>=0-9.x*-]+)?$/)).max(10).default([]),
    commands: z.array(PluginCommandSchema).max(20).default([]),
    tools: z.array(PluginToolSchema).max(20).default([]),
    config: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/), ConfigOption).prefault({}),
    /** Folders inside the plugin that hold skills and custom agents it ships (loaded only while it is enabled). */
    skills: Text(60).optional(),
    agents: Text(60).optional(),
  })
  .strict();
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const PluginRecordSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(ID_PATTERN),
  pluginVersion: z.string(),
  enabled: z.boolean(),
  /** The user explicitly accepted the isolation statement when enabling. */
  trusted: z.boolean(),
  granted: z.array(z.enum(PLUGIN_PERMISSIONS)),
  config: z.record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()])).prefault({}),
  source: z.object({ kind: z.enum(["directory", "archive"]), path: z.string().max(1000) }),
  installedAt: z.string(),
  /** Fingerprint of the installed files. A mismatch at load time means something changed them. */
  hash: z.string().length(64),
  publisher: z.string().max(100).nullable(),
});
export type PluginRecord = z.infer<typeof PluginRecordSchema>;

export type PluginState = "installed" | "disabled" | "enabled" | "starting" | "active" | "failed" | "stopped" | "broken";

export interface PluginView {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  publisher: string | null;
  state: PluginState;
  enabled: boolean;
  trusted: boolean;
  requested: PluginPermission[];
  granted: PluginPermission[];
  commands: string[];
  tools: string[];
  lastError: string | null;
  problems: string[];
}

export interface IsolationReport {
  level: "process-and-permission-model" | "process-only";
  /** Plain statements, shown to the user before they trust a plugin. */
  guarantees: string[];
  limits: string[];
}
