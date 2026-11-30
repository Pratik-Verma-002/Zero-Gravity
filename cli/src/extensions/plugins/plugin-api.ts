/**
 * The plugin development API, version "1". This is the ONLY surface a plugin sees. It is stable within API version 1:
 * fields are only added, never changed or removed. Plugins are plain JavaScript ES modules (or CommonJS) that export
 * `activate(api)`; these types are for authors who write TypeScript.
 */
export interface PluginToolResult {
  text: string;
}

export interface PluginApi {
  readonly apiVersion: "1";
  readonly pluginId: string;
  /** The permissions the user granted. */
  readonly permissions: readonly ("network" | "project-read")[];
  /** Values the user set for the options declared in `config` (defaults applied by zg). */
  readonly config: Readonly<Record<string, string | number | boolean>>;
  /** Write a line to zg's plugin log (kept short and scrubbed of secrets). */
  log(level: "info" | "warn" | "error", message: string): void;
  /** Provide a tool declared in the manifest. The agent can only call it after the user approves the call. */
  registerTool(name: string, handler: (args: Record<string, unknown>) => Promise<string | PluginToolResult> | string | PluginToolResult): void;
  /** Provide a command declared in the manifest (`zg plugins run <id> <name>` and `/plugin <id> <name>`). */
  registerCommand(name: string, handler: (args: string[]) => Promise<string | PluginToolResult> | string | PluginToolResult): void;
  /** Read a project file through zg (needs the project-read permission; protected, large or outside files are refused). */
  readProjectFile(relativePath: string): Promise<string>;
}

export interface PluginModule {
  activate(api: PluginApi): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
