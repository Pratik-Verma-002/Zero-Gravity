# Terminal command execution (Phase 7)

zg can run a terminal command for you, but only after you have seen exactly what it is and approved it. This page describes what is implemented, how approval and risk classification work, and, importantly, what it does **not** protect you from.

## Implemented vs planned

| Implemented (Phase 7) | Planned (later phases) |
| --- | --- |
| Command preview, risk classification, approval, direct execution, streaming output, timeouts, cancellation, history | Git integration and diff preview (Phase 8) |
| `/exec` commands and agent `run-command` steps | Real sandboxing (containers, OS-level confinement) |
| Opt-in shell mode with stronger confirmation | Inspecting scripts and `package.json` scripts before running them |

## How it works

1. A command comes from `/exec cmd <program args>` (you typed it), `/exec run <request>` (the AI proposes it) or an agent step.
2. zg **parses and assesses it as a whole**, resolves the program, and checks the working folder is inside the project.
3. You see a **COMMAND PREVIEW**: exact command, folder, purpose and expected effect (marked as *stated by the AI, not verified*), mode, risk and the reasons for it. Nothing has run yet.
4. You approve (`/exec approve`, or `/task approve-step` for agent steps; add `confirm` for high risk or shell) or reject.
5. Immediately before starting, zg re-checks everything. If anything changed since the preview, it refuses.
6. The process runs with a minimal environment; stdout and stderr stream live (distinguishable), then the exit code and status are shown.

An approval covers one command, once. The AI's own wording can never approve, downgrade the risk or raise limits.

## Commands

| Command | Does |
| --- | --- |
| `/exec run <request>` | Ask the AI to propose one command, then preview it |
| `/exec cmd <program args>` | Preview a command you typed |
| `/exec approve [confirm]` | Run the previewed command |
| `/exec reject` | Dismiss it |
| `/exec status` | Show the waiting command and limits |
| `/exec cancel` | Dismiss a waiting command (Ctrl+C stops a running one) |
| `/exec history [n]` | List commands, or show the end of one's output |
| `/exec clear` | Clear stored output (the record is kept) |
| `/exec help` | Help |

## Risk classification

| Risk | Examples | Approval |
| --- | --- | --- |
| Low | `ls`, `cat`/`head` of normal files, `git status`, `git diff` | Approve |
| Medium | `node script.js`, `npm test`, `npm run build`, `git add/commit`, writing tools | Approve (`confirm` if `execution.confirmMedium`) |
| High | `node -e`, unknown programs, workspace scripts (`./tool.sh`), `git push`, `npx`, network tools, deleting, anything in shell mode, redirects that write | Approve with `confirm` |
| Blocked | `sudo`, `su`, shells, `ssh`, `docker`, `env`/`printenv`, `xargs`, `dd`, `rm -rf`, command substitution, background `&`, here-docs, paths outside the project or to secrets (`.env`, keys), symlink escapes | Cannot be approved |

The assessment is layered (parse results, program tables, subcommands and flags, path arguments, redirects, pipelines) and conservative; unknown things are high risk. Configuration can only add blocked programs.

## Shell mode

Off by default. With `execution.shell = ask`, pipes, `&&`/`;` chains and redirects are allowed, assessed as a whole, shown as SHELL MODE and always need `confirm`. Command substitution, backticks, background jobs, here-docs and subshells stay blocked. There is no `eval`.

## Process cancellation and limits

Ctrl+C cancels the running command: a polite stop for the whole process group first (Windows: `taskkill /t`), then a forced kill after `execution.killGraceSeconds`. Timeouts use the same path. zg only signals processes it started, and tells you whether it stopped cleanly, was forced, or could not be stopped. Output is bounded (`execution.maxOutputBytes`), concurrency is limited, duplicates are refused. Programs get no stdin.

## Environment and secrets

The child gets a small allowlist (PATH, HOME, LANG, TERM, temp dirs, platform basics, plus `execution.envAllowlist`). Provider keys, `ZG_*` and credential-looking names are never passed. Output is cleaned of terminal escape sequences and redacted for known key shapes, `KEY=value` pairs and private-key blocks before display or storage. Redaction is pattern-based and can miss secrets.

## Security limitations (read this)

- **This is not a sandbox.** The folder check covers the working directory and path-like arguments. An approved program (including `node`, `npm` or a script) can do anything your user account can, including reading or writing outside the project.
- Scripts and `package.json` scripts are **not inspected**. `npm test` runs whatever the project defines.
- A short window exists between the check and starting the process.
- Output redaction is best-effort.
- A command blocks the chat while running; Ctrl+C is the way to stop it (`/exec cancel` only dismisses a waiting command).
- Windows, macOS and Termux paths are tested only with simulated platforms.

## Termux

Install tools with `pkg`. zg resolves programs from `PATH` (outside the project), never installs anything and detects Termux separately from Linux. Not run on a real device yet.

## Troubleshooting

- **"was not found on PATH"**: the program is not installed. zg does not install it.
- **"shell mode is off"**: you used `|`, `&&` or `>`. Run a single program, or `zg config set execution.shell ask`.
- **"needs the stronger confirmation"**: the command is high risk or uses a shell; check the preview and use `confirm`.
- **Blocked**: it cannot be approved; read the reasons in the preview.
- **"read-only" / "turned off"**: `approvalMode` is `read-only` or `execution.permission` is `deny`.
- **Output cut short**: raise `execution.maxOutputBytes`.
- **Timed out**: raise `execution.timeoutSeconds` (maximum 3600).

## Design notes

Outside-the-workspace paths are **blocked**, not just warned about, and shell mode defaults to off: both are stricter than the minimum in the brief. `child_process` is used in only two files (`process-manager.ts`, `cancellation.ts`), enforced by a test.
