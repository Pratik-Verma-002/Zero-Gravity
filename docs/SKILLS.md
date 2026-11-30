# Skills

A **skill** is a folder of guidance for the AI (a manifest plus a Markdown file). It is text, never code. Skills are **untrusted guidance**: they can shape how the AI works, but they cannot grant permissions, skip approvals, or widen file, command, Git or MCP access. Those rules are enforced in zg's code, not by the AI reading a skill.

## Where skills come from (highest precedence first)

| Scope | Location | Notes |
|---|---|---|
| `workspace` | `<project>/.zg/skills/<id>/` | Lives in a repository, so it is **disabled until you enable it** (`zg skills enable <id>`). Per project. |
| `project` | `<data>/skills/projects/<project-id>/` | Installed with `--project`. Only visible in that project. |
| `user` | `<data>/skills/user/` | Your own and installed skills. |
| `plugin` | shipped by an enabled plugin | Validated like any other skill. |
| `builtin` | inside zg | 14 skills (below). |

A skill with the same id in a higher scope replaces a lower one and the list says so (`shadows`). Two skills with the same id in the *same* scope are both refused.

Built-in skills: General Coding, TypeScript, JavaScript, Python, Node.js, React, Next.js, Android, Kotlin, Git Workflow, Code Review, Debugging, Testing, Documentation. They are written to be accurate and modest: for example the Git skill only describes zg's own approved Git tools, and no skill claims a tool, SDK or runtime exists.

## Manifest (`skill.yaml`, `skill.yml` or `skill.json`)

```yaml
schema: 1
name: house-style            # id: lowercase letters, digits, single dashes
title: House style           # optional
description: How we write code here
version: 1.0.0               # semantic version
author: Your Name
license: MIT                 # optional
instructions: SKILL.md       # default
platforms: [any]             # any, linux, macos, windows, android, termux
capabilities: []             # agent capabilities it is only useful with (checked, never granted)
tools: []                    # tools it would like (recommendation only)
dependencies: []             # other skills: "id" or "id@>=1.0.0"
config:                      # optional settings the user can pass at activation
  tabs: { description: Use tabs, type: boolean, default: false }
examples: []
triggers: { files: [tsconfig.json], keywords: [typescript] }   # recommendations only
```

Unknown keys are rejected so typos are caught. The YAML reader is a small, safe subset (no anchors, tags, duplicate keys, tabs, flow maps or multiple documents). JSON works too.

Limits: instructions up to 32 KB; credential-looking text is flagged and never echoed.

## Using skills

```
zg skills list | search <words> | show <id>
zg skills install <folder-or-archive> [--project] [--update] [--yes]
zg skills update <id>        # re-install from the recorded local source
zg skills remove <id>
zg skills enable <id> | disable <id>
zg skills validate <path>
zg skills customize <id>     # copy a built-in so you can edit it
```

In the chat: `/skills`, `/skills activate <id> [key=value]`, `/skills deactivate <id>`, `/skills recommend [words]`, `/skills show <id>`.

**Activation is explicit.** Nothing is ever activated for you; `recommend` only suggests (and says why). Activating a skill also activates its dependencies and shows which were pulled in and why. The active skills are added to the AI's system instructions on every provider call, fenced as untrusted text. Limits: `extensions.skills.maxActive` (default 5) and `extensions.skills.maxContextChars` (24000).

## Installing

Only **local folders and archives** (`.zip`, `.tar`, `.tar.gz`/`.tgz`) can be installed. zg shows what is inside (files, size, needs, dependencies, what it replaces) and asks first. Nothing in it is run (an `install.sh` in a skill is just a file). Archives are checked for path traversal, links, absolute paths, too many or too large entries. Writes are atomic and an earlier version is backed up in `extension-state/backups`. `https://`, `github:`, `npm:` and similar sources are refused: there is no marketplace and no remote install in this version.

## Compatibility

A skill is "blocked" (with the reason shown) when its platform does not match, a dependency is missing, out of range or circular, or it is disabled. A skill that needs a capability that is not available right now gets a warning, not a silent activation.
