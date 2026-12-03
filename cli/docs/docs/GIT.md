# Git integration and diff review (Phase 8)

ZERO GRAVITY uses your real `git`. It does not reimplement Git. Looking at a repository never changes it; every change (staging, committing, creating or switching a branch) is shown first and runs only after you approve.

## Implemented vs planned

| Implemented (Phase 8) | Planned / not provided |
| --- | --- |
| Repository detection (nested project folders, worktrees, detached HEAD, unborn branch, bare repos, missing Git) | Push, pull, fetch (deliberately never automatic; no remote operations exist) |
| `/git status`, `/git diff` (working, staged, per file, commit, `a..b` / `a...b`), `/git log`, `/git show`, `/git branches`, `/git remotes` | Hunk-level staging |
| Change review that separates your edits from zg's | Stash, rebase, merge, cherry-pick, amend |
| Staging and unstaging of named files with preview and approval | Deleting branches, force operations, history rewriting (never planned for automatic use) |
| Commit preview, validated messages, AI-suggested messages | Applying `git restore` / discard (only a preview exists) |
| Create and switch branches after approval, refused on a dirty tree | Automatic conflict resolution (never automatic) |
| Conflict detection and inspection, AI explanation, resolution proposed as a Phase 6 diff | Persistent storage of reviews (Phase 9) |
| Agent capabilities `git-read` and `git-change` | |

## Commands

| Command | What it does |
| --- | --- |
| `/git status` | Branch, modified, staged and untracked files, ahead/behind when an upstream is configured |
| `/git diff [file...]` | Working-tree changes not yet staged |
| `/git diff staged [file...]` | What would go into the next commit |
| `/git diff <a>..<b>` / `<a>...<b>` | Compare branches or commits |
| `/git diff commit <rev>` | The changes of one commit |
| `/git log [n \| file]`, `/git show <rev>` | History with hash, author, date, message and file summary |
| `/git branches`, `/git remotes` | Branches; remotes with credentials removed from URLs |
| `/git conflicts [show \| explain \| resolve <file>]` | Inspect conflict markers; ask the AI to explain; propose a resolution as a reviewed task |
| `/git review` | Who changed what, flagged files (secrets, binary, lock files, large changes) |
| `/git restore <file...>` | **Preview only**: what discarding would lose. Nothing is discarded |
| `/git stage <file...>`, `/git unstage <file...>` | Prepare a staging change |
| `/git commit [message]` | Prepare a commit (the AI suggests a message when you give none) |
| `/git branch <name>`, `/git switch <name>` | Prepare a branch change |
| `/git approve`, `/git reject`, `/git cancel` | Run or drop the one change that is waiting |

## Status

```
ZERO GRAVITY — GIT STATUS
Branch: main
Modified: ...   Untracked: ...   Staged: ...   Summary: ...
```
All values come from `git status --porcelain=v2`. Nothing is guessed. Untracked files are listed individually.

## Diff review

Diffs never modify files, run no external diff or textconv programs, are cut at `git.diffMaxLines`, `git.diffMaxFiles` and `git.diffMaxBytes` with a visible notice, and show binary files as such. Secret files (`.env`, keys, credentials) are never shown; secret-looking values inside text are redacted. Renames are detected.

`/git review` (and the agent's review step) uses the Phase 6 change record to label each changed file: made by zg, made by zg on top of your edits, or yours. Files zg did not expect to touch are flagged. Your existing changes are never discarded or reverted. The record is in memory and advisory: after a restart every change is treated as yours.

## Staging

Only files you name, one by one. `git add -A`, `git add .`, wildcards, folders, `--force` and secret files are refused. The preview lists exactly which files will be staged and states that nothing is committed. Renames and deletions are handled. If the repository changed between the preview and your approval, the change is refused as stale.

## Commits

The **COMMIT PREVIEW** shows the message (validated: not empty, bounded length, no control characters), the exact command, the staged files and totals, and what is **not** included (unstaged and untracked files). `[Approve Commit] /git approve` creates it. Nothing unstaged is added automatically. There is no amend. Repository hooks are switched off for zg's own Git processes, so they cannot run code. If `user.name` / `user.email` is not configured, zg reports it and does not invent one. AI-suggested messages send the staged diff to your provider (disable with `git.suggestCommitMessage false`).

## Branches

Listing is free. Creating or switching a branch is previewed and approved; switching is refused when you have uncommitted changes, and nothing is forced. Branches are never deleted.

## Conflicts

zg detects conflicted files and shows the conflict regions (bounded by `git.conflictMaxRegions` and `git.conflictPreviewLines`). The AI can explain them, treating the file text as untrusted data. A proposed resolution is an ordinary Phase 6 file change: diff, approval, backup and revalidation. zg never merges, never marks files resolved for you and never runs `git merge`.

## Remote security

`/git remotes` lists names and sanitized URLs (user, password and tokens removed). zg has no push, pull or fetch command, cannot change remotes and cannot configure credentials. `GIT_TERMINAL_PROMPT=0` is always set so Git never waits for a password.

## Restore and discard protection

`reset --hard`, `clean`, `checkout -- .`, `restore`, `push --force`, `rebase`, `stash drop`, amend and branch deletion are not in the allowed command shapes of the Git layer, so `/git` and agent Git steps cannot run them (they are rejected before anything starts). If you type one yourself through `/exec`, the Phase 7 engine classifies it as high risk and requires your explicit confirmation, as before; zg never prepares such a command for you. `/git restore` only previews.

## How it is built (security model)

* Reads use a narrow engine path: program `git`, fixed allowed subcommands and flags, low risk, no shell, bounded output. Writes use the full Phase 7 prepare → approve → execute path with fixed argument shapes. There is no second command system.
* Every Git process gets hardening settings through the environment (no fsmonitor, hooks disabled, no background maintenance, no prompts, no optional locks, literal pathspecs, `LC_ALL=C`, no external diff or textconv).
* Repository content (commit messages, branch names, file text, remote URLs) is untrusted: control characters are removed, it is fenced as data for the model, and never treated as instructions.
* Paths are validated against the project folder; absolute paths, `..` and option-like names are refused.
* The agent can only use `git-read` and `git-change`. A `git-change` step always shows a preview and waits for `/task approve-step`, even in auto-edit mode; read-only mode denies it. A step is either Git or files or commands, never a mix.

## Configuration

See [CONFIGURATION.md](CONFIGURATION.md#git-phase-8). Setting `git.permission` to `deny` turns the integration off. The protections above cannot be turned off.

## Platform notes and Termux

Needs Git 2.31 or newer on `PATH` (`git --version`). On Termux install it with `pkg install git`; zg never installs anything. Paths with spaces or Unicode are passed as separate arguments, never through a shell. Git environment identity variables (`GIT_AUTHOR_*`) are passed only if you list them in `execution.envAllowlist`. Tested on Linux only.

## Troubleshooting

| Message | Meaning / fix |
| --- | --- |
| "Git is not installed" | Install Git and make sure it is on `PATH` |
| "Not a Git repository" | The project folder is not inside a repository. Nothing is created: zg never runs `git init` |
| "Git is too old" | Update to 2.31 or newer |
| "dubious ownership" | Git refuses a repository owned by another user. Fix ownership or mark it safe yourself; zg will not change Git's global config |
| Commit refused: identity | Set `user.name` and `user.email` yourself |
| Change refused as stale | The repository changed after the preview. Prepare it again |
| Switch refused | You have uncommitted changes; commit or move them first |
| Files outside the project folder are missing | Git integration is scoped to the project folder |

## Known limitations

* Repo-defined **filter drivers** (clean/smudge/process) and `diff.<driver>.command` are controlled by the repository's own config; external diff and textconv are switched off, but filters used during `git add` cannot be disabled from the environment. Only use zg on repositories you trust, as you would with `git` itself.
* Scoped to the project folder (status and diff outside it are not shown).
* The change ledger is in memory.
* Untracked files in very large trees are cut at `git.statusMaxFiles`.
* Not run on Windows, macOS or Termux.
