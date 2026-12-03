# Integrations catalog (Phase 10)

`zg integrations list|search|categories|inspect|connect|connected|status|disconnect|remove|browse|refresh|doctor` (chat: `/integrations`). The catalog is data in `cli/src/mcp/catalog/integrations/`, with the date it was last checked (**2026-11-28**) and the pages it was read from. zg does not invent packages, URLs, auth methods or capabilities: what could not be confirmed is listed as *unverified* and zg ships **no config** for it.

| Status | Meaning |
| --- | --- |
| verified | Endpoint/command read in the vendor's docs; zg's generic client can use it |
| restricted | Documented, but the vendor limits which clients may connect; zg may be refused |
| details-unverified | Vendor offers a server, but endpoint/command not confirmed; zg ships no config |
| community-dependent | Only community servers found; zg does not endorse one; no config |

| Id | Publisher | Status | zg config |
| --- | --- | --- | --- |
| github | official | verified | http, PAT from `GITHUB_PERSONAL_ACCESS_TOKEN` |
| gitlab | official | verified | http, OAuth |
| bitbucket | official | details-unverified | none |
| firebase | official | verified | stdio `npx -y firebase-tools@latest mcp` |
| supabase | official | verified | http `?read_only=true`, OAuth, asks for project ref |
| vercel | official | restricted | http, OAuth (may be refused) |
| cloudflare | official | verified | http, bearer `CLOUDFLARE_API_TOKEN` |
| netlify | official | restricted | none/limited |
| aws | official | details-unverified | none |
| mongodb | official | verified | stdio, `--readOnly`, `MDB_MCP_CONNECTION_STRING` |
| postgresql / mysql / sqlite | community | community-dependent | none |
| playwright | official | verified | stdio `--headless --isolated` |
| sentry | official | verified | http, OAuth |
| linear | official | verified | http `/mcp/readonly`, OAuth |
| google-drive / slack | official | restricted | none |

`inspect <id>` shows docs links, auth, permissions, capabilities, platform notes and exactly what was and was not verified. `connect <id>` first prints an **access summary** (what connecting lets the AI reach; it does not authorize everything) and needs approval; `--read-only` additionally denies non-read tools; `--this-project` binds the connection to the current folder; `--project-ref` selects a project/account. The result is only called "connected" after authentication **and** initialization succeed; otherwise it says "added but NOT connected" and why.

Platform status for every entry is "not tested by zg".
