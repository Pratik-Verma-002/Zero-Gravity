# Security Policy

## Supported versions

The project is pre-release (0.1.0, Phase 1). Only the latest commit on `main` receives security fixes.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Use GitHub's private vulnerability reporting: the repository's **Security** tab, then **Report a vulnerability**. Enable it in repository settings (Settings, Code security) if it is not on yet.

Include affected version, steps to reproduce and impact. You should get an acknowledgement; this is a volunteer project so please allow reasonable time.

## Security design in Phase 1

- `zg` executes no shell commands.
- Config files are validated with a strict schema, written atomically with owner-only permissions where supported, and never through symlinks.
- Credential-looking values are refused by `zg config` and scrubbed from error output (best-effort heuristics, not a guarantee).
- The website is static, with no backend, database or secrets.
- GitHub workflows use least-privilege permissions and never publish from pull requests.
