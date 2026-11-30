# Plugin security

Plugins are **untrusted third-party code**. zg's job is to make that trust explicit and to limit the damage, not to promise a perfect sandbox.

## What zg does

- Installs **disabled**. Install copies files only; no install script is ever run, no code from the plugin runs until you enable it and something uses it.
- Shows a **trust statement** before enabling: publisher, source, each permission with how it is (or is not) enforced, the current isolation level and its limits. You must accept it. New permissions in an update need accepting again.
- Runs every plugin in a **separate process** (never inside zg), started directly with an argument list (no shell), with a **minimal environment**: none of your API keys or tokens are passed.
- When this Node.js has the **permission model** (`--permission`, Node 22 here), the process cannot read outside its own folder, write files, start programs, load native add-ons or spawn workers. This was verified by tests (a plugin reading a file outside its folder gets `ERR_ACCESS_DENIED`).
- Keeps a small request/response channel with size limits and timeouts; a hung call is cancelled and the process stopped.
- Project files are only readable through `readProjectFile`, with `project-read` granted, and zg refuses protected files (`.env`, keys), large files and paths outside the project.
- Plugin tools need your approval per call, like MCP tools.
- Records installs, enables, disables, runs, failures and removals in `extension-state/audit.log` (secrets redacted, rotated).
- Detects changed files (fingerprint) and refuses to run them.

## What zg cannot do (read this)

- **Network is not restricted.** Node.js 22's permission model does not control the network. The `network` permission is a declaration plus a best-effort guard in the plugin process; a determined plugin can bypass it. Assume an enabled plugin can send anything it can read to the internet.
- On a Node.js **without** the permission model, zg reports `process-only` isolation and **cannot** stop the plugin from touching your files or starting programs. `zg plugins doctor` fails in that case. Only enable plugins you fully trust there.
- The permission model is a safety net, not a boundary against a determined attacker, and is experimental in some versions.
- A plugin that is trusted can still lie in its tool results; results are untrusted data to the AI.
- No signing, no marketplace, no remote install. Verifying a plugin's author is up to you: read the code first.

## Least privilege checklist

Prefer plugins that ask for no permissions; check `zg plugins inspect <id>`; disable (`zg plugins disable`) or remove plugins you do not use; keep `extensions.plugins.enabled` off when you do not need plugins.
