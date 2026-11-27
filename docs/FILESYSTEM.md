# File system and code editing (Phase 6)

zg can read, search and change files **inside one explicitly chosen project folder**. Reading is free; every change is shown as a diff first and happens only after you approve it. Nothing here runs commands.

## Implemented vs planned

| Implemented in Phase 6 | Planned (later phases) |
| --- | --- |
| Project discovery, tree, safe reading with line ranges, text/name/extension search | Memory and session management (Phase 9) |
| Create, edit (5 edit kinds), delete (files only), rename, move | Regex search, symbol/semantic search |
| Unified diff preview, approval, stale-file detection | Interactive hunk-by-hunk approval |
| Backups before every change, `/restore` | Backup pruning/expiry commands |
| Agent integration through the Phase 5 permission gate | Persistent task history |

## Workspace

zg only touches one folder, the **workspace root**:

1. `filesystem.projectRoot` if you set it, otherwise
2. the nearest folder at or above where you started `zg` that has a project marker (`package.json`, `tsconfig.json`, `pyproject.toml`, `requirements.txt`, `Cargo.toml`, `go.mod`, Gradle files, `.git`, ...).

It never selects your home folder or the filesystem root automatically, and never scans the device. If no workspace is found, file features say so and stay off. `/project` shows the root, how it was chosen, the detected project type, source folders, config files and the backup location.

## Commands

| Command | What it does |
| --- | --- |
| `/project` | Workspace root, project type, permissions, backup location |
| `/tree [folder]` | Readable, deterministic tree (ignored folders hidden, protected files marked) |
| `/read <path> [first-last] [allow]` | Show a file with line numbers. `10-40` is a range; a single number shows 120 lines from it. `allow` explicitly lets **you** read a protected file; nothing is sent to the AI |
| `/search [name\|ext\|text] <query> [--case]` | Literal search (default: text). Shows path and line; skips binary, protected, ignored and oversized files |
| `/backups` | Lists backups for this project (contents are never printed) |
| `/restore <id> [confirm]` | Previews restoring a backup; `confirm` performs it |
| `/task approve-step [confirm]` | Applies the change set shown in the preview (deletions need `confirm`) |
| `/task skip-step` | Rejects the preview; nothing changes |

## How AI changes flow

1. A plan step with `read-files` reads its declared targets (or gives a project overview). The model then analyses what was read.
2. A plan step with `modify-files` asks the model for **structured operations** (not free text). They are validated against the step's declared targets, planned **without touching disk**, and shown as `ZERO GRAVITY — CHANGE PREVIEW`.
3. The task waits. Only `/task approve-step` (typed by you) applies the exact change set you reviewed. Model output can never approve anything.
4. Before writing, paths and file hashes are re-checked (stale files are refused), backups are saved, files are written atomically and verified; any failure rolls back.
5. The step result reports exactly what happened, labelled as reported by zg, not by the model. Nothing is claimed as applied before it succeeds.

Commands are never run after edits.

## Supported operations

| Operation | Notes |
| --- | --- |
| create | Fails if the file exists; parent folders created only as part of the approved change |
| edit | `replace-text` (exact, must match once unless told otherwise), `replace-lines`, `insert-lines`, `delete-lines`, `replace-file`. Max 50 edits per file, 20 operations per change set. Text and line edits cannot be mixed in one operation. Refuses an edit that would empty a file |
| delete | Single files up to the size limit; needs `/task approve-step confirm`. **Directories are never deleted** |
| rename / move | Destination must not exist; must stay inside the workspace |

Line endings (LF/CRLF), a UTF-8 BOM and file permissions are preserved. Binary and non-UTF-8 files are never edited.

## Diff preview

Unified diff with file name, per-file and total additions/removals, coloured `+`/`-` (plain text with `NO_COLOR`), long diffs truncated with a note. A change in only the final newline is shown with `\ No newline at end of file`. With `filesystem.diffPreview=false` and approval mode `auto-edit`, edits are applied directly, but **deletions always need confirmation**.

## Backups and recovery

Stored in `<zg data dir>/backups/<hash of project root>/<operation id>/` (mode 0700 where supported), outside your project. Each applied operation gets an id like `op-20261123081859-bb232d` and a manifest. Backups are never overwritten and never printed. `/restore <id>` previews; `confirm` restores. A restore is refused entirely if any file has changed since (conflict), and each backup can be restored once. Turn off with `filesystem.backups=false` (then the preview says originals are not backed up).

## Permissions

Categories: `read_file`, `search_files`, `create_file`, `edit_file`, `delete_file`, `rename_file`, `move_file`. Reads and search are `allow` or `deny`. Write categories are `ask` or `deny`; there is no setting that makes writes silent. Approval mode `read-only` denies all writes. The Phase 5 gate still decides whether a step may start; a step that changes files only prepares a preview. A step that wants a command is still blocked (no command tools exist).

## Security protections

- Canonical (symlink-resolved) containment using `path.relative`, re-checked immediately before each operation; no string-prefix checks.
- Rejected: `..` traversal, absolute paths outside the root, `~`, URLs, drive-relative paths, control characters, Windows device names.
- Symlinks that leave the workspace (or point at protected files) are refused; zg never writes through a symlink and never follows one in tree/search.
- Protected by default and **not configurable**: `.env`, `.env.*` (not `.env.example`/`.env.sample`), `*.pem`, `*.key`, SSH/private keys, credential files, `.git/` and `node_modules/` (no writes). Search output redacts secrets.
- File contents and model text are untrusted: passed to the model as fenced data, never executed.
- Size limit (default 1 MB), line caps, no whole-large-file loading.

## Security limitations (honest)

- There is a small window between the final check and the write in which another program could swap a path; zg narrows it (re-validation, `wx` creates, hash verification after writing) but cannot eliminate it.
- Protection is name-based for sensitive files: a secret in an innocuously named file can still be read or sent if you or a plan target it. Review targets.
- zg does not defend against a malicious local user with the same OS permissions.
- Permissions bits/ownership on Windows differ; mode preservation is best-effort there.
- Backups are not encrypted.

## Configuration

See [CONFIGURATION.md](CONFIGURATION.md#filesystem-phase-6). Ignore rules: `.gitignore` subset, built-in defaults (`dist`, `build`, `coverage`, `.next`, ...), a `.zgignore` file in the root, and `filesystem.ignoredDirs` / `ignoredPatterns`. `.git` and `node_modules` are always ignored.

## Termux / Android

Pure Node built-ins, no native modules, no child processes. Paths use `node:path`, so `/data/data/com.termux/...` works. Atomic rename works within the same filesystem; the temp file is created next to the target. **Not run on Termux** (tested on Linux only).

## Troubleshooting

| Message | Meaning / fix |
| --- | --- |
| "File access is not set up" | No workspace found. `cd` into a project, or `zg config set filesystem.projectRoot <path>` |
| "does not use your home folder" | Start `zg` inside a project, or set `filesystem.projectRoot` |
| "... will not read it" | Protected file. You may use `/read <path> allow` |
| "changed since you reviewed" | The file was edited after the preview. Re-run the step with `/task retry confirm` |
| "no longer available ... retry" | Pending preview was discarded (restart/cancel). `/task retry confirm` |
| Step blocked "not permitted: your approval mode is read-only" | `/config` approval mode or `filesystem.permissions.*` deny writes |
