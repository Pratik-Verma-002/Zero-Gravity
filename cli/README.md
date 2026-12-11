# ZERO GRAVITY (`zg`)

An independent AI coding terminal. It runs on your computer, talks to the AI provider you choose with your own API key, and asks before it changes files, runs commands or changes Git.

> Version 0.1.0 is a first release. Read **Limitations** before relying on it.

## Install

```bash
npm install -g @zero-gravity/zero-gravity
zg --version
zg doctor
```

Requires **Node.js 22 or newer**. Update with `npm update -g @zero-gravity/zero-gravity` (or `npm install -g @zero-gravity/zero-gravity@latest`). Your configuration, sessions and memory are kept in your own config directory and are not touched by upgrades.

## Quick start

```bash
zg                 # open the chat; no API key is needed just to open it
zg provider        # choose an AI provider
zg auth            # see which environment variable holds that provider's key
zg doctor          # check your system
```

Set the key in your shell, for example `export OPENAI_API_KEY=...` (PowerShell: `$env:OPENAI_API_KEY="..."`). zg never stores or prints key values.

## What it does

- Streaming chat with OpenRouter, Groq, OpenAI, Anthropic, Gemini, Ollama and OpenAI-compatible servers.
- An agent that plans first and waits for your approval; reviewed file edits with backups; approved commands; approved Git changes.
- Memory and resumable sessions kept locally.
- MCP servers, skills, plugins and custom agents.
- Project analysis, text search, review, refactoring previews and documentation drafts.
- A central permission system with protected files and an audit log.

## Commands

`zg doctor`, `diagnostics`, `version`, `status`, `init`, `config`, `chat`, `providers`, `provider`, `models`, `auth`, `memory`, `sessions`, `mcp`, `integrations`, `skills`, `plugins`, `agents`, `analyze`, `search`, `index`, `explain`, `debug`, `review`, `refactor`, `test`, `docs`, `lsp`, `security`. Run `zg --help` or `zg <command> --help`.

## Limitations

- Tested on Ubuntu x64 and on the CI runners listed in the repository's `docs/COMPATIBILITY.md`; other platforms (including Termux) are unverified.
- No live provider has been tested against the real services; adapters are tested against local fake servers.
- Code intelligence is text-pattern based, not a full language parser.

## Links

- Repository and documentation: https://github.com/Pratik-Verma-002/Zero-Gravity
- Issues: https://github.com/Pratik-Verma-002/Zero-Gravity/issues
- License: MIT
