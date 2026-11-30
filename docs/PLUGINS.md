# Plugins (developer guide and API)

A **plugin** is third-party JavaScript that adds **commands** and **tools** to zg, and can ship skills and agents. Plugins are code, so read [PLUGIN-SECURITY.md](PLUGIN-SECURITY.md) before enabling any. **Plugins are OFF until you run `zg config set extensions.plugins.enabled true`**, and every plugin is installed **disabled**.

## Layout

```
my-plugin/
  plugin.json        manifest
  index.mjs          main (ES module or CommonJS) exporting activate(api)
  skills/            optional, folder of skills
  agents/            optional, folder of agent files
```

## Manifest (`plugin.json`)

```json
{
  "id": "my-plugin", "name": "My Plugin", "version": "1.0.0",
  "description": "What it does", "author": "You", "publisher": "optional",
  "main": "index.mjs", "apiVersion": "1",
  "permissions": ["network", "project-read"],
  "dependencies": [],
  "commands": [{ "name": "greet", "description": "Say hello", "usage": "greet <name>" }],
  "tools": [{ "name": "echo", "description": "Echo text", "kind": "read",
             "inputSchema": { "type": "object", "properties": { "t": { "type": "string" } } } }],
  "config": { "greeting": { "description": "Greeting", "type": "string", "default": "hello" } },
  "skills": "skills", "agents": "agents"
}
```

Unknown keys, unknown permissions, an unsupported `apiVersion`, a `main` outside the folder or a missing file are all rejected by `zg plugins validate`.

## API (version 1)

```js
export function activate(api) {
  api.registerCommand("greet", (args) => `hello ${args.join(" ")}`);
  api.registerTool("echo", async (args) => `echo:${args.t}`);
}
export function deactivate() {}
```

`api` has `apiVersion`, `pluginId`, `permissions`, `config`, `log(level, message)`, `registerTool`, `registerCommand` and `readProjectFile(relativePath)` (needs `project-read`). A plugin can only register the commands and tools its manifest **declares**. Typed definitions: `cli/src/extensions/plugins/plugin-api.ts`.

**Stability:** within API version `"1"` fields are only added, never changed or removed. A breaking change needs `apiVersion: "2"`; zg refuses a plugin whose version it does not support. Plugin ids, manifest keys and the host protocol are internal to the version.

## Lifecycle

discover → validate → install (disabled) → enable (trust statement + approval) → load (process starts on first use) → initialise (`activate`) → active → deactivate / disable → update (stays disabled) → remove. A crash, timeout or protocol error marks the plugin `failed`; zg does **not** restart it by itself (`zg plugins restart <id>`). Files are fingerprinted at install; if they change afterwards the plugin refuses to run until reinstalled.

## Using plugins

```
zg plugins list | inspect <id> | validate <path> | doctor
zg plugins install <folder-or-archive> [--update] [--yes]
zg plugins enable <id> [--yes] | disable <id> | remove <id> [--yes]
zg plugins run <id> <command> [args...]
zg plugins restart <id> | config <id> <key> <value> | update <id>
```
Chat: `/plugins`, `/plugins inspect|enable|disable|commands`, `/plugin <id> <command> [args]`.

## Plugin tools in the agent

Tools appear to the agent as `plugin-<id>.<tool>` and go through the **same pipeline as MCP tools**: arguments are checked against the declared schema, risk comes from the tool *name* (a plugin's `kind` can only raise it), read-only mode blocks anything non-read, an exact preview is shown, and **every call needs your approval** (`/task approve-step`).
