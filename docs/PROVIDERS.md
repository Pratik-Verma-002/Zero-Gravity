# AI providers

ZERO GRAVITY supports seven providers and streaming. **Every provider is tested only against automated fakes and local loopback test servers. None has been tested against its live service** (no API keys or network were available during development). See [Verification status](#verification-status).

## Overview

| Provider | id | Key (environment variable) | Default model | Notes |
| --- | --- | --- | --- | --- |
| OpenRouter | `openrouter` | `OPENROUTER_API_KEY` | none: pick from the live list | Fixed endpoint `openrouter.ai/api/v1` (OpenAI-compatible) |
| Groq | `groq` | `GROQ_API_KEY` | none: pick from the live list | Fixed endpoint `api.groq.com/openai/v1` (OpenAI-compatible) |
| OpenAI | `openai` | `OPENAI_API_KEY` | `gpt-4o-mini` | Chat Completions, SSE streaming |
| Anthropic Claude | `anthropic` | `ANTHROPIC_API_KEY` | `claude-sonnet-5-5` | Messages API, SSE streaming |
| Google Gemini | `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` | `streamGenerateContent`, key sent in a header |
| Ollama (local) | `ollama` | `OLLAMA_API_KEY` (optional) | none: you choose | Local server, NDJSON streaming |
| OpenAI-compatible | `openai-compatible` | name you choose (`--env-var`) | none: you choose | Any server with `POST <url>/chat/completions` |

No vendor SDKs are used. zg talks to each API with Node's built-in `fetch`, so there are no new dependencies and the code works the same on Termux, Windows, macOS and Linux.

## Setting up and storing your API key

**Guided:** first run offers it, or run `zg provider setup`. You choose a provider, paste the key (hidden), zg **checks it with a read-only request before saving anything**, then you pick a model from the live list. `zg auth set [provider]` changes just a key. Key entry happens in your own terminal, never inside the chat.

**Where a key can live (an environment variable always wins):**

1. An environment variable (below).
2. The OS key store, when saved by `zg auth set`: macOS Keychain, Linux Secret Service (needs `secret-tool`), Windows DPAPI (an encrypted file under zg's data folder). Termux/Android and headless Linux have no store: use environment variables, or "this run only" in the setup.

Keys are never written to config, project files, sessions, logs or audit records, are redacted in output, and are not passed to commands, plugins or MCP servers. A small `credentials-index.json` lists only provider names. `zg auth status` shows where each key comes from (never the value); `zg auth remove <provider>` deletes a saved key.

**Environment variables.** Replace `<your-key>` with your key and run these in your own terminal. `zg auth status` prints the commands for your shell.

**Linux, Ubuntu, Termux, macOS (bash/zsh)**

```bash
export OPENAI_API_KEY="<your-key>"          # this terminal session only
# to keep it, add that line to ~/.bashrc (Linux/Termux) or ~/.zshrc (macOS), then restart the terminal
```

**Windows PowerShell**

```powershell
$env:OPENAI_API_KEY = "<your-key>"          # this session only
[Environment]::SetEnvironmentVariable("OPENAI_API_KEY", "<your-key>", "User")   # persistent; open a new terminal
```

**Windows CMD**

```bat
set OPENAI_API_KEY=<your-key>
setx OPENAI_API_KEY "<your-key>"
```

Use `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` the same way. Do not wrap the value in quotes in CMD; zg flags values that contain quotes, spaces or line breaks as malformed.

**Logging out:** `zg auth remove <provider>` deletes a key zg saved. `zg auth logout [provider]` prints how to remove an environment variable for your shell; zg will not edit your shell configuration. To make a key unusable everywhere, revoke it in the provider's dashboard.

**Limits:** the macOS and Linux key stores were tested with simulated system tools only, and the Windows DPAPI store has not been run on Windows.

## Choosing a provider and model

```bash
zg providers                                   # list providers, local readiness (no network)
zg provider use openai --model gpt-4o-mini     # save the default provider and model
zg provider setup                              # guided: provider, key, model
zg provider                                    # same guided setup (in a terminal)
zg provider status                             # local status of the default provider
zg provider status --check                     # also make one real request to verify
zg models openai                               # bundled model identifiers (labelled "known")
zg models openai --live                        # ask the API what your key can use ("live")
zg models ollama                               # installed local models ("local")
```

Inside the chat: `/provider`, `/provider <id>`, `/model`, `/model <id>`, `/models`, `/connect`, `/disconnect`, `/usage`. Changes made inside the chat last for that session only and never rewrite your saved config. Switching provider mid-conversation warns you that the existing conversation will be sent to the new provider with your next message.

### What "connected" means

zg never shows **Connected** unless a request to the provider actually succeeded (`/connect`, `zg provider status --check`, or a completed reply). A provider that is configured and has a key is shown as **Configured, not verified**. A missing key is shown as **API key missing**.

### Model catalogs: three different things

| Label | Meaning |
| --- | --- |
| known | A static list bundled with zg. Not verified for your account and may be out of date. |
| live | Returned by the provider's API for your key. Listing does not guarantee every model supports chat. |
| local | Installed on your Ollama server. |

A model name you type is accepted if it is syntactically valid; whether it works is only learned from the provider.

## Streaming

Replies are written to the terminal as they arrive. A response is **complete only if the provider signals completion** (OpenAI `[DONE]`, Anthropic `message_stop`, Gemini `finishReason` followed by a clean close, Ollama `done: true`). A stream that ends any other way is reported as interrupted. Partial, failed and cancelled replies are shown for context but **never saved to the conversation**, and neither is the message that triggered them (press the up arrow to edit and resend).

- **Ctrl+C** cancels the running response (the connection is closed) and returns to the prompt. Ctrl+D still exits.
- `zg config set streaming false` asks providers for a single complete response instead of a stream.
- Hidden reasoning (Anthropic thinking blocks, Gemini thought parts) is never displayed.
- Token usage is shown exactly as the provider reports it. If it is not reported, zg says "token usage not reported".

Phase 4 adds a unified event layer, idle timeouts, bounded retry and a word-wrapping renderer on top of this; see [STREAMING.md](STREAMING.md) for the per-provider compatibility table.

## Conversation history

Each request sends the full ordered history with roles. Nothing is trimmed silently: zg estimates the request size first and refuses to send one that exceeds your configured window; `/context` shows the budget and `/compact` frees space only when you ask (see [CONTEXT.md](CONTEXT.md)). If the provider itself rejects a request as too long you get a clear error and the history is untouched (`/clear` starts over). Slash commands are never sent to a provider and are not part of the history. There is no persistent memory.

## Ollama

Default endpoint `http://localhost:11434` (change with `zg config set ollamaEndpoint <url>` or `zg provider use ollama --endpoint <url>`).

- zg checks whether the server is reachable and lists installed models.
- If it is not running, zg says how to start it (`ollama serve` or the Ollama app) and where to install it (ollama.com). **zg never installs Ollama and never downloads models.** Use `ollama pull <name>` yourself.
- A reachable endpoint does not mean a model is installed; `zg provider status --check` reports both separately.
- Plain `http` is allowed for loopback. A LAN host needs HTTPS or the explicit opt-in `ZG_ALLOW_INSECURE_HTTP=1`.
- `OLLAMA_API_KEY` is optional, for servers behind authentication. It is sent only to the configured endpoint.

## OpenAI-compatible endpoints

```bash
zg provider use openai-compatible \
  --endpoint https://llm.example.com/v1 \
  --model my-model \
  --env-var MY_LLM_KEY        # the NAME of the variable, never the key
# local server without a key:
zg provider use openai-compatible --endpoint http://localhost:1234/v1 --model my-model --no-key
```

Safeguards:

- **HTTPS required** for remote hosts; plain `http` only for `localhost`, `127.0.0.0/8` and `::1` (or the explicit `ZG_ALLOW_INSECURE_HTTP=1`).
- No username/password, query string or fragment in the URL.
- **Redirects are never followed**, so a key cannot be forwarded to another host.
- The key variable cannot be `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or similar, so a built-in provider's key can never be sent to a custom host.
- Changing the endpoint requires naming the key variable again (`--env-var`) to confirm which key may go to the new host.
- A pasted key in place of a variable name is rejected and not echoed.

Compatibility limits: zg needs `POST <endpoint>/chat/completions` with the standard request body and the standard streamed `data:` events. Streams that end with a `finish_reason` but no `[DONE]` are accepted (the OpenAI adapter itself requires `[DONE]`). `GET <endpoint>/models` is used for `/connect` and `/models` only if the server implements it; otherwise the connection is reported as **unverified**, not connected. Servers that need extra headers, non-standard parameters or tool calling are not supported.

## Errors

All provider failures are normalized to one shape with a plain-language message and a hint. Raw provider structures, stack traces and credentials are never shown.

| Situation | What you see |
| --- | --- |
| No key | "No API key was found" plus the variable to set; no request is made |
| Malformed key | Which variable is malformed (value hidden) |
| 401 | "Authentication failed" |
| 403 | "The API key does not have permission..." |
| 429 | "Rate limit or quota reached" (with `Retry-After` when sent) |
| DNS / network / timeout | Distinct messages for each |
| 5xx / overloaded | "temporary service problem" |
| Unknown model | "model was not found..." with `/models` advice |
| Context too long | "too long for this model's context window"; history kept |
| Bad response format | "returned a response zg could not understand" |
| Dropped stream | "ended before it was complete"; partial text not saved |
| Ctrl+C | "Request cancelled." |
| Ollama down | How to start or install it |
| Redirect | "Redirects are not followed so your API key is never sent to another host" |

Transient failures (rate limit, temporary service error, network failure, idle timeout) are **retried automatically, a bounded number of times, and only before any text was shown** (see [STREAMING.md](STREAMING.md#timeouts-and-retry-implemented); `network.retry.maxAttempts 1` turns it off). Phase 3 never retried; this changed in Phase 4. Tool actions are never retried. Provider text included in errors is redacted of key-shaped strings and of the exact key value, and truncated.

## Security summary

- Keys: environment variable or OS key store (saved with `zg auth set`); never printed, logged, stored in config, put in URLs or error messages.
- A key is only ever sent to the provider's own fixed endpoint (or the endpoint you configured for it). Environment overrides such as `ANTHROPIC_BASE_URL` are deliberately ignored.
- Keys are held in a wrapper whose string, JSON and inspect output is `[REDACTED]`.
- No Authorization header is logged; zg has no request logging.

## Verification status

| Item | Status |
| --- | --- |
| Request shape, streaming, completion rules, errors, cancellation for all adapters | **Tested** with fake `fetch` responses (automated) |
| Real HTTP behaviour (incremental streaming, redirect refusal, abort closing the socket, refused connections, timeouts) | **Tested** against a loopback fake server on Ubuntu x64 (automated) |
| Full chat in a real pseudo-terminal, streaming, Ctrl+C, retry notice, `/context`, `/compact` | **Run manually** against a local fake OpenAI-compatible server on Ubuntu x64 |
| All five adapters through the Phase 4 stream engine (stream, split bytes, interruption, cancel, 429 retry, 401, idle timeout, key redaction) | **Tested** with scripted fake transports (automated) |
| OpenAI, Anthropic, Gemini live APIs | **Not tested** (implemented from documented wire formats) |
| Real Ollama server | **Not tested** (the wire format is exercised only against a fake) |
| Any real OpenAI-compatible server (LM Studio, vLLM...), OpenRouter, Groq | **Not tested** |
| Windows, macOS, Termux | **Not tested** |

Opt-in live tests exist (`tests/live-providers.test.ts`). They are skipped unless you run, for example, `ZG_LIVE_TESTS=1 OPENAI_API_KEY=... npm test -- live-providers`. They make small billable requests with your key. Please run them and report results.
