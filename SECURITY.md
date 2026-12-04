# Security Policy

## Supported versions

The project is pre-1.0 (0.1.0). Only the latest published version and the latest commit on `main` receive security fixes.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Use GitHub's private vulnerability reporting: the repository's **Security** tab, then **Report a vulnerability**. Enable it in repository settings (Settings, Code security) if it is not on yet.

Include the affected version (`zg version`), steps to reproduce and impact. Do not include real API keys or tokens. This is a volunteer project with no guaranteed response time; please allow reasonable time and keep the details private until a fix is released (coordinated disclosure).

## Security design

- `zg` executes no shell commands.
- **Provider credentials** come from environment variables only. They are held in a `Secret` wrapper whose string/JSON/inspect output is `[REDACTED]`, sent only in request headers (never URLs), only to the provider's own endpoint (or the endpoint you explicitly configured), and are never stored in the config, printed, logged or placed in error messages. Provider text in errors is redacted (exact key value plus key-shaped patterns) and truncated.
- Redirects are never followed. Chat requests are retried a bounded number of times for transient failures, only before any output was shown (configurable, can be turned off); tool actions are never retried. Remote custom endpoints must use HTTPS; a built-in provider's key variable cannot be reused for a custom endpoint.
- `zg auth logout` only explains how to remove a key; it never edits shell configuration.
- Live provider behaviour has not been tested; see docs/PROVIDERS.md.
- Config files are validated with a strict schema, written atomically with owner-only permissions where supported, and never through symlinks.
- Credential-looking values are refused by `zg config` and scrubbed from error output (best-effort heuristics, not a guarantee).
- The website is static, with no backend, database or secrets.
- GitHub workflows use least-privilege permissions and never publish from pull requests.

## Streaming and context (Phase 4)

- Every provider stream event is validated at runtime; malformed events are dropped, and an endpoint that sends mostly garbage is failed. Terminal control characters (including ESC) are stripped from model output before printing. Nothing received in a stream is executed, and tool calls are neither produced nor run.
- Errors and events never contain keys: provider text is redacted, and the engine reports thrown errors by name only. Conversation text is not written to any log (zg has no request logging) and size errors report counts, never message text.
- `/compact ai` sends older messages to your connected provider, and says so before you run it. It is never automatic. `/compact excerpt` makes no network request.
- Context-size and timeout settings are validated by the config schema; setting names avoid credential-looking words, and credential-looking values (including in `systemPrompt`) are refused.
