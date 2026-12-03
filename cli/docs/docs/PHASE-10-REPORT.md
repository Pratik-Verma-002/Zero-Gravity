# Phase 10 report: MCP integration

Status: implemented, awaiting your review. Phase 11 (Skills, plugins and custom agents) has **not** been started.

## 1. Summary
Official-SDK MCP client (stdio + Streamable HTTP), validated config with env-var names only, OAuth with loopback callback and state check, per-tool policy and approval, agent `mcp-call` capability, resources/prompts as untrusted data, an 18-entry honest integrations catalog, `zg mcp` / `zg integrations` / `/mcp` / `/integrations`, and diagnostics.

## 2. New files (cli/)
`src/mcp/` (errors, types, config, permissions, transport, client, manager, tool-adapter, auth, resource-manager, prompt-manager, discovery, registry, service, format, index), `src/mcp/catalog/` (types, validation, search, catalog-manager, index, integrations/{source-control,cloud,data,dev,productivity,index}), `src/agent/execution/{mcp-proposer,mcp-gateway}.ts`, `src/ui/mcp-renderer.ts`, `src/chat/mcp-commands.ts`, `src/cli/mcp-context.ts`, `src/cli/commands/{mcp,integrations}.ts`. Tests: `mcp-core`, `mcp-manager`, `mcp-http`, `mcp-agent`, `mcp-chat`, `mcp-cli`, fixtures `mock-mcp-server.mjs`, `helpers/mcp-fixtures.ts`. Docs: `MCP.md`, `INTEGRATIONS.md`, this report.

## 3. Existing files modified
Config schema/keys; agent layer (`agent-types`, `tool-gateway`, `agent-state/events`, `execution-result`, `progress-reporter`, `composite-gateway`, `step-runner`, `permission-gate`, `agent-controller`, `execution-engine`, `task-summary`, `plan-validator`, `plan-prompts`, `chat/agent-commands`, `ui/agent-renderer`); `chat/slash-commands`, `chat/chat-loop`; `cli/program`, `cli/commands/chat`, `cli/commands/doctor`; `package.json` (+ `@modelcontextprotocol/sdk ^1.32.2`); `tests/portability`, `tests/helpers/harness`; docs README, ARCHITECTURE, CONFIGURATION, PLATFORM-SUPPORT, TROUBLESHOOTING; website roadmap/features/docs/badge (Phase 9 completed, Phase 10 in progress, Phase 11 renamed).

## 4. CLI commands
`zg mcp [list|status|add|remove|enable|disable|inspect|connect|disconnect|tools|policy|resources|prompts|doctor]`; `zg integrations [list|browse|search|categories|inspect|connect|connected|status|disconnect|remove|refresh|doctor]`. (`policy` is an addition.)

## 5. Slash commands
`/mcp` (+ list, add, remove, enable, disable, inspect, connect, disconnect, tools, policy, resources, prompts, doctor) and `/integrations`.

## 6. Architecture
See ARCHITECTURE.md "MCP layer". Only `src/mcp/` imports the SDK; the agent talks to `McpManager` through `McpToolGateway`.

## 7. Security
Servers untrusted; env-var names only; secret-like values refused; owner-only token store; state-checked OAuth; same-origin redirects; argv spawn without shell; own processes only; no duplicate launches; risk by name (annotations only raise); read-only mode blocks non-read tools; destructive calls need explicit confirm; results redacted and size-limited; resources/prompts fenced and never auto-exposed; nothing written to disk.

## 8. Test results
**1062 / 1062 passing** (975 earlier + 87 new: 28 core, 15 manager, 10 HTTP/OAuth, 14 agent, 7 chat, 12 CLI, 1 portability). Run with the node:test shim for vitest, not real vitest. Mutation checks (OAuth state validation, redirect policy, approval/preview in the gateway, annotation can't lower risk, child-env isolation) each made tests fail and were reverted. A bundle built with esbuild (SDK external) runs `zg integrations list` and `zg mcp --help`.

## 9. Build results
`tsc --noEmit` clean except the two pre-existing notices (tsup, vitest/config not installed). **Not run:** real vitest, ESLint, tsup build, Next.js build, lockfile update (`package-lock.json` not regenerated: no network), live providers.

## 10. Catalog verification (checked 2026-11-28 from vendor docs)
| Service | Status | Confirmed | NOT confirmed |
| --- | --- | --- | --- |
| GitHub | verified | remote URL, PAT header, official publisher | OAuth for third-party clients, remote read-only switch |
| Firebase | verified | command/args, auth model, `--dir`/`--only`, feature groups | exact tool names |
| Supabase | verified | URL, `read_only`/`project_ref`/`features`, OAuth DCR, PAT header | DCR accepting zg's loopback redirect |
| Vercel | restricted | URL, OAuth, client restriction | whether Vercel accepts zg; tool list |

The other 14 entries are in INTEGRATIONS.md; AWS and Bitbucket are details-unverified, PostgreSQL/MySQL/SQLite community-dependent, Slack/Google Drive/Netlify/Vercel restricted.

## 11. Known limitations
Never run against a live vendor server or live OAuth provider (Supabase/GitLab/Sentry/Linear DCR behaviour unconfirmed); catalog data can go stale (`zg integrations refresh <name>` reconnects and re-reads that server's tool list; it does not re-check the vendor's docs); no sampling/roots/elicitation support; no auto-reconnect; tool names classified heuristically (unknown means ask); stdio needs the program installed; token store is not encrypted (owner-only file); the SDK adds dependencies to the install.

## 12. Previous phases
All 975 earlier tests pass; two intentional edits in `portability.test.ts` (dependency list now includes the SDK) and `helpers/harness.ts` (`mcp` option).

## Platforms
Real runs: Linux only. Windows, macOS, Termux are simulated in unit tests; not run.
