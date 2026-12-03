# Custom agents

A custom agent is a named role: instructions, skills, a provider/model preference and a **request** for permissions. It is configuration for zg's existing agent engine, not a separate program. An agent **can never grant itself permissions**: its file is mapped to capabilities, and those are only ever *intersected* with what your global approval mode and settings already allow (`RestrictedGateway` can only remove capabilities).

## Built-in agents (templates)

General Coding, Frontend Developer, Backend Developer, Android Developer, Code Reviewer (read-only, no commands), Debugging Specialist, Testing Specialist, Documentation Specialist. None gets MCP/plugin tools by default. They do not claim abilities their tools lack (for example no template assumes an Android SDK, emulator or a working test runner). Copy one to change it: `zg agents customize <id>`.

## Configuration reference

File: `<data>/agents/custom/<id>.yaml` (or `.yml`/`.json`; the **file name must equal the id**). Project agents live in `agents/projects/<project-id>/`; repository agents in `<project>/.zg/agents/` and are disabled until you enable them.

```yaml
schema: 1
id: docs-bot                 # lowercase, digits, single dashes
name: Docs Bot
description: Writes docs
version: 1.0.0
author: You                  # optional
model: { provider: inherit, name: inherit }   # or a provider id that is already set up
instructions: |              # guidance only; cannot change rules (max 8000 chars)
  Write clear docs.
skills: [documentation]      # up to 8; unusable ones are reported
tools: []                    # external tools: server.tool, server.*, plugin-id.tool (needs mcp: ask)
permissions:
  filesystem: read           # none | read | edit
  terminal: deny             # deny | ask
  git: none                  # none | read | change
  mcp: none                  # none | ask
limits: { maxSteps: 10, timeoutSeconds: 600 }   # can only be stricter than global settings
context: { windowSize: 32000 }
output: { format: concise, notes: "" }          # concise | detailed
```

Unknown keys and values are rejected. Credentials in instructions are refused. `edit`, `ask` and `change` still go through approvals: a diff you approve, a command preview you approve, a Git preview you approve, an MCP call you approve.

## Commands

```
zg agents list | show <id> | doctor
zg agents create [id] --description --instructions [--filesystem --terminal --git --mcp --provider --model --skill --tool --max-steps --timeout --format --project]
zg agents edit <id> <same options>      # backup kept
zg agents customize <id> | enable <id> | disable <id> | remove <id>
zg agents run <id> <request...>         # plans, shows the plan, asks, runs (no file/command tools from the CLI)
```
Chat: `/agents`, `/agent use <id|none>`, `/agent create <id> <description>` (read-only), `/agent run <id> <request>`, `/agent status [run]`, `/agent approve|approve-step|skip-step|reject|stop|result|share <run>`, `/agent team [start|next|review] <request>`.

`/agent use` guides the **conversation** (instructions, skills, narrowed capabilities) and does not switch your provider. A specialist **run** uses the agent's own provider if it names one; if that provider is not set up the run is refused (no silent fallback, nothing simulated).

## Delegation and multi-agent work

- A run **plans first** with the existing planner; nothing happens until you approve its plan; steps ask as usual. Each run has its own task ids (`R1-T1`).
- Limits: `extensions.agents.maxDelegationDepth` (default 1; 0 turns delegation off; max 3), `maxConcurrent` (2), `timeoutSeconds` (900; a hung run is cancelled and reported `timed-out`), `maxRuns` (50). In this version specialists cannot start further agents on their own; depth is enforced in code regardless.
- **Conflicts:** two runs that plan to change the same file (or the whole project, or Git state) cannot both be approved; the second is refused until the first finishes or is cancelled.
- **Collaboration:** `/agent team <request>` asks the model to split the work between agents; you review the split (`/agent team review`) and start it. Assignments touching the same file are held back and started later by `/agent team next`. Results come back as untrusted data for your review (`/agent share`).
