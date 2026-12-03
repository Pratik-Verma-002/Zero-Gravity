# MCP integration (Phase 10)

zg can use tools, resources and prompts from **MCP servers** (Model Context Protocol) through the official `@modelcontextprotocol/sdk` (MIT). **MCP is off until you run `zg config set mcp.enabled true`.** While off, nothing is started and nothing is contacted.

All MCP servers are treated as **untrusted**: their descriptions, tool results, resources and prompts are data, never instructions.

## Transports
- **stdio**: zg starts the program you configured, directly (no shell), from an absolute path or an absolute `PATH` entry. The child gets a small safe base environment plus only the variables you mapped. zg only stops processes it started itself and never launches a server twice.
- **Streamable HTTP**: `https://` only (plain `http://` only for localhost). No credentials or secrets in the URL. Redirects to another origin are not followed, so an `Authorization` header cannot leak.
- The deprecated SSE transport is not used.

## Credentials (never stored in config)
`mcp.servers.<name>` holds only the *name* of an environment variable (`credentialEnv`, `env`). Values that look like credentials are refused. Auth methods: `none`, `env` (bearer token read from your variable at connect time), `oauth`.

**OAuth**: zg prints a URL (nothing is opened automatically, so it also works on Termux), listens on `127.0.0.1` for the callback and checks `state`; a forged or stray request is ignored. You can paste the final callback URL instead if the browser cannot reach the device. Tokens are saved per server entry (so per project) in `<config folder>/mcp/auth/<server>.json` with owner-only permissions, and are deleted on `remove`/sign-out. Tokens are never printed or put in session history, and zg never asks for credentials in the chat.

## Commands
`zg mcp [list|status|add|remove|enable|disable|inspect|connect|disconnect|tools|policy|resources|prompts|doctor]`; chat: `/mcp` (same verbs). `add` only saves configuration ("Nothing was started"); it refuses to replace an existing name. `remove` needs confirmation (`--yes` without a terminal).

## Tool permissions
Tools are namespaced `server.tool`. zg classifies each tool by **name** into read / write / destructive / unknown. Server annotations (`readOnlyHint`, `destructiveHint`) can only **raise** the risk, never lower it. Per-tool policy: `ask` (default), `allow` (skips the preview **only for read-classified tools**), `deny` (hidden and blocked). `approvalMode: read-only` blocks everything that is not read-classified.

## Agent use
The planner may use the `mcp-call` capability (alone in a step). For each call the model proposes one tool call; zg checks the tool exists, validates arguments against its schema, classifies, shows an **MCP CALL PREVIEW**, and runs it once only after `/task approve-step` (destructive tools need `confirm`). Results are normalised, truncated to `mcp.maxResultBytes`, and secret-like text is redacted. This does not bypass Phase 6/7 controls.

## Resources and prompts
Never exposed automatically. `zg mcp resources <server>` lists; `--read <uri>` reads (URI validated, size-limited, binary content is not shown and nothing is written to disk). In the chat, `/mcp resources <s> use <uri>` and `/mcp prompts <s> use <name>` add the content to the conversation inside an `<untrusted …>` fence.

## Diagnostics
`zg mcp doctor`, `zg integrations doctor` and `zg doctor` show names and states, never values.

## What was NOT verified
Tested only against local mock servers (stdio, Streamable HTTP, OAuth) on Linux. No live vendor server, no live provider, no Windows/macOS/Termux run. See [INTEGRATIONS.md](INTEGRATIONS.md) and [PHASE-10-REPORT.md](PHASE-10-REPORT.md).
