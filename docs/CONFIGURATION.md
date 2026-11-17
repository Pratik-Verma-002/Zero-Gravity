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
| `approvalMode` | Stored for later phases; no effect yet |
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
