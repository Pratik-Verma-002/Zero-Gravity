# Security and permission system (Phase 13)

This document describes what zg's central security layer does, how to configure it, and, just as important, what it does **not** do. For reporting vulnerabilities see [../SECURITY.md](../SECURITY.md).

> **Honest summary.** Phase 13 adds one engine that every file change, command, Git change and external tool call passes through, plus an audit log, network checks, a prompt-injection tripwire and wider secret redaction. It adds checks **on top of** the earlier approval steps; it does not replace them. It is **not a sandbox**: commands you approve run with your user's rights. The injection scanner and the secret redaction are pattern heuristics and will miss things. There has been **no independent security audit or penetration test**. Everything was tested on Linux with automated tests only.

## Architecture

```
file change ─┐                       ┌─ mandatory protections (code; no setting can switch them off)
command ─────┤                       ├─ project policy (.zg/security.json; can only tighten)
git change ──┼─►  SecurityEngine  ───┤─ mode + per-level effect (strict / balanced / custom)
MCP / plugin ┤    authorize()        ├─ risk, taint (suspicious untrusted text), actor and task ceiling
agent task ──┘         │              └─ remembered approvals (exact match only)
                       ▼
                 audit log (hash-chained, redacted)
```

`cli/src/security/` holds the engine (`engine.ts`), settings and modes (`policy.ts`), remembered approvals (`grants.ts`), the approval model (`approval.ts`), the audit log (`audit.ts`), network checks (`network.ts`), the injection tripwire (`injection.ts`), the agent task context (`context.ts`), request builders (`guards.ts`) and reports for the CLI and chat (`report.ts`).

Where the engine is called (one hook each, checked by `tests/portability.test.ts`):

| Operation | Hook | Level |
| --- | --- | --- |
| Apply / restore file changes | `FilesystemManager.apply`, `restore`; model reads in `readForModel` | 2 (read), 3 |
| Run a command | `CommandEngine.execute` (right before the process starts) | 4, or 5 for package install/remove/update |
| Git change | `GitManager.apply` | 6 |
| External tool call (MCP and plugins) | `McpToolGateway` (single call point) | 7 |
| Agent steps | `RestrictedGateway` wraps every step in a task with a ceiling | all |

The engine can only make things **stricter**. The Phase 5–11 checks (diff review, exact command preview, fingerprint re-check, Git previews, per-call tool approval, one-time approval tokens) still run; a level set to "allow" only means this layer adds no extra question.

## Permission levels

| # | Level | Covers |
| --- | --- | --- |
| 1 | read-only | read files and project structure |
| 2 | analyze | read and analyze code |
| 3 | modify | create, edit, move, delete files (always with approval) |
| 4 | command | run commands |
| 5 | dependency | install, update, remove dependencies |
| 6 | git | change the repository |
| 7 | external | MCP servers, plugins, network |
| 8 | admin | change security settings, grants, protected paths, audit data |

Levels are independent: allowing one never allows another, and nothing escalates automatically. Level 8 can only be requested by **you**; the AI, agents, plugins and skills are always refused. Command level 5 is chosen by looking at the program and verb (`npm install`, `pip install`, `cargo add`, …) or, for shell lines, a pattern; it is a heuristic, so an unusual package manager may be classified as level 4 (still needs approval).

## Modes

| Mode | 1, 2 | 3 | 4 | 5 | 6 | 7 | 8 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| strict | allow | ask | ask | **deny** | ask | **deny** | ask |
| balanced (default) | allow | ask | ask | ask | ask | ask | ask |
| custom | yours | ≥ ask | ≥ ask | ≥ ask | ≥ ask | ≥ ask | ≥ ask |

In custom mode a level can be set to `deny` or `ask`; `allow` is accepted for levels 1 and 2 only. For levels 3–8 an `allow` is raised to `ask` and `zg security status` says so. Strict mode never offers "remember". There is no mode that turns protections off. Change modes with `zg config set security.mode strict|balanced|custom` and `zg config set security.levels.<level> allow|ask|deny` (custom only).

## Mandatory protections

These are code, not settings. A grant, a mode or a project file cannot change them:

- **Secret files** (`.env`, `.env.*` except `.example`/`.sample`/`.template`, `*.pem`, `*.key`, SSH keys, `.npmrc`, `.netrc`, cloud credential folders, service-account keys, …): never written; never read by the AI, agents, plugins or skills.
- **`.git/`, `.zg/` and `node_modules/`**: never written. (`.zg/security.json` is the project policy; only you may edit it.)
- **Project boundary**: anything outside the project folder is refused (symbolic links are resolved first, by the Phase 6 path validator).
- **Blocked commands** (Phase 7 risk rules, shown as "critical").
- **Network**: see below.
- **Agents cannot escalate**: inside an agent task every request is the agent's and is limited to the levels its capabilities need; a nested task can only narrow that.

Added by you: `security.policy.protectedPaths` (global config) and `protectedPaths` in `.zg/security.json` (patterns such as `secrets/**`, `*.sqlite`). They block writes and AI reads. `zg security protected-paths` lists everything.

## Project policy (`.zg/security.json`)

```json
{
  "protectedPaths": ["migrations/**", "*.sqlite"],
  "blockedPrograms": ["curl"],
  "network": { "blockedHosts": ["*.tracker.example"] },
  "mcp": { "servers": { "github": { "effect": "ask", "tools": { "delete_repo": "deny" } } } },
  "plugins": { "denyCapabilities": ["network"] }
}
```

A project can only **add** restrictions. `allowedHosts`, an `allow` effect for a server or tool, and unknown keys are ignored (the former two are listed by `zg security status`; an invalid or oversized file is ignored with a warning, never treated as "allow everything"). The same fields exist in the global config under `security.policy`.

## Approval workflow

When something needs approval the approval view shows: the operation, the resource, the target, the **exact command or URL**, the permission level, the risk, the reason and the consequences, plus warnings (outside the project, secrets, suspicious context). Choices: approve once, deny, cancel, ask a question first, and — only where allowed — remember for this session (or saved). An answer that is not clearly one of the offered choices approves nothing. Approvals are bound to the exact operation, target and command: approving `npm test` never authorizes `npm publish`, and approving one file never covers another.

**Never rememberable:** high-risk or destructive operations, sensitive targets, outside-project targets, level 8, anything while suspicious untrusted text is in the conversation, and anything in strict mode. Session approvals expire (`security.grantMinutes`, default 60) and live in memory. Saved approvals are off by default (`security.allowPersistentGrants`), are stored in an owner-only file, are listed by `zg security grants` and revoked by `zg security revoke <id|all>` (or `/security revoke`).

> **Limitation.** The engine and the approval view implement "remember", but the existing Phase 5–11 approval prompts (`/apply`, command approval, `/task approve-step`) do not offer it yet, so in practice every approval is still one operation at a time. The remember path is covered by tests, not by an interactive prompt.

## Prompt-injection caution

Text from project files, tool and plugin output, web pages and terminal output is untrusted data. Tool and plugin output is labelled "untrusted output" and scanned for wording that looks like orders to the AI (override attempts, fake boundary tags, "disable the approval", "don't tell the user", pipe-to-shell, "send the .env", hidden Unicode controls). A hit adds a visible notice and sets a session-wide **caution**: from then on every change needs approval each time and cannot be remembered. The audit log records the rule names, not the text. This is a tripwire: attackers can phrase things the patterns miss, so **injection cannot be eliminated**. What actually protects you is that permission checks never depend on what the AI says, and every change still needs your approval of the exact operation. Today the scan runs on external tool and plugin output (the content most likely to carry an attack); file contents and command output are not scanned.

## Network and external resources

`validateUrl` / `checkResolved` / `validateRedirect` (`security/network.ts`) allow only `http`/`https`; refuse credentials in URLs; refuse loopback, private (RFC 1918, CGNAT, unique-local), link-local, reserved and **cloud-metadata** addresses (including decimal/hex/octal spellings, IPv4-mapped IPv6, NAT64 and 6to4 forms, and names such as `localhost`, `*.local`, `*.internal`, single-label names); require https for remote hosts; and re-check every redirect (no https→http, at most 5). Local endpoints you configured yourself (for example Ollama) are allowed with `allowLocal`; metadata addresses never are. A host *name* can still resolve to a private address, so callers must pass the resolved addresses to `checkResolved`; DNS rebinding between that check and the connection is **not** prevented.

> **Limitation.** The engine denies network requests that fail these checks, and the validators are tested, but the provider and MCP-over-HTTP clients from earlier phases keep their own endpoint checks (Phase 3/10: https required, redirects not followed, credentials in headers only). They are not yet routed through `validateUrl`, and the engine does not yet see them.

## Audit log

`<zg data folder>/security/audit.jsonl`, owner-only where the OS supports it. One record per decision and outcome: time, operation, level, resource, target, deciding rule, actor, executing component, session, task, result (`denied`, `needs-approval`, `approved`, `allowed`, `completed`, `failed`, `info`). Commands are recorded with their redacted text. Plain allowed reads are not recorded (they would drown out everything else); every refusal, approval, change and outcome is.

Inspect: `zg security audit [--limit n] [--status s]`, `/security audit`. Export: `zg security audit --export json|csv` (CSV neutralizes spreadsheet formulas). Retention: `security.audit.retentionDays` (default 90) with `zg security audit --prune`; the file rotates at `security.audit.maxBytes`. Plugins, skills and agents never receive the writer.

**Tamper-evident, not tamper-proof.** Each record contains a hash of the previous one, so edits and deletions in the middle are detected by `zg security audit` / `zg security doctor`. Someone who owns the file can still delete it or cut its end, or rebuild the whole chain. A write failure never blocks an operation; it is reported and records are kept in memory for the session.

## Secrets and credentials

- API keys come from **environment variables or the OS key store** (`zg auth set`), are never written to config, sessions, memory or the audit log, and are removed from the environment passed to commands.
- Redaction (output, errors, audit, command history) covers common key formats, bearer tokens, PEM private keys, JWTs, `scheme://user:password@host` and `password=…`-style assignments. It is pattern-based: an unrecognized format is **not** hidden.
- **Keys: environment variable first, then the OS key store.** `zg auth set` saves a key (after checking it) in the macOS Keychain, Linux Secret Service or Windows DPAPI; zg has no vault of its own and never writes a key to a project file. Saved keys are never passed to child processes. Where no store exists (Termux) use environment variables. If a key leaks, revoke it at the provider, then `zg auth remove <provider>`.
- `zg security secrets` shows which provider key variables are set (names only) and scans the project for secret-type files and secret-looking values (file and line only; secret-type files are never opened) and warns when `.gitignore` does not list `.env`.

## Plugins, skills and agents

Plugins and MCP servers are external code/services: their tools pass through level 7 with per-server and per-tool policy and a visible destination; their output is untrusted. Plugin isolation is unchanged from Phase 11 (separate process; Node.js permission model where available; **network cannot be restricted**). Skills are text and cannot change policy. Agents run inside a task ceiling, are never the "user" for the engine, cannot do level 8, and cannot approve their own operations (approval tokens are created only by user-typed commands). Delegation depth, concurrency and conflict rules are those of Phase 11.

## Commands

`zg security` (= `status`), `permissions`, `policies`, `protected-paths`, `grants`, `revoke <id|all>`, `audit [--export json|csv] [--prune]`, `secrets`, `doctor`, `reset [--yes]`. In the chat: `/security [status|permissions|grants|revoke|audit|policies|protected-paths|secrets|help]`. `reset` restores the default settings (balanced) and revokes remembered approvals; the audit log is kept. Mode and level changes are made with `zg config set` (outside the AI's reach).

## Platform notes

Linux was tested. Paths use `/` internally and Windows spellings are normalized by the Phase 6 validator (unit-tested as strings). File-mode checks (`0600`) apply on Linux, macOS and Termux; **Windows uses ACLs, which zg does not inspect**, and `zg security doctor` says so instead of reporting success. Nothing here needs native modules. Not run on real Windows, macOS or Termux devices.

## Known limitations and remaining risks

- Not a sandbox; approved commands run with your rights. No independent audit or penetration test.
- Injection scanner and secret redaction are heuristics; scanning covers tool/plugin output only.
- "Remember for this session" is not offered by the existing approval prompts yet (see above).
- Provider and MCP HTTP endpoints are not routed through the new URL validator; DNS rebinding is not prevented.
- No vault of zg's own (OS key store only). Audit chain is tamper-evident only.
- Dependency-level classification of commands is heuristic.
- A broken audit write never blocks an operation (availability over completeness).
