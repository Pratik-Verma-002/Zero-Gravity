# Advanced coding features (Phase 12)

Code intelligence, search, language servers, refactoring, debugging, test assistance, review, dependency analysis and documentation drafts. Everything here **reads** your project through zg's protected file reader and **only plans** changes; nothing is written without a diff and your explicit approval, and nothing is ever run by zg itself (use `/exec`).

## What it is, and what it is not

zg understands code with **text patterns** (comment-aware, brace/indent-aware extraction per language), not with a compiler. That is fast and works everywhere (including Termux), but it is not semantic:

| Result | How it is labelled |
| --- | --- |
| Symbols, imports, references, search from zg's own analysis | "text patterns", "textual", "not semantic" |
| Answers from a language server you have installed | "semantic (language server)" with the server's name |
| Fallback when no server is usable | "textual (index, not a language server)" plus the reason |

Keyword search ranks files by matching words and symbol names. It does not understand meaning.

## Commands

| CLI | Chat | What it does |
| --- | --- | --- |
| `zg analyze [--file <path> \| --architecture \| --dependencies]` | `/analyze [file \| --dependencies]` | Languages, frameworks, build systems, entry points, modules, import loops; one file's symbols/imports/importers; dependency report |
| `zg search <words>` / `zg search --symbol <name>` | `/search --index <words>` / `/search --symbol <name>` | Ranked keyword search / symbol lookup with textual mention counts. (`/search <query>` without those flags is still the Phase 6 exact-text search.) |
| `zg index [--rebuild \| --clear \| --status]` | `/index …` | Build, update, inspect or delete the optional local index |
| `zg explain <file>` / `--symbol <name>` | `/explain …` | AI explanation (sends that file's text to your provider) |
| `zg debug [--file <path>]` (pipe output in) | `/debug <file or pasted error>` | Parse compiler/runtime/test/build failures, group, locate, plan |
| `zg review [--staged \| --diff] [files…] [--ai]` | `/review …` | Rule-based review with severity, file:line, evidence, suggestion, confidence |
| `zg refactor [--symbol n --to m] [--path p] [--ai] [--apply] [--yes]` | `/refactor …`, `/refactor apply\|discard` | Evidence-backed suggestions; previewed rename |
| `zg test discover \| analyze \| generate <file> [--out p] [--apply]` | `/test …`, `/test apply\|discard` | Framework detection, discovery, gaps, drafted tests |
| `zg docs generate [readme\|architecture\|onboarding\|config\|module\|api] [--path p] [--out f] [--apply]`, `zg docs explain <file>` | `/docs …`, `/docs apply\|discard` | Documentation drafts from the code |
| `zg lsp [status \| servers \| configure <language> <command> [args…]]` | `/lsp` | Which language servers are installed; set your own command |

Without a project folder the chat commands say so; the CLI uses the project containing the current folder (never your home folder or `/`, as for the file tools).

## Supported languages and limits

| Language | Symbols | Imports | Notes |
| --- | --- | --- | --- |
| TypeScript, JavaScript | functions, classes, methods, interfaces, types, enums, constants | `import`, `require`, dynamic `import()`, re-exports | no type information; path aliases not resolved |
| Python | functions, classes, methods, constants | `import`, `from … import` | relative imports resolved |
| Java, Kotlin | classes, interfaces, methods, objects | `import` | package-private rule for Java |
| C, C++ | functions, structs, classes, macros | `#include` | macros/templates/conditional compilation not understood |
| Go | functions, methods, types | `import` | exported = capitalised |
| Rust | fn, struct, enum, trait, mod | `use` | `pub` = exported |
| HTML, CSS, JSON | ids/classes, selectors, keys (structure only) | — | not treated as code (never "unused export") |

Adapters are registered in a `LanguageRegistry`, so more languages can be added without touching the rest. Dynamic code, generated code, macros and reflection are invisible; results are hints.

## Indexing

Optional and user-controlled: **off by default** (`advanced.indexing.enabled`). When off, commands build a temporary in-memory index and write nothing. When on, `zg index` saves one JSON file per project in zg's data folder and later runs only re-read changed files (size/mtime first, then SHA-256). There is no background indexing and no database.

- Honours `.gitignore`, zg's ignore rules and `filesystem.ignoredDirs` / `ignoredPatterns`; skips dependency, build, generated and minified files.
- **Never indexes** `.env`, private keys, credentials or other protected files; source text is **not stored** (only words, symbols and redacted signatures). Content that looks like a private key is skipped.
- A cancelled run saves nothing (and never replaces a good index); a damaged index file is set aside and rebuilt.
- `advanced.indexing.maxFiles` (20000), `maxFileBytes` (1 MB), `contextChars` (12000) bound the work and the text sent to a provider.

## Language servers (LSP)

Off by default (`advanced.lsp.enabled`). zg can use a server **you** installed for diagnostics, definition, references, hover, document/workspace symbols, completion and rename (prepare/preview). It **never downloads or installs** anything: `zg lsp status` shows what it found on your `PATH` and prints install commands as text for you to run (for example through approved `/exec`).

Known servers it looks for: typescript-language-server, pyright-langserver / pylsp, jdtls, kotlin-language-server, clangd, gopls, rust-analyzer, vscode-html/css/json-language-server. Use your own: `zg lsp configure python pylsp` (a single program name plus arguments; saved in your zg config, nothing started). Servers are started directly (no shell) with a small environment (no API keys), only when a command needs one, and stopped when zg stops. Programs inside the project folder are never used as servers. On Windows, `.cmd`/`.bat` wrappers are not used; configure the `.exe`.

If no server is usable (off, missing, failed, timed out) every command falls back to the index and says why; it never reports a fallback as semantic. A server that cannot be reached is not an error. Timeouts: `advanced.lsp.startTimeoutSeconds` (20), `requestTimeoutSeconds` (15). **Tested against a mock server only, not against real language servers.**

## Refactoring workflow

1. `zg refactor` lists suggestions with evidence (import loops, exported-but-unused symbols, large modules, long functions, duplicate bodies, simple modernisations). Each says what it is based on and how sure it is. Nothing changes.
2. `zg refactor --symbol greet --to salute` plans a rename (language server edits when available, otherwise **every textual code mention of the exact name**, with a warning) as a Phase 6 change set: diff preview, warnings (name clash, skipped lines), limits (20 files, 50 lines per file).
3. Apply it: chat `/refactor apply` (that command is your approval), or `zg refactor … --apply` (asks to confirm; `--yes` skips the question). Phase 6 rejects the change if a file changed since the preview, writes backups and keeps a restore point (`/restore`). Protected files are never edited. Deletions are never generated.
4. Run your tests through `/exec`; zg says "nothing was run".

Extract/split/consolidate/architecture ideas come as text suggestions (`--ai` asks your provider); zg does not generate those edits automatically.

## Debugging

Feed zg the output of a failing command (`cmd 2>&1 | zg debug`, a saved log with `--file`, or paste into `/debug`). It recognises TypeScript, gcc/clang, rustc, Go, javac, kotlinc, Node/Python/Java/Go/Rust runtime errors and stack traces, npm/Python/Cargo/Gradle/Maven dependency and build failures. Errors are grouped, located (first project frame, printed location), shown with surrounding code, and followed by a short plan. Leads are quoted from the tool's own message. **zg never says something is fixed:** a fix is confirmed only when the command is re-run (`/exec`) and passes. For a source file with a language server running, `zg debug --file src/x.ts` shows its diagnostics; without one it says zg does not compile code.

## Test assistance

Detects Vitest, Jest, Mocha, AVA, Playwright, Cypress, node:test, pytest, unittest, `go test`, `cargo test`, JUnit (Maven/Gradle). Discovers test files and counts cases (text patterns), lists source files with no matching test (a heuristic, not coverage), and reads coverage **only** from a report you produced (`coverage/coverage-summary.json`, `lcov.info`). `zg test generate <file>` asks your provider for a draft, stages it as a *create* change set (existing files are never overwritten) and previews it. zg does not replace your framework, does not run the draft and never reports tests as passing.

## Code review

Fixed rules over source text (debugger, eval, shell/SQL built from strings, hard-coded secrets (value redacted in the report), empty catch, loose equality, `any`, TLS checks off, unsafe deserialization, weak hashes, innerHTML, C unbounded string functions, Go ignored errors, Rust `unwrap`, TODO, console.log, …). Each finding has title, severity, `file:line`, explanation, evidence, suggestion and **confidence**: *confirmed* (the text itself proves it), *likely*, *possible*. `--staged`/`--diff` use Phase 8 Git and review **only added lines**. `--ai` adds model findings, always marked "written by the model, NOT verified by zg"; findings with line numbers that do not exist are dropped.

## Dependency analysis

Reads `package.json`, `package-lock.json`, `requirements*.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`/`Cargo.lock`, `pom.xml`, `build.gradle(.kts)`; lists package managers, lockfiles, direct dependencies by group, scripts, duplicate versions and a transitive count (from `package-lock.json` and `Cargo.lock` only), differing ranges, missing lockfiles, and *possibly unused* npm packages with evidence. It **does not** check for newer versions or vulnerabilities (that needs a registry or advisory database; zg contacts neither) and says so. It never installs, updates or removes anything.

## Documentation generation

`zg docs generate` drafts a README (saved as `README.generated.md` so your README is never replaced), architecture, onboarding, configuration, module or API docs **from what the code contains**: names, signatures, the comments directly above them, scripts, detected tools. Descriptions, usage examples and prerequisites are left for you. Always previewed; an existing target is shown as a diff.

## Permissions and safety

- All reads go through the Phase 6 reader (workspace-confined, protected files refused); all changes through Phase 6 change sets with diff, stale-file detection, approval and backup. The approval mode applies (read-only mode cannot stage changes).
- No command runs without Phase 7 approval; zg never executes generated code or tests itself.
- Source files, comments, docs and tool output are **untrusted data**: provider requests fence them and say so; instructions inside a repository cannot change zg's rules or approvals.
- Secrets are not indexed, not put in prompts, reports or logs (output is redacted).
- Only your configured provider receives text, only for `explain`, `--ai`, `test generate` and chat planning, and only the files involved (bounded by `advanced.indexing.contextChars`).

## Configuration

`advanced.indexing.enabled` (false), `advanced.indexing.maxFiles` (20000), `advanced.indexing.maxFileBytes` (1000000), `advanced.indexing.contextChars` (12000), `advanced.lsp.enabled` (false), `advanced.lsp.startTimeoutSeconds` (20), `advanced.lsp.requestTimeoutSeconds` (15), `advanced.lsp.servers` (set with `zg lsp configure`). See [CONFIGURATION.md](CONFIGURATION.md).

## Platforms

Pure Node.js, no native modules, no full-screen mode; output is plain wrapped text (works in a small terminal and Termux). Layout helpers are unit-tested for Linux, macOS, Windows and Termux paths. **Run for real on Linux only.** See [PLATFORM-SUPPORT.md](PLATFORM-SUPPORT.md).

## Known limitations

Not semantic without a language server; extraction misses dynamic/generated code and unusual formatting; renames without a server are textual and capped at 20 files; language servers verified only against a mock; no outdated/vulnerability data; coverage only from your own report; large files (over `maxFileBytes`) are skipped; AI output is untrusted and unverified.
