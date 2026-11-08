# Contributing

Thanks for helping. ZERO GRAVITY is in early development (Phase 1), so please open an issue before large changes.

## Setup

You need Node.js 22+ and npm. The CLI and website are separate projects; install in each.

```bash
cd cli && npm install
cd ../website && npm install
```

## Before opening a pull request

```bash
# in cli/
npm run typecheck && npm run lint && npm run test && npm run build
# in website/
npm run typecheck && npm run lint && npm run check:routes && npm run build
```

## Ground rules

- Do not present planned features as implemented, in code, docs or the website.
- Do not claim platform compatibility you have not tested. Mark simulated tests as simulated.
- Never commit secrets. `zg` must never log or store API keys.
- Keep `cli/` and `website/` dependencies independent.
- Prefer portable Node.js APIs; do not assume Bash, systemd or Docker.
- Add tests for behaviour changes.

## Commit and PR style

Small, focused PRs with a clear description. Fill in the pull request template.

By contributing you agree your contributions are licensed under the MIT License.
