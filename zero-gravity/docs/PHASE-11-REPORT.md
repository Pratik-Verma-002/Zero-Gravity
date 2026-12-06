# Phase 11 report: Skills, plugins and custom agents

Status: implemented, awaiting review. Phase 12 has NOT been started.

## 1. Implementation summary
Three extension systems behind one `ExtensionService` (`cli/src/extensions/`), wired into the CLI (`zg skills|plugins|agents`), the chat (`/skills /plugins /plugin /agents /agent`), `zg doctor`, configuration (`extensions.*`), the agent engine, the MCP tool gateway (generalised into a `ToolSource` abstraction), providers (per-agent provider selection) and sessions/memory (project-scoped storage).

## 2. New files
`cli/src/extensions/` (42 files: errors, yaml-lite, layout, types, safe-fs, state, fence, guided-backend, service, index; `skills/`, `plugins/`, `agents/`), `cli/src/agent/execution/tool-source.ts`, `cli/src/chat/ext-commands.ts`, `cli/src/cli/ext-context.ts`, `cli/src/cli/commands/{skills,plugins,agents}.ts`, tests `ext-skills`, `ext-plugins`, `ext-agents`, `ext-chat-cli` and `helpers/ext-fixtures.ts`, docs `SKILLS`, `PLUGINS`, `PLUGIN-SECURITY`, `CUSTOM-AGENTS`, `EXTENSIONS`, this report.

## 3. Modified files
`config/schema.ts`, `config/keys.ts`, `agent/execution/mcp-gateway.ts` (sources, tool filter), `chat/chat-loop.ts`, `chat/slash-commands.ts`, `cli/program.ts`, `cli/commands/chat.ts`, `cli/commands/doctor.ts`, `tests/portability.test.ts`, `tests/helpers/harness.ts`, README, ARCHITECTURE, CONFIGURATION, PLATFORM-SUPPORT, TROUBLESHOOTING, website `roadmap`, `features`, `docs`, home and roadmap pages.

## 4. Skill architecture
Manifest (strict schema v1, `skill.yaml|yml|json`) + Markdown instructions; scopes builtin < plugin < user < project < workspace with shadowing reported; same-scope duplicates refused; dependency, range and cycle checks; platform and capability notes; explicit activation (never automatic, reason shown, dependencies pulled in visibly, limits); guidance fenced as untrusted and appended to the first system message of every provider call; install from local folder/archive with plan + approval, atomic write, backup, no script execution, zip-slip/link/size checks; repository skills disabled until enabled.

## 5. Plugin architecture
Strict manifest, registry with install fingerprint, lifecycle (discover, validate, install-disabled, enable with trust statement, load on first use, activate, disable, update-stays-disabled, remove, failure state without auto-restart), isolated child process (argument-list spawn, minimal env, `--permission` with read access to the plugin folder and host only, timeouts, size limits, cancellation), JSON-lines host protocol, declared-only commands/tools, `project-read` through zg's protected file reader, audit log, config options (secrets refused). Plugin tools use the MCP approval pipeline.

## 6. Built-in skills and agents
Skills: General Coding, TypeScript, JavaScript, Python, Node.js, React, Next.js, Android, Kotlin, Git Workflow, Code Review, Debugging, Testing, Documentation. Agents: General Coding, Frontend, Backend, Android, Code Reviewer (read-only), Debugging, Testing, Documentation. All are configuration/text, user-disableable and customisable; none claims tools it lacks.

## 7. CLI commands
`zg skills [list|search|show|install|update|remove|enable|disable|validate|customize]`, `zg plugins [list|install|update|remove|enable|disable|inspect|validate|doctor|run|restart|config]`, `zg agents [list|create|show|edit|customize|run|enable|disable|remove|doctor]`; interactive confirmation or `--yes`; without a terminal destructive/approval steps need `--yes`.

## 8. Slash commands
`/skills [list|show|activate|deactivate|recommend]`, `/plugins [list|inspect|enable|disable|commands]`, `/plugin <id> <cmd>`, `/agents`, `/agent [use|create|run|status|approve|approve-step|skip-step|reject|stop|result|share|team]`. Existing commands unchanged (full prior suite passes).

## 9. Security measures
Skills = untrusted fenced text; plugins = untrusted code in a separate process with minimal env and Node permission model (verified: file read outside the folder, writes and process spawn denied); trust statement and approval before enabling; no install scripts; archive traversal protection; fingerprint check; audit log with redaction; no credentials in manifests/options (refused); agents cannot self-grant (`RestrictedGateway` only removes capabilities; verified by mutation test); plugin and MCP tools always need per-call approval; read-only mode honoured; repository-supplied skills/agents disabled by default.

## 10. Multi-agent capabilities
Specialist runs with own task ids, planning then approval, per-agent provider (refused if not ready, no silent fallback), depth (default 1), concurrency (2) and time (900 s) limits, cancellation (single/all), conflict guard for overlapping edit claims, `/agent team` proposal -> user review -> start, held assignments, results shared only as untrusted data on request.

## 11. Platform compatibility results
Run: Linux (Node 22.23) only. Layout logic unit-tested with simulated Termux, Windows and macOS paths. NOT run: real Windows, macOS or Termux devices.

## 12. Tests
110 new tests (skills 30, plugins 29, agents 33, CLI/chat/layout 17, plus portability and harness changes). Full suite **1172 passed, 0 failed** (`node --import tsx --test`, with the local vitest-compatible shim). Mutation checks (each caught by a test): removing the RestrictedGateway refusal, the conflict check, the depth limit, the plugin trust approval, the skill install approval, the integrity check and the project-read gate.

## 13. Build
`tsc --noEmit` clean (apart from the two known missing-dev-dependency notices for tsup/vitest). An esbuild bundle (`--packages=external`) ran `zg --help`, `zg skills list`, `zg agents list`, `zg plugins doctor` and a refused remote install correctly. The real `tsup` build, real `vitest`, ESLint and the Next.js build were NOT run (no network/dev dependencies here); website TypeScript files were only syntax-checked.

## 14. Final validation list
tsc ✔, skills/plugin/agent/integration tests ✔, full suite ✔, bundle + CLI help ✔, skill install/activation ✔, plugin lifecycle ✔, agent creation/execution ✔, delegation/cancellation ✔, permission enforcement ✔, MCP/tool integration (via tool filter and ToolSource) ✔, Termux layout (simulated) ✔, previous phases ✔. Not run: tsup, vitest, ESLint, Next build, live providers, real Termux/Windows/macOS.

## 15. Known limitations (honest)
- Plugin network access cannot be restricted (disclosed in the trust statement); without the Node.js permission model isolation is process-only.
- No remote install, marketplace, signing or verified publisher metadata: local folders/archives only (remote sources are refused).
- Plugins can add commands and tools (plus skills and agents), not provider adapters, UI, events or workflows; plugins are global (not per project).
- Specialists cannot start further delegations themselves; the depth limit is enforced in code for any caller.
- `/agent use` guides the conversation but does not switch the provider; specialist runs use the agent's provider.
- From the CLI `zg agents run` gives the agent no file/command tools (use chat `/agent run` for tool-enabled runs).
- The conflict guard covers specialist runs, not the main conversation's own edits.
- Repository skills/agents stay disabled until enabled, by design.
- Storage uses `agents/custom` for user agents (not a separate `built-in` folder; built-ins are inside zg).
