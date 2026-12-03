# Troubleshooting

Start with `zg doctor` and `zg auth status`. Neither contacts a provider or prints a key.

**"No AI provider is connected"**: choose one with `zg provider use <id>` (or `/provider <id>` in chat).

**"API key missing" / "No API key was found"**: set the variable named in the message (see [PROVIDERS.md](PROVIDERS.md#setting-your-api-key)), then start a new `zg`. Variables set in one terminal are not visible in another. On Windows, `setx` only affects windows opened afterwards.

**"contains characters that are not valid in an API key"**: the value has quotes, spaces or a line break. In CMD do not use quotes with `set`. Re-copy the key.

**Authentication failed**: the key is wrong, revoked, or for a different provider. Check `zg auth status` shows the variable you expect and that you did not paste a key from another service.

**Permission denied (403)**: the key is valid but your account cannot use that model or API.

**Rate limit or quota**: zg retries up to `network.retry.maxAttempts` times (honouring `Retry-After`), then shows the error. Wait, and check your plan and billing.

**Model not found**: `zg models <provider> --live` or `/models`, then `zg provider use <provider> --model <id>` or `/model <id>`. The bundled lists are static and unverified.

**Could not reach the provider / DNS / timeout**: check your connection, VPN and proxy. For a custom endpoint check the URL.

**Ollama: "Could not connect to the local server"**: start Ollama (`ollama serve` or the app). Install it yourself from ollama.com if needed. Check `zg config get ollamaEndpoint`. zg never installs Ollama or downloads models; use `ollama pull <name>`.

**Ollama: model not installed**: `ollama list`, then `ollama pull <name>` yourself.

**Custom endpoint: "endpoint tried to redirect"**: use the final URL (often `https://` instead of `http://`, or without a trailing path change). Redirects are refused on purpose so keys are never forwarded.

**Custom endpoint: "not fully compatible" / 404 on chat**: the server must implement `POST <url>/chat/completions`. Make sure the URL includes any `/v1` prefix.

**"remote endpoints must use https://"**: use HTTPS. For a trusted LAN server you may set `ZG_ALLOW_INSECURE_HTTP=1` (your key would travel unencrypted).

**"too long for this model's context window"**: nothing was removed. `/clear`, or choose a larger-context model.

**The response was cut off**: the stream ended before completion. The partial text was not saved. Resend your message.

**Garbled symbols**: `ZG_ASCII=1 zg`. **No colour**: `NO_COLOR` is honoured; `FORCE_COLOR=1` forces it.

**Config problems**: `zg config path`, fix the file, or `zg init --force` to reset. A broken file is never overwritten automatically.

**"No data was received from the provider for Ns"**: nothing arrived within `network.requestTimeoutSeconds`. Slow or local models (Ollama loading a model) may need more: `zg config set network.requestTimeoutSeconds 300`.

**"Retrying in Ns (attempt x of y)"**: a temporary failure (rate limit, overloaded service, network). Ctrl+C cancels. Turn retries off with `zg config set network.retry.maxAttempts 1`.

**"The response was cut off and is incomplete"**: the connection dropped mid-reply. The partial text is not saved; resend your message (up arrow). zg does not retry once text has appeared, to avoid duplicated output.

**"This request is estimated at about N tokens, more than ... available. It was not sent."**: your conversation exceeds `context.windowSize` minus `context.replyReserve`. Use `/context`, then `/compact` (preview, then `/compact ai` or `/compact excerpt`), `/clear`, or raise `context.windowSize` if your model has a larger window. The estimate is approximate; see [CONTEXT.md](CONTEXT.md).

**Warning "about N% of the usable context window"**: informational. Nothing is removed unless you run `/compact`.

**`/compact ai` fails**: nothing was changed. Check `/connect`; or use `/compact excerpt`, which needs no AI.

**Output wraps oddly after resizing the window**: wrapping follows the current width from the next word on; text already printed is not reflowed.

**Colours or symbols look wrong**: set `zg config set theme mono`; ASCII symbols are used automatically when Unicode is unavailable.

## File system (Phase 6)

See the table in [FILESYSTEM.md](FILESYSTEM.md#troubleshooting): no workspace, home folder refused, protected files, stale files, restore conflicts.

## Git (Phase 8)

See the table in [GIT.md](GIT.md#troubleshooting): Git missing or too old, not a repository, dubious ownership, identity, stale previews, dirty-tree switches.

## Memory and sessions (Phase 9)

See the table in [PRIVACY.md](PRIVACY.md#troubleshooting): memory off, secrets refused, wrong project, newer file format, set-aside damaged files, unwritable data folder, `--yes` without a terminal.

## MCP and integrations (Phase 10)

| Message | Meaning / fix |
| --- | --- |
| "MCP is turned off" | `zg config set mcp.enabled true` |
| "added but NOT connected" | Saved, but auth or initialize failed; read the reason, fix, then `zg mcp connect <server>` |
| "The environment variable X is not set" | `export X=...` in your shell; zg never stores the value |
| "command not found" | Use an absolute path, or install it (Termux: `pkg install nodejs`) |
| "state check failed" | A sign-in answer did not match the request and was ignored; run connect again |
| Vercel/Netlify refuse | Those services limit which clients may connect; zg may be refused (not a zg bug) |
| Tool "blocked" | Policy is `deny`, approval mode is read-only, or the tool is not read-classified |

`zg mcp doctor`, `zg integrations doctor` and `zg doctor` print names and states, never values.

## Agent tasks (Phase 5)

**"No AI provider is connected ... Nothing was simulated"**: `/task new` needs a configured provider. Use `/provider`.

**A command step or `/exec` command is refused or blocked**: see [EXECUTION.md](EXECUTION.md#troubleshooting). **A file step is blocked**: no workspace, read-only approval mode, or `filesystem.permissions.*` is `deny`; see [FILESYSTEM.md](FILESYSTEM.md#troubleshooting).

**"No valid plan"**: the model returned plans that failed validation, even after correction. Rephrase the request, raise `agent.maxPlanRepairs`, or try another model.

**"Task T1 is still failed" when starting a new task**: finish or cancel the old one first (`/task cancel`).

**"Retry needs confirmation"**: use `/task retry confirm`.

**Typed commands seem to wait during a step**: commands run one at a time. Press Ctrl+C to pause the running step.

## Skills, plugins and agents

See the troubleshooting list in [EXTENSIONS.md](EXTENSIONS.md): plugins turned off, changed plugin files, blocked skills, agent provider not ready, conflicting agent runs, and broken extension files (`zg doctor`, `zg skills list`, `zg agents list`).

## Advanced coding

**"No index yet" / "Not saved: indexing is off"**: indexing is optional. `zg config set advanced.indexing.enabled true`, then `zg index`. Other commands work without it (slower on big projects).

**Results look incomplete or wrong**: zg uses text patterns, not a compiler. Dynamic, generated or macro-heavy code is not understood. Check `zg index --status` for skipped files and the file limit; use a language server (`zg lsp status`) for semantic answers.

**"No language server was found"**: install one yourself (the command is printed) or set your own with `zg lsp configure <language> <command>`, then `zg config set advanced.lsp.enabled true`. zg never installs servers. Results are labelled "textual" until one works.

**A server times out or stops**: raise `advanced.lsp.requestTimeoutSeconds`; zg falls back to the index and says why.

**Rename preview is "TEXTUAL"**: no language server answered; every code mention of the exact name is listed. Read the diff; narrow the rename if it spans more than 20 files.

**"is no longer pending" / change refused as stale**: a file changed after the preview, or the session restarted. Run the command again.

**`zg debug` finds nothing**: pipe the full output of the failing command (`cmd 2>&1 | zg debug`), including the first error.

**`zg review` says Git is not available**: use `zg review <files…>`, or run inside a Git repository.

## Security

**"Security: ... is protected"**: the target is a secret file, `.git`, `.zg`, `node_modules`, or matches a protected pattern (`zg security protected-paths`). These are never written; no setting changes that. Edit the file yourself.

**"Security: ... turned off in strict mode"**: strict mode keeps dependency changes and external services off. Use `zg config set security.mode balanced`, or `custom`.

**"... needs your approval"**: the operation did not come through an approval step. Use the normal approval (`/apply`, command approval, `/task approve-step`).

**"privilege escalation"**: an agent asked for a level its task was not given. Pick an agent with the needed permission, or do the step yourself.

**Everything suddenly asks for approval every time**: text from a tool or plugin looked like instructions to the AI, which raises caution for the rest of the session. Start a new chat to clear it, and check the source with `zg security audit`.

**Project policy ignored**: `zg security status` shows why (invalid JSON, over 64 KB, or a setting that would loosen a protection).

**Audit log not writable / integrity problem**: `zg security doctor`. On POSIX run the `chmod` it suggests. A broken chain means the file was edited; export what you need first (`zg security audit --export json`).
