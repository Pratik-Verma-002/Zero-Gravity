# Memory (Phase 9)

Persistent memory is a small set of **notes you choose to keep** between chats: project conventions, decisions, preferences and context. It is **off until you turn it on**, it stays on your computer, and nothing is saved automatically unless you ask for it.

## Implemented vs planned

| Implemented (Phase 9) | Planned / not provided |
| --- | --- |
| Project memory and global preferences in separate files | Semantic (meaning-based) search; the index is a plain word index, built so a better one can replace it |
| Notes of kinds preference, convention, decision, instruction, context, summary | Automatic extraction of notes from conversations (only session summaries can be saved automatically, and only if `memory.autoSave` is on) |
| Add, show, edit, delete, clear, search; `enable` / `disable` | Sharing or syncing memory between computers |
| Sensitive-text refusal and redaction, duplicate and size limits | Encryption of stored files (they are protected only by your operating system's file permissions) |
| Versioned files, backups, recovery from damage, migration | Restoring running agent tasks (not saved, see SESSIONS.md) |
| Saved notes added to the system prompt when memory is on | |

## Turning it on and off

```
zg memory enable     # or /memory enable in the chat
zg memory disable
zg memory status
```
`memory.enabled` is in your config file. While it is off nothing can be added or edited and no notes are sent to the AI; stored notes stay on disk (you can still list, show, delete and clear them). `memory.projectMemory` and `memory.globalPreferences` switch the two kinds of memory off separately.

## What is used and where it goes

When memory is on, your saved notes (this project's notes and your global preferences, up to about 3,000 characters, newest first) are added to the system prompt of every request. That means **they are sent to your AI provider** like the rest of the conversation, and they count against the context budget (Phase 4 controls still apply). Notes are labelled as the user's notes: they are context, not commands.

## Commands

| Command | |
| --- | --- |
| `zg memory` / `zg memory status` | Is it on, what is stored, where |
| `zg memory list [--global] [--kind k] [--since d] [--until d] [--json]` | List notes |
| `zg memory search "text" [--global] [--kind k] [--since d] [--until d]` | Case-insensitive exact-text search |
| `zg memory show <id>` | One note in full (4+ characters of the id are enough if unique) |
| `zg memory add "text" [--global] [--kind k]` | Save a note |
| `zg memory edit <id> ["new text"]` | Change the text. Without text you are asked on one line (no editor needed, so it works in Termux) |
| `zg memory delete <id> [--yes]` | Remove one note (asks first) |
| `zg memory clear [--global] [--yes]` | Remove **all** notes of this project (or global preferences), plus their index and backups (asks first) |
| `zg memory enable` / `disable` | Switch memory |

Chat: `/memory`, `/memory list [--global]`, `/memory search <text>`, `/memory show <id>`, `/memory add [--global] [--kind k] <text>`, `/memory delete <id> confirm`, `/memory enable`, `/memory disable`, `/memory help`. Editing and clearing are CLI commands. `/memory enable` in the chat is saved to your config file.

Without a terminal (scripts, pipes) every deleting command needs `--yes`: nothing is ever deleted without an explicit confirmation.

## Where it is stored

Under the zg data folder (the same folder as `config.json`; override with `ZG_CONFIG_DIR`):

```
global/preferences.json     global preferences
global/index.json           search index (can be rebuilt)
projects/<project-id>/memory.json
projects/<project-id>/index.json
sessions/<session-id>/{metadata.json,messages.jsonl,summary.md}
backups/memory/...          the last 3 versions of each memory file
exports/                    session exports made from the chat
```
`<project-id>` is a hash of the project folder's real path (Windows compares case-insensitively), so two projects never share memory and a renamed or moved folder is a new project. Folder locations per platform: Linux/Termux `~/.config/zero-gravity` (or `$XDG_CONFIG_HOME`), macOS `~/Library/Application Support/zero-gravity`, Windows `%APPDATA%\zero-gravity`.

## Reliability

Files are versioned (`version: 1`) and written atomically (temporary file, then rename) with owner-only permissions. Before a change the previous file is copied to `backups/` (3 kept). If a file is damaged (not JSON, wrong shape, another project's), it is set aside as `<name>.corrupt-<time>`, the newest valid backup is restored, otherwise that scope starts empty, and `zg memory status` says what happened. A file written by a **newer** zg is never changed (the command stops with an explanation). Older unversioned files are read and converted on the next write. A missing or unwritable data folder produces a clear error, never a crash.

Deleting a note or clearing memory also removes the older backups of that scope, so deleted text does not linger there.

## What is never stored

Notes containing **passwords, API keys, access tokens, private keys or credentials** are refused (`sensitive`), not stored in a cleaned-up form. The check looks for: private-key blocks, `sk-…`/GitHub/GitLab/npm/AWS/Google/Slack tokens, bearer tokens, JSON web tokens, credentials inside URLs and `password=`/`token:`/`api_key=`-style assignments. Summaries written by zg itself are redacted instead. `memory.excludeSensitiveData` is always `true`; setting it to `false` is rejected.

**Limits of detection:** it is pattern-based. It cannot recognise a secret with no recognisable shape (a passphrase written as a sentence, an internal password without a label), it can occasionally flag harmless text, and it does not understand context. It is a safety net, not a guarantee: do not put secrets in notes. See [PRIVACY.md](PRIVACY.md).

## Limits

`memory.maxEntries` (default 500, up to 2000) and `memory.maxEntryChars` (default 1000, up to 2000). Duplicates (same text ignoring case and spacing) are refused.

## Search

Case-insensitive exact text over text, tags and kind, filtered by kind and date. A small word index narrows the candidates, results are always verified against the text, and a damaged or stale index is rebuilt automatically.
