# Installation

Requires **Node.js 22+** and npm.

## From source (available now)

```bash
git clone <repository-url> zero-gravity
cd zero-gravity/cli
npm install
npm run build
npm link
zg --version
zg doctor
zg provider use openai   # choose a provider (then set OPENAI_API_KEY)
zg          # opens the interactive chat
```

- **Termux:** `pkg update && pkg install git nodejs-lts` first.
- **Windows:** use PowerShell; install Node.js 22+ first.
- **macOS:** install Node.js 22+ first (for example from nodejs.org).
- After installing, choose a provider and set its API key in an environment variable. See [PROVIDERS.md](PROVIDERS.md#setting-your-api-key) for Termux, Ubuntu/Linux, macOS, Windows PowerShell and Windows CMD.
- If `zg` is not found after `npm link`, add npm's global bin directory (`npm prefix -g`, plus `/bin` on Unix) to your `PATH`.

Without linking, run directly: `node dist/index.js doctor`.

## From npm (prepared, not yet published)

The package name `zero-gravity` is the **proposed** name. Whether it is free on npm has **not been verified** (the build environment has no registry access). Check yourself before the first publish: `cd cli && npm run release:check -- --registry` (a 404 means it is free; anything else means pick another name and do not publish over it).

Once published, installation is:

```bash
npm install -g @zero-gravity/zero-gravity
zg --version
zg doctor
```

### Per platform

| Platform | Before installing | Notes |
| --- | --- | --- |
| **Termux (Android)** | `pkg update && pkg install nodejs-lts git` | Use `npm install -g @zero-gravity/zero-gravity` (no `sudo`). All runtime dependencies are pure JavaScript, so no compiler is needed. Verify with `zg doctor`. **Not yet run on a real device.** |
| **Ubuntu / Debian** | Install Node.js 22+ (NodeSource, nvm or your distribution) | If `npm install -g` gives `EACCES`, do not use `sudo`: run `npm config set prefix ~/.npm-global` and add `~/.npm-global/bin` to `PATH`. |
| **Other Linux** | Node.js 22+ and npm | Same as Ubuntu. Alpine/musl and others are unverified. |
| **Windows PowerShell** | Install Node.js 22+ from nodejs.org | `npm install -g @zero-gravity/zero-gravity`; if scripts are blocked run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` yourself, or use CMD. Keys: `$env:OPENAI_API_KEY="..."` |
| **Windows CMD** | Same | Keys: `set OPENAI_API_KEY=...` (no quotes). |
| **macOS** | Node.js 22+ (nodejs.org, Homebrew or nvm) | Same commands as Linux. |

If `zg` is not found, add the directory printed by `npm prefix -g` (plus `/bin` on Linux/macOS) to your `PATH`.

## Update, downgrade, uninstall

```bash
npm update -g @zero-gravity/zero-gravity            # or: npm install -g @zero-gravity/zero-gravity@latest
npm install -g @zero-gravity/zero-gravity@0.1.0     # go back to a specific version
npm uninstall -g @zero-gravity/zero-gravity
```

Your configuration, sessions and memory live in your own config directory (`zg config path`), not in the package folder, so updating, reinstalling and uninstalling do not delete them. Delete that folder yourself if you want them gone. See [UPGRADING.md](UPGRADING.md).
