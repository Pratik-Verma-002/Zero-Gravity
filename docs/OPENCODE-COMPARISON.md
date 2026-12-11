# Comparison with OpenCode (study notes)

OpenCode (github.com/anomalyco/opencode) is an MIT-licensed open-source coding agent. ZERO GRAVITY is an independent project: only OpenCode's public documentation was read to see which user-facing ideas exist; **no OpenCode code, text, names, layouts or assets were copied**. The implementations here are original and follow ZG's own architecture and safety rules.

| Idea (from OpenCode's docs) | ZG status |
| --- | --- |
| Slash-command picker with filtering | Present (Stage 2 composer) |
| Multi-line input (Alt+Enter, Ctrl+J) | Present |
| Provider/model switching in chat | Present (`/provider`, `/model`) |
| Custom Markdown commands with `$ARGUMENTS`/`$1` | **Added** (see CUSTOM-COMMANDS.md); shell-output injection deliberately not supported |
| Non-interactive one-shot run | **Added** (`zg run`), text only |
| MCP, LSP, skills, agents, plugins, sessions, git | Already present since earlier phases |
| `@file` mentions in the prompt | **Added** (no `@` autocomplete yet) |
| `!shell` mode | Not yet |
| `/editor` (compose in $EDITOR) | Not yet |
| `/undo` and `/redo` of a turn's file changes | Not yet (ZG has file backups: `/backups`) |
| Tabs, worktrees, shared server | Not planned |

Page-by-page coverage was limited to the TUI, commands and CLI docs pages; other pages (themes, share, config) were not reviewed.
