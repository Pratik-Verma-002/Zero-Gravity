# Privacy and data retention (Phase 9)

zg has **no server and no telemetry**. Everything described here stays on your computer, except what you send to your AI provider yourself.

| Data | Stored? | Where | How long | Control |
| --- | --- | --- | --- | --- |
| Saved sessions (messages, titles, summaries) | Yes, by default | `sessions/` in the data folder | `sessions.retentionDays` (30), offered for deletion by `zg sessions cleanup` | `sessions.autoSave`, `zg sessions delete` |
| Persistent memory notes | **Only after `zg memory enable`** | `projects/…`, `global/` | Until you delete them | `zg memory disable/delete/clear` |
| Session summaries | Yes (with sessions) | `summary.md` | Same as the session | `sessions.autoSummarize` |
| API keys | **Never** | (environment variable, or the OS key store if you run `zg auth set`) | - | - |
| Detected secrets in text | Never written (memory: refused; sessions/summaries/exports: redacted) | - | - | cannot be disabled |
| Backups of memory files | Last 3 versions | `backups/memory/` | Purged when you delete a note or clear | - |

**What goes to your AI provider:** the conversation (as before), your saved notes when memory is on, and, at the end of a session with a provider connected, the session text for the summary (turn off with `sessions.autoSummarize false`). zg adds nothing else.

**Protecting your data:** files are created with owner-only permissions (best effort on Windows) and are not encrypted. Anyone who can read your user account can read them. On a shared computer, turn `sessions.autoSave` off, or delete sessions when done. To remove everything zg stored, delete the data folder (`zg config path` shows where `config.json` is; the data lives beside it).

**Sensitive-data detection is not perfect.** See [MEMORY.md](MEMORY.md#what-is-never-stored). Read exports before sharing them.

## Termux (Android)

zg detects Termux separately from other Linux. The data folder is under Termux's own home (`~/.config/zero-gravity`, i.e. `/data/data/com.termux/files/home/.config/zero-gravity`), which Android keeps private to the app and removes when Termux's data is cleared; back up exports if you need them. No editor is needed (`zg memory edit <id> "text"` or a one-line prompt; there is no full-screen mode). The data folder must be on Termux's internal storage; `~/storage/shared` (the shared SD/phone storage) is not used unless you set `ZG_CONFIG_DIR` there yourself. **Not run on real Termux, Windows or macOS** yet: paths for those are produced by pure code and unit-tested with simulated platforms.

## Troubleshooting

| Message | Meaning / fix |
| --- | --- |
| "Persistent memory is off" | `zg memory enable` |
| "looks like it contains sensitive information" | Remove the secret and save the rest |
| "belongs to a different project" | `cd` to that project, or use `show` / `export` |
| "written by a newer version of zg" | Update zg; the file was left untouched |
| "The memory file was set aside as …corrupt…" | A damaged file was moved aside and a backup restored (or memory started empty); the aside copy is kept for you to inspect |
| "could not be written" | The data folder is not writable; check permissions and free space |
| "needs your confirmation, but there is no terminal" | Add `--yes` |
| "no project folder" | zg does not treat your home folder or `/` as a project; start it inside a project |
