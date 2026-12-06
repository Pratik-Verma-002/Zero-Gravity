# Configuration

Location (override anywhere with `ZG_CONFIG_DIR=/absolute/path`):

- Linux and Android/Termux: `$XDG_CONFIG_HOME/zero-gravity/config.json`, else `~/.config/zero-gravity/config.json`
- macOS: `~/Library/Application Support/zero-gravity/config.json`
- Windows: `%APPDATA%\zero-gravity\config.json`

`zg config path` prints it. The file is validated on every load with a strict schema (unknown keys are rejected). **It never contains an API key**, and zg refuses to save anything that looks like one.

## Settings (version 2)

| Key | Meaning |
| --- | --- |
| `defaultProvider` | `openai`, `anthropic`, `gemini`, `ollama`, `openai-compatible`, or null |
| `defaultModel` | Model for the default provider, or null (provider default) |
| `ollamaEndpoint` | Ollama base URL, or null for `http://localhost:11434` |
| `customEndpoint.url` | OpenAI-compatible base URL (HTTPS, or HTTP for localhost) |
| `customEndpoint.envVar` | The **name** of the environment variable that holds the key |
| `customEndpoint.displayName` | Optional label |
| `customEndpoint.requiresKey` | `false` for local servers that need no key |
| `theme` | `default` or `mono` |
| `streaming` | `true` streams replies; `false` asks for one complete response |
| `systemPrompt` | Optional standing instructions sent as the system message (max 4,000 characters), or null |
| `context.*`, `network.*` | See [below](#context-and-network-settings-phase-4) |
| `approvalMode` | `ask`, `auto-edit` or `read-only`. Applied by the agent's permission gate to task steps (see [AGENT.md](AGENT.md#approval-system)); there are no file or command tools yet |
| `agent.enabled`, `agent.maxSteps`, `agent.maxPlanRepairs` | Agent tasks on/off (true), most steps in a plan (15, 1-50), how often the provider may correct an invalid plan (2, 0-5) |
| `preferences.<name>` | Small values |

Provider selection (`defaultProvider`, `defaultModel`) is deliberately separate from credentials (environment variables).

```bash
zg config set defaultProvider anthropic
zg config set customEndpoint.url https://llm.example.com/v1
zg config set customEndpoint.envVar MY_LLM_KEY
zg config set streaming false
zg config keys
```

`zg provider use ...` is the safer way to change provider settings: it validates the combination (for example, it refuses plain-http remote endpoints and reserved key variables).

## Context and network settings (Phase 4)

All are optional; a config file without them keeps working with these defaults, and zg never rewrites your file except when you save a setting. Values are validated; `zg config set` refuses invalid or inconsistent combinations.

| Key | Default | Range | Meaning |
| --- | --- | --- | --- |
| `context.windowSize` | 128000 | 1,000 - 10,000,000 | Context window to budget against (model tokens). Set it to what your model supports |
| `context.warnAtPercent` | 75 | 1 - 99 | Warn at this share of the usable window. Must be below the compaction threshold |
| `context.replyReserve` | 4096 | 0 - 1,000,000 | Tokens kept free for the reply. Must be smaller than the window |
| `context.compaction.enabled` | true | | Turn `/compact` and compaction hints on/off |
| `context.compaction.thresholdPercent` | 85 | 1 - 99 | Suggest compaction at this share |
| `context.compaction.keepRecentMessages` | 6 | 2 - 200 | Recent messages compaction never touches |
| `network.requestTimeoutSeconds` | 120 | 5 - 3600 | Fail if no data arrives for this long |
| `network.retry.maxAttempts` | 3 | 1 - 10 | Total attempts including the first (1 = no retry) |
| `network.retry.baseDelayMs` | 1000 | 100 - 60000 | Backoff base |

```bash
zg config set context.windowSize 200000
zg config set context.compaction.keepRecentMessages 10
zg config set network.retry.maxAttempts 1
zg config set systemPrompt "Answer concisely."
```

See [STREAMING.md](STREAMING.md) and [CONTEXT.md](CONTEXT.md) for behaviour.

## Filesystem (Phase 6)

| Key | Default | Allowed | Notes |
| --- | --- | --- | --- |
| `filesystem.projectRoot` | none | existing folder path | Explicit workspace root (never home or `/`-level auto-selection) |
| `filesystem.maxFileBytes` | 1000000 | 1024 - 5000000 | Larger files are not read or edited |
| `filesystem.search.maxResults` | 100 | positive | Result cap |
| `filesystem.search.maxFilesScanned` | 5000 | positive | Scan cap |
| `filesystem.ignoredDirs` / `ignoredPatterns` | empty | lists | Added to the defaults; `.git`/`node_modules` always ignored |
| `filesystem.backups` | true | true/false | Backup before changing or deleting |
| `filesystem.diffPreview` | true | true/false | `false` + `auto-edit` applies edits directly (deletes always confirm) |
| `filesystem.permissions.read` / `.search` | allow | allow, deny | |
| `filesystem.permissions.create` / `.edit` / `.delete` / `.rename` / `.move` | ask | ask, deny | Writes can never be silent |

Protections for secrets, symlinks and path containment are code-defined and cannot be disabled by configuration.

## Execution (Phase 7)

| Key | Default | Allowed | Notes |
| --- | --- | --- | --- |
| `execution.permission` | ask | ask, deny | `deny` turns command execution off |
| `execution.timeoutSeconds` | 120 | 1 - 3600 | A command can ask for less, never more |
| `execution.maxOutputBytes` | 200000 | 1024 - 5000000 | Bounded memory; the start and end are kept |
| `execution.maxConcurrent` | 1 | 1 - 4 | |
| `execution.killGraceSeconds` | 3 | 1 - 30 | Polite stop first, then forced |
| `execution.shell` | deny | deny, ask | `ask` allows pipes, chains and redirects, always with the stronger confirmation |
| `execution.confirmMedium` | false | true/false | Also require `confirm` for medium-risk commands |
| `execution.defaultCwd` | `.` | folder inside the project | |
| `execution.envAllowlist` | empty | variable names | Added to the safe defaults; provider keys, `ZG_*` and credential-looking names are never passed |
| `execution.extraBlockedPrograms` | empty | program names | Can only add to the built-in block list |

Approval can never be switched off by configuration, and `approvalMode: read-only` always denies commands.

## Git (Phase 8)

| Key | Default | Allowed | Notes |
| --- | --- | --- | --- |
| `git.permission` | ask | ask, deny | `deny` turns the Git integration off |
| `git.staging` | ask | ask, deny | Staging and unstaging, always previewed and approved |
| `git.commit` | ask | ask, deny | Commits, always previewed and approved |
| `git.branches` | ask | ask, deny | Create and switch, always approved |
| `git.logLimit` | 20 | 1 - 200 | Commits listed by `/git log` |
| `git.statusMaxFiles` | 300 | 10 - 5000 | Files listed before the list is cut |
| `git.diffMaxLines` / `diffMaxFiles` / `diffMaxBytes` | 800 / 60 / 1000000 | bounded | Larger diffs are cut with a notice |
| `git.conflictMaxRegions` / `conflictPreviewLines` | 20 / 12 | bounded | Conflict inspection limits |
| `git.suggestCommitMessage` | true | true/false | Sends the staged diff to your provider |

Approval can never be switched off, and `approvalMode: read-only` always denies Git changes. Push, pull, force and history rewriting do not exist. See [GIT.md](GIT.md).

## Memory and sessions (Phase 9)

| Key | Default | Allowed | Notes |
| --- | --- | --- | --- |
| `memory.enabled` | false | true/false | Persistent memory is off until you enable it (`zg memory enable`) |
| `memory.projectMemory` | true | true/false | Project notes allowed (when memory is on) |
| `memory.globalPreferences` | true | true/false | Global preferences allowed (when memory is on) |
| `memory.autoSave` | false | true/false | Also add each finished session's summary to project memory |
| `memory.autoSummarize` | true | true/false | Reserved for memory summaries; session summaries use `sessions.autoSummarize` |
| `memory.excludeSensitiveData` | true | **true only** | Cannot be turned off |
| `memory.maxEntries` / `maxEntryChars` | 500 / 1000 | 10-2000 / 50-2000 | |
| `sessions.autoSave` | true | true/false | Save conversations locally as you chat; `false` saves nothing |
| `sessions.autoSummarize` | true | true/false | Summary at the end of a session (sent to your provider when one is connected) |
| `sessions.retentionDays` | 30 | 0-3650 | Older sessions are offered for deletion by `zg sessions cleanup`; 0 keeps them until you delete them |
| `sessions.confirmBeforeDelete` | true | true/false | Ask before deleting (a delete is always an explicit command) |
| `sessions.maxMessages` / `maxSessions` | 2000 / 200 | 10-20000 / 1-5000 | |

Invalid values are rejected with an explanation and the file is not changed. See [MEMORY.md](MEMORY.md), [SESSIONS.md](SESSIONS.md) and [PRIVACY.md](PRIVACY.md).

## MCP (Phase 10)

| Key | Default | Allowed | Notes |
| --- | --- | --- | --- |
| `mcp.enabled` | false | true/false | MCP is off until enabled; nothing is started or contacted while off |
| `mcp.connectTimeoutSeconds` | 30 | 1-300 | Connect + initialize |
| `mcp.requestTimeoutSeconds` | 60 | 1-3600 | Per request |
| `mcp.maxResultBytes` | 100000 | bounded | Tool results are truncated beyond this |
| `mcp.maxResourceBytes` | 1000000 | bounded | Resource reads larger than this are refused |
| `mcp.maxToolsPerServer` | 200 | bounded | Extra tools are ignored |
| `mcp.servers.<name>` | none | see [MCP.md](MCP.md) | Managed with `zg mcp add` / `zg integrations connect`; holds variable NAMES only, never values |

## Migration from version 1

A version 1 file (Phase 1/2) is read as version 2 **in memory**. Every setting is preserved, nothing is rewritten, and `zg` tells you so when chat starts. The file changes on disk only when you explicitly save a setting, at which point it is written as version 2. A file that is invalid, has an unknown version, or contains unknown keys (such as `apiKey`) is rejected with an explanation and is **never overwritten**; `zg provider use` refuses to run until it is fixed.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | Provider keys |
| `OLLAMA_API_KEY` | Optional key for an authenticated Ollama server |
| *your name* | Key for the custom endpoint (named in `customEndpoint.envVar`) |
| `ZG_ALLOW_INSECURE_HTTP=1` | Explicitly allow plain `http` to non-loopback hosts (trusted networks only) |
| `ZG_CONFIG_DIR` | Override the config directory |
| `ZG_ASCII=1`, `NO_COLOR`, `FORCE_COLOR` | Terminal appearance |

## Extensions (Phase 11)

| Key | Default | Meaning |
|---|---|---|
| `extensions.skills.enabled` | true | skills can be listed and activated |
| `extensions.skills.maxActive` | 5 | skills active at once |
| `extensions.skills.maxContextChars` | 24000 | size of the guidance added to requests |
| `extensions.plugins.enabled` | **false** | plugins can be enabled and run |
| `extensions.plugins.startTimeoutSeconds` | 10 | plugin start limit |
| `extensions.plugins.callTimeoutSeconds` | 30 | one plugin call limit |
| `extensions.plugins.maxResultBytes` | 100000 | result size cap |
| `extensions.agents.enabled` | true | custom agents can run |
| `extensions.agents.maxDelegationDepth` | 1 | 0 turns delegation off (max 3) |
| `extensions.agents.maxConcurrent` | 2 | open agent runs |
| `extensions.agents.timeoutSeconds` | 900 | one run limit |
| `extensions.agents.maxRuns` | 50 | runs remembered |

## Security (Phase 13)

| Key | Default | Meaning |
| --- | --- | --- |
| `security.mode` | `balanced` | `strict`, `balanced` or `custom` |
| `security.levels.<level>` | unset | custom mode only: `allow`, `ask` or `deny` for `read-only`, `analyze`, `modify`, `command`, `dependency`, `git`, `external`, `admin` (levels 3–8 cannot go below `ask`) |
| `security.audit.enabled` | true | write the audit log |
| `security.audit.retentionDays` | 90 | `zg security audit --prune` removes older records |
| `security.audit.maxBytes` | 20000000 | the log file rotates above this size |
| `security.allowSessionGrants` | true | allow "remember for this session" (never in strict mode) |
| `security.allowPersistentGrants` | **false** | allow saved, revocable approvals |
| `security.grantMinutes` | 60 | session approvals expire after this |

Protected paths, blocked programs and hosts, MCP per-server/per-tool rules and denied plugin capabilities live in `security.policy` (edit the config file) and in a project's `.zg/security.json`, which can only tighten. See [SECURITY-SYSTEM.md](SECURITY-SYSTEM.md).

## Advanced coding (Phase 12)

| Key | Default | Meaning |
| --- | --- | --- |
| `advanced.indexing.enabled` | **false** | save the code index (otherwise commands use a temporary in-memory one) |
| `advanced.indexing.maxFiles` | 20000 | files indexed at most |
| `advanced.indexing.maxFileBytes` | 1000000 | larger files are skipped |
| `advanced.indexing.contextChars` | 12000 | text retrieved for a provider request |
| `advanced.lsp.enabled` | **false** | allow starting language servers you installed |
| `advanced.lsp.startTimeoutSeconds` | 20 | server start limit |
| `advanced.lsp.requestTimeoutSeconds` | 15 | one server request limit |
| `advanced.lsp.servers` | `{}` | your own server per language: `zg lsp configure <language> <command> [args…]` |

Ignore rules come from `.gitignore` and `filesystem.ignoredDirs` / `ignoredPatterns`. See [ADVANCED-CODING.md](ADVANCED-CODING.md).
