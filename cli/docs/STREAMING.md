# Streaming and recovery (Phase 4)

Status legend: **Implemented** = built and covered by automated tests · **Partial** = works with stated limits · **Planned** = not built.

## How a reply is produced

```
provider adapter (wire format: SSE / NDJSON / JSON)
   -> provider events: text | usage | error | done          (Phase 3, per provider)
   -> stream engine (cli/src/streaming)                      (Phase 4)
   -> unified events: stream_start, text_delta, usage_update, stream_retry,
                      stream_complete | stream_error | stream_cancelled
   -> chat loop + stream renderer (cli/src/ui/stream-renderer.ts)
```

Events carry data only. The renderer is the only code that knows about terminals.

| Unified event | Status |
| --- | --- |
| `stream_start`, `text_delta`, `usage_update`, `stream_complete`, `stream_error`, `stream_cancelled`, `stream_retry` | Implemented |
| `tool_call_start`, `tool_call_delta`, `tool_call_complete` | Types reserved for a later phase. **Never produced**; zg does not execute tool calls |
| `thinking_delta` | Deliberately not defined. No provider exposes reasoning meant for the user, and hidden reasoning is never shown |

## Guarantees (Implemented)

- **Ordering.** `stream_start` first, any number of deltas, then exactly one terminal event, then nothing. Anything after the terminal event is dropped.
- **Completion is explicit.** A reply is complete only when the provider says so (OpenAI/compatible `[DONE]` or a finish reason, Anthropic `message_stop`, Gemini finish reason plus clean close, Ollama `done: true`). A stream that just ends is `stream-interrupted`.
- **Validation.** Every provider event is re-checked at runtime. Malformed events are dropped and counted; more than 20 in one attempt fails the request as `malformed-response`.
- **No duplicate output.** Each chunk is emitted once, in one pass. Retries happen only before any text was shown, so a retried request can never replay text. The renderer produces identical output however the text is chunked (tested with 1-, 2-, 3-, 7- and 13-character chunks).
- **Cancellation.** Ctrl+C aborts the request (the connection is closed) even if a backend ignores its `AbortSignal`. Partial text stays on screen but is never saved.
- **Resource cleanup.** Timers, listeners and the underlying iterator are released on every exit path, including when the consumer stops early.
- **Empty replies** complete with empty text; the chat shows a notice and stores nothing.
- **Untrusted output.** Control characters, including ESC, are stripped before printing, so model text cannot inject terminal escape sequences. Nothing received in a stream is ever executed.

## Timeouts and retry (Implemented)

| Setting | Default | Meaning |
| --- | --- | --- |
| `network.requestTimeoutSeconds` | 120 | Fail with `timeout` if **no data** arrives for this long (including waiting for the first byte). It is an idle timeout, not a limit on total reply length. Also used as the connection/header timeout |
| `network.retry.maxAttempts` | 3 | Total attempts including the first. `1` turns retry off |
| `network.retry.baseDelayMs` | 1000 | Exponential backoff base (x2 per attempt, +/-20% jitter, capped at 30 s) |

Retried: rate limits (429), temporary service errors (5xx/overloaded), network failures, idle timeouts, an unreachable local server. **Only while no text has been shown.** A `Retry-After` is honoured; if it asks for more than 30 s, zg shows the error instead of waiting. Never retried: authentication, permission, invalid model, invalid request, context-length errors, and anything after output began (the partial text is kept on screen, marked incomplete, and not saved).

This replaces Phase 3's "never retry". The change is safe because a chat request has no side effects, and the history is only written when a turn completes, so a retry cannot insert a message twice. zg tells you when it retries ("Retrying in 2s (attempt 2 of 3). Press Ctrl+C to cancel.") and Ctrl+C works during the wait. **Tool actions are never retried automatically**; zg does not run tools in this phase.

## Terminal rendering (Implemented)

- Text appears word by word. At most one unfinished word is held back; CJK text is shown character by character.
- Lines wrap at the **current** terminal width with a hanging indent, so resizing the window affects the next word. Line breaks and leading spaces (lists, code) are preserved.
- A spinner shows "Waiting for response" until the first text arrives, then stops. When output ends, the line is closed and a "Response complete" line shows the provider-reported token usage.
- No full-screen or alternate-screen mode; it uses plain `readline` and ordinary writes. ASCII fallbacks are used when Unicode is unavailable.
- Markdown is shown as plain text (no rendering of headings, tables or code highlighting). **Planned.**

## Provider compatibility

| Provider | Streaming format | Usage in stream | Automated tests (fake transport) | Live-tested |
| --- | --- | --- | --- | --- |
| OpenAI | SSE chat completions | final chunk | Yes (stream, split chunks, interruption, cancel, 429 retry, 401, idle timeout, key redaction) | **No** |
| Anthropic | SSE messages (`message_start` ... `message_stop`) | input at start, output at end | Yes (same set; thinking blocks are ignored) | **No** |
| Google Gemini | SSE `streamGenerateContent?alt=sse` | `usageMetadata` | Yes (same set) | **No** |
| Ollama | NDJSON `/api/chat` | final line | Yes (same set) | **No** |
| OpenAI-compatible | SSE chat completions; a finish reason is accepted if `[DONE]` is missing | if the server sends it | Yes (same set) | **No** |

"Tested" means a scripted server speaking the provider's documented format, not the provider's real service. Live behaviour has not been verified for any provider. Opt-in live tests exist in `tests/live-providers.test.ts`.

## Known limitations

- Providers' own token-counting endpoints are not used (see [CONTEXT.md](CONTEXT.md)).
- A very long single word (no spaces) is held until it ends or reaches the line width.
- If a connection drops after text was shown, zg does not resume; the reply is marked incomplete and not saved. Resuming a partially received reply is not possible with these APIs.
- Retries are per request; there is no circuit breaker or provider fallback. zg never switches provider on its own.
