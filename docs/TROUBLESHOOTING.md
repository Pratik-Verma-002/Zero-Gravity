# Troubleshooting

Start with `zg doctor` and `zg auth status`. Neither contacts a provider or prints a key.

**"No AI provider is connected"**: choose one with `zg provider use <id>` (or `/provider <id>` in chat).

**"API key missing" / "No API key was found"**: set the variable named in the message (see [PROVIDERS.md](PROVIDERS.md#setting-your-api-key)), then start a new `zg`. Variables set in one terminal are not visible in another. On Windows, `setx` only affects windows opened afterwards.

**"contains characters that are not valid in an API key"**: the value has quotes, spaces or a line break. In CMD do not use quotes with `set`. Re-copy the key.

**Authentication failed**: the key is wrong, revoked, or for a different provider. Check `zg auth status` shows the variable you expect and that you did not paste a key from another service.

**Permission denied (403)**: the key is valid but your account cannot use that model or API.

**Rate limit or quota**: wait, check your plan and billing. zg does not retry automatically.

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
