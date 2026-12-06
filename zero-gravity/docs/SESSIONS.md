# Saved sessions (Phase 9)

Each chat is a **session**. Unless you turn it off (`sessions.autoSave`), zg saves the conversation on your computer as you go, so you can list, search and resume it later. Sessions are separate from persistent memory.

## Policy (what is saved, for how long)

* **Saved by default:** your messages and the assistant's replies of completed turns, with title, project, times and the provider/model used. Failed, partial and cancelled replies are not saved (they were never part of the conversation).
* **Redacted first:** text that looks like a secret (see [MEMORY.md](MEMORY.md#what-is-never-stored)) is replaced with `[REDACTED]` before it is written.
* **Not saved:** empty sessions, API keys (zg never has them in the conversation), provider settings, running task state.
* **Retention:** sessions not used for `sessions.retentionDays` (default 30; 0 = keep until you delete them) are *offered* for deletion by `zg sessions cleanup`. Nothing is deleted automatically.
* **Limits:** `sessions.maxMessages` per session (default 2000: saving stops and the session is marked truncated) and `sessions.maxSessions` (default 200: new sessions are not saved, with a message, until you delete some).
* **Off switch:** `zg config set sessions.autoSave false`. The chat says at the start and at the end whether the session is being saved.
* **Summaries:** at the end of a session (`sessions.autoSummarize`, default on) zg writes `summary.md`. With a provider connected, the saved conversation is **sent to your provider** to be summarised (the same provider you chat with). Without one, or if it fails, a plain summary is made locally from what was said (first request, latest requests, file names mentioned) and it says it was not analysed. Summaries never contain reasoning, only what the conversation shows, and are redacted. If memory is on and `memory.autoSave` is on, the summary is also added to project memory.

## Commands

| Command | |
| --- | --- |
| `zg sessions` / `zg sessions list [--all] [--json]` | Sessions of this project (or all projects) |
| `zg sessions show <id> [--json]` | Details and summary |
| `zg sessions resume <id>` | Open the chat with that session loaded |
| `zg sessions search "text" [--all] [--since d] [--until d] [--role user\|assistant] [--session id]` | Search titles, summaries and messages |
| `zg sessions rename <id> "new title"` | Rename |
| `zg sessions export <id> [--format markdown\|json] [--output file] [--force]` | Redacted export (to the screen, or a file that is never replaced without `--force`) |
| `zg sessions import <file> [--force]` | Import a zg export after validating it; never replaces a session without `--force` |
| `zg sessions delete <id> [--yes]` | Delete one session (asks first) |
| `zg sessions cleanup [--dry-run] [--yes]` | List and delete sessions older than the retention period (asks first) |

In the chat: `/session` (this session), `/sessions` or `/session list [--all]`, `/session show <id>`, `/session new`, `/session resume <id>`, `/session rename <id> <title>`, `/session summarize`, `/session export [id] [json|md]` (writes into zg's `exports/` folder, not your project), `/session delete <id> confirm`, `/session help`. Ids can be shortened to 4+ characters when unique. `/session new` and `/session resume` are refused while an agent task is open, so nothing is interrupted.

## Resuming

`zg sessions resume <id>` or `/session resume <id>`:

1. **Project check.** A session can only be resumed in the project it belongs to (compared by the hash of the real folder path). Another project's session is refused with the folder to go to; you can still read it with `show` or `export`.
2. **Conversation.** Saved messages are loaded into the live conversation; saving continues into the same session. Damaged lines are skipped and reported.
3. **Summary.** A long session with a summary has its oldest part archived behind that summary (like `/compact`, the archive is kept); the summary is shown.
4. **Context controls.** Nothing bypasses Phase 4: the next request is budgeted and checked as usual, and nothing is sent until you write a message.
5. **Project memory** is applied if memory is on.
6. **Provider and model.** If the session's provider is ready now, it is selected again for this run (saved settings are not changed); if it is the same, you are told; if it is unavailable, you are told and the current provider stays.
7. **Tasks.** Agent task state is **not** saved by the task system, so it is **not restored**. You are told.

## Exports and imports

Markdown (title, metadata, summary, numbered messages) and JSON (`format: "zg-session-export"`, version 1). Unicode is preserved, order is preserved, secrets are redacted again on the way out. Imports are fully validated (format, schema, id shape, message order and size) before anything is written.

## Damaged data

A damaged `metadata.json` hides that session from lists (counted as skipped); damaged lines in `messages.jsonl` are skipped; empty files are an empty session. None of this stops the CLI.
