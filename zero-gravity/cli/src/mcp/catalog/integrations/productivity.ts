import type { CatalogEntry } from "../types";

const CHECKED = "2026-11-28";
const REMOTE = { linux: "remote server; not usable by zg today", macos: "same", windows: "same", termux: "same" };

export const PRODUCTIVITY: CatalogEntry[] = [
  {
    id: "google-drive",
    name: "Google Drive",
    category: "productivity",
    description: "Google's official Drive MCP server (drivemcp.googleapis.com).",
    publisher: "official",
    availability: "restricted",
    docs: ["https://developers.google.com/workspace/drive/api/guides/configure-mcp-server"],
    access: ["Files in your Google Drive (search, read, create, copy, update, trash)"],
    auth: { kinds: ["oauth"], note: "Needs an OAuth 2.0 client you create in Google Cloud. Google's page lists redirect URIs for Antigravity and Claude only; a local zg callback is not among them." },
    permissions: ["https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive.file"],
    capabilities: ["15 tools incl. search_files, read_file_content, download_file_content, create_file, update_file, trash_file, copy_file"],
    requires: ["A Google Cloud project with drive.googleapis.com and drivemcp.googleapis.com enabled", "A pre-registered OAuth client"],
    template: null,
    warnings: ["zg's OAuth uses dynamic registration or a public loopback client; Google requires a pre-registered client whose redirect URIs are limited to the ones its page lists. zg therefore cannot connect today and ships no configuration. Nothing is pretended."],
    platforms: REMOTE,
    verification: { checked: CHECKED, sources: ["https://developers.google.com/workspace/drive/api/guides/configure-mcp-server"], verified: ["URL", "Streamable HTTP", "scopes", "redirect URI restriction", "tool names"], unverified: ["whether other redirect URIs can be registered"] },
  },
  {
    id: "slack",
    name: "Slack",
    category: "productivity",
    description: "Slack's official MCP server (mcp.slack.com).",
    publisher: "official",
    availability: "restricted",
    docs: ["https://docs.slack.dev/ai/slack-mcp-server/"],
    access: ["Search, read and post messages, files, canvases and lists according to the scopes of the Slack app"],
    auth: { kinds: ["oauth"], note: "Confidential OAuth with a registered Slack app's client_id and client_secret; dynamic client registration and SSE are NOT supported by Slack. Only directory-published or internal apps may use MCP." },
    permissions: ["Scopes such as search:read.public, channels:history, chat:write, files:read (see Slack's page)"],
    capabilities: ["Streamable HTTP at https://mcp.slack.com/mcp", "Tools for search, messages, canvases, lists, reactions, file upload"],
    requires: ["A Slack app that is directory-published or internal, with a fixed app ID"],
    template: null,
    warnings: ["zg has no Slack app identity and its OAuth does not hold a client secret, so it cannot connect to Slack today. zg ships no configuration instead of pretending."],
    platforms: REMOTE,
    verification: { checked: CHECKED, sources: ["https://docs.slack.dev/ai/slack-mcp-server/"], verified: ["URL", "transport", "no DCR", "app restrictions", "scope names"], unverified: ["availability label (GA/beta)"] },
  },
];
