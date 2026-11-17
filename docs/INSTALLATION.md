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

## From npm (coming soon)

The package is **not published**. The name `zero-gravity-cli` is **provisional and its availability has not been verified**. Before the first release, run `npm view zero-gravity-cli` (a 404 suggests the name is free) and choose another name if it is taken.

Once published, installation will be:

```bash
npm install -g zero-gravity-cli
```

On Termux run `pkg update` and `pkg install nodejs-lts` first.

When the first release is live, set `npmPublished: true` in `website/lib/site.ts` so the website drops its "coming soon" labels.
