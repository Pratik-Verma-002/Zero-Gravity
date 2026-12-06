# Extensions guide: install, storage, examples

Skills, plugins and custom agents are the three extension types. See [SKILLS.md](SKILLS.md), [PLUGINS.md](PLUGINS.md), [PLUGIN-SECURITY.md](PLUGIN-SECURITY.md), [CUSTOM-AGENTS.md](CUSTOM-AGENTS.md).

## Install guide

1. Get the extension as a local folder or archive (zg does not download anything for you).
2. `zg skills validate <path>` or `zg plugins validate <path>`.
3. `zg skills install <path>` / `zg plugins install <path>`: read the plan, answer `y`. There is no silent install or update and nothing is executed.
4. Skills: activate in a chat (`/skills activate <id>`). Plugins: `zg plugins inspect <id>`, then `zg plugins enable <id>` and accept the trust statement.
5. Remove with `zg skills remove` / `zg plugins remove`; `disable` keeps files.

## Storage layout (`<data>` = zg config folder; Termux uses its own `$HOME`-based folder)

```
<data>/skills/user/<id>/           skills/projects/<project-id>/<id>/
<data>/plugins/installed/<id>/     plugins/metadata/<id>.json   (install record, fingerprint, grants)
<data>/agents/custom/<id>.yaml     agents/projects/<project-id>/
<data>/extension-state/state.json  (disabled lists, per-project enablement; damaged files are set aside and defaults used)
<data>/extension-state/backups/    audit.log   plugin-host/
<project>/.zg/skills|agents/       repository extensions (disabled until you enable them)
```
Built-in skills and agents live inside zg. Everything is written atomically (temp file then rename); manifests never contain credentials and credential-looking values are refused. Project extensions are isolated by a project id derived from the project path.

## Settings

`extensions.skills.{enabled,maxActive,maxContextChars}`, `extensions.plugins.{enabled,startTimeoutSeconds,callTimeoutSeconds,maxResultBytes}`, `extensions.agents.{enabled,maxDelegationDepth,maxConcurrent,timeoutSeconds,maxRuns}` (`zg config set <key> <value>`).

## Ten walkthroughs

**1. Create a skill.** `mkdir house-style`, add `skill.yaml` (`schema: 1`, `name: house-style`, `description`, `version: 1.0.0`, `author`) and `SKILL.md` with your rules. `zg skills validate ./house-style`.

**2. Install a local skill.** `zg skills install ./house-style`, then in chat `/skills activate house-style`.

**3. Create a plugin.** `plugin.json` as in PLUGINS.md and `index.mjs` exporting `activate(api)`. `zg plugins validate ./my-plugin`.

**4. Register a plugin command.** Declare `"commands":[{"name":"greet","description":"Say hello"}]` and call `api.registerCommand("greet", a => "hello "+a.join(" "))`. Run: `zg plugins run my-plugin greet world` or `/plugin my-plugin greet world`.

**5. Register a plugin tool.** Declare it under `tools` with an `inputSchema`, call `api.registerTool("echo", async args => ...)`. The agent sees `plugin-my-plugin.echo`; each call needs `/task approve-step`.

**6. Create an agent.** `zg agents create docs-bot --description "Docs" --instructions "Write clear docs." --skill documentation --filesystem edit`.

**7. Select an agent.** In chat: `/agent use docs-bot` (back: `/agent use none`).

**8. Delegate a task.** `/agent run code-reviewer review my staged changes`, check `/agent status R1`, then `/agent approve R1`.

**9. Set permissions.** `zg agents edit docs-bot --terminal ask --git read`. Anything `ask` still asks per action; `--mcp ask --tool github.*` lets it request those external tools.

**10. Disable or uninstall.** `zg skills disable <id>`, `zg plugins disable <id>`, `zg agents disable <id>`; `remove` deletes (a backup of skills and agents is kept).

## Command reference

`zg skills|plugins|agents` (above); chat `/skills`, `/plugins`, `/plugin`, `/agents`, `/agent`; `zg doctor` has Skills, Plugins and Agents lines.

## Termux

Same commands and layout under Termux's `$HOME`. Termux is detected separately from Android. Plugin isolation depends on the Node.js you installed there: run `zg plugins doctor`; without the permission model it reports process-only isolation. Not run on a real Termux device in this phase (layout is unit-tested with simulated paths).

## Troubleshooting

- *"Plugins are turned off"*: `zg config set extensions.plugins.enabled true`.
- *Plugin refuses to run, "files changed"*: reinstall with `zg plugins install <path> --update`.
- *Skill "blocked"*: `zg skills show <id>` lists why (platform, dependency, disabled).
- *Agent run refused, provider not ready*: `zg provider`, `zg auth status`, or set the agent's `model` to `inherit`.
- *"two agents edit the same thing"*: finish or `/agent stop` the other run.
- *Broken extension files*: `zg skills list` / `zg agents list` show them with the reason; `zg doctor` counts them.
