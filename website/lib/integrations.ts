/**
 * The MCP integrations catalog shipped in zg 0.1.0 (cli/src/mcp/catalog), copied here as data.
 * Regenerate it from the CLI catalog when the catalog changes; do not add entries by hand.
 * An entry listed here is NOT a partnership and NOT a connected service: "availability" says how far zg
 * can take it today, taken from the vendor's own documentation on the date in "checked".
 */
export type IntegrationCategory = "source-control" | "cloud" | "database" | "browser" | "monitoring" | "project-management" | "productivity";
export type Publisher = "official" | "community" | "none";
export type Availability = "verified" | "restricted" | "unverified-details" | "community-dependent" | "unavailable";

export interface Integration {
  id: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  publisher: Publisher;
  availability: Availability;
  /** Vendor documentation page. */
  docs: string;
  /** Date the vendor documentation was last checked (YYYY-MM-DD). */
  checked: string;
}

export const categoryLabel: Record<IntegrationCategory, string> = {
  "source-control": "Source control",
  cloud: "Cloud platforms",
  database: "Databases",
  browser: "Browser and testing",
  monitoring: "Monitoring",
  "project-management": "Project management",
  productivity: "Productivity",
};

export const availabilityLabel: Record<Availability, string> = {
  verified: "Documented, verified details",
  restricted: "Restricted by the service",
  "unverified-details": "Details not confirmed",
  "community-dependent": "Community servers only",
  unavailable: "Unavailable",
};

export const integrations: Integration[] = [
  {"id": "playwright", "name": "Playwright", "category": "browser", "description": "Microsoft's official Playwright MCP server: browser automation for pages and tests.", "publisher": "official", "availability": "verified", "docs": "https://playwright.dev/docs/getting-started-mcp", "checked": "2026-11-28"},
  {"id": "aws", "name": "AWS", "category": "cloud", "description": "AWS MCP Server (managed, IAM-authenticated) and the AWS Labs MCP servers.", "publisher": "official", "availability": "unverified-details", "docs": "https://docs.aws.amazon.com/agent-toolkit/latest/userguide/mcp-server.md", "checked": "2026-11-28"},
  {"id": "cloudflare", "name": "Cloudflare", "category": "cloud", "description": "Cloudflare's official API MCP server (code-mode search/execute over the Cloudflare API).", "publisher": "official", "availability": "verified", "docs": "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/", "checked": "2026-11-28"},
  {"id": "firebase", "name": "Firebase", "category": "cloud", "description": "Firebase's official MCP server, run locally through the Firebase CLI package.", "publisher": "official", "availability": "verified", "docs": "https://firebase.google.com/docs/cli/mcp-server", "checked": "2026-11-28"},
  {"id": "netlify", "name": "Netlify", "category": "cloud", "description": "Netlify's official MCP server (remote or local).", "publisher": "official", "availability": "restricted", "docs": "https://docs.netlify.com/welcome/build-with-ai/netlify-mcp-server", "checked": "2026-11-28"},
  {"id": "supabase", "name": "Supabase", "category": "cloud", "description": "Supabase's official hosted MCP server (projects, SQL, migrations, docs).", "publisher": "official", "availability": "verified", "docs": "https://supabase.com/docs/guides/ai-tools/mcp", "checked": "2026-11-28"},
  {"id": "vercel", "name": "Vercel", "category": "cloud", "description": "Vercel's official remote MCP server (docs, projects, deployments, logs, analytics).", "publisher": "official", "availability": "restricted", "docs": "https://vercel.com/docs/agent-resources/vercel-mcp", "checked": "2026-11-28"},
  {"id": "mongodb", "name": "MongoDB", "category": "database", "description": "MongoDB's official MCP server for databases and Atlas.", "publisher": "official", "availability": "verified", "docs": "https://github.com/mongodb-js/mongodb-mcp-server", "checked": "2026-11-28"},
  {"id": "mysql", "name": "MySQL", "category": "database", "description": "No usable official MySQL MCP server was verified.", "publisher": "community", "availability": "community-dependent", "docs": "https://pypi.org/project/oracle-mysql-mcp-server/", "checked": "2026-11-28"},
  {"id": "postgresql", "name": "PostgreSQL", "category": "database", "description": "No maintained official PostgreSQL MCP server was verified.", "publisher": "community", "availability": "community-dependent", "docs": "https://github.com/modelcontextprotocol/servers", "checked": "2026-11-28"},
  {"id": "sqlite", "name": "SQLite", "category": "database", "description": "No maintained official SQLite MCP server was verified.", "publisher": "community", "availability": "community-dependent", "docs": "https://github.com/modelcontextprotocol/servers", "checked": "2026-11-28"},
  {"id": "sentry", "name": "Sentry", "category": "monitoring", "description": "Sentry's official hosted MCP server for issues, events and projects.", "publisher": "official", "availability": "verified", "docs": "https://github.com/getsentry/sentry-mcp", "checked": "2026-11-28"},
  {"id": "google-drive", "name": "Google Drive", "category": "productivity", "description": "Google's official Drive MCP server (drivemcp.googleapis.com).", "publisher": "official", "availability": "restricted", "docs": "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server", "checked": "2026-11-28"},
  {"id": "slack", "name": "Slack", "category": "productivity", "description": "Slack's official MCP server (mcp.slack.com).", "publisher": "official", "availability": "restricted", "docs": "https://docs.slack.dev/ai/slack-mcp-server/", "checked": "2026-11-28"},
  {"id": "linear", "name": "Linear", "category": "project-management", "description": "Linear's official MCP server for issues, projects and comments.", "publisher": "official", "availability": "verified", "docs": "https://linear.app/docs/mcp", "checked": "2026-11-28"},
  {"id": "bitbucket", "name": "Bitbucket", "category": "source-control", "description": "Bitbucket Cloud through Atlassian's MCP server.", "publisher": "official", "availability": "unverified-details", "docs": "https://support.atlassian.com/bitbucket-cloud/docs/interacting-with-bitbucket-via-mcp/", "checked": "2026-11-28"},
  {"id": "github", "name": "GitHub", "category": "source-control", "description": "GitHub's official MCP server: repositories, issues, pull requests and more.", "publisher": "official", "availability": "verified", "docs": "https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp-in-your-ide/set-up-the-github-mcp-server", "checked": "2026-11-28"},
  {"id": "gitlab", "name": "GitLab", "category": "source-control", "description": "GitLab's official MCP server (GitLab.com, Self-Managed and Dedicated).", "publisher": "official", "availability": "verified", "docs": "https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server", "checked": "2026-11-28"}
];

export interface ProviderEntry {
  name: string;
  description: string;
  /** How the key is supplied. zg never stores keys. */
  note: string;
}

/** AI providers implemented in zg 0.1.0 (all tested only against local fake servers, not the live services). */
export const providers: ProviderEntry[] = [
  { name: "OpenAI", description: "OpenAI chat models with streaming.", note: "API key from an environment variable." },
  { name: "Anthropic Claude", description: "Claude models with streaming.", note: "API key from an environment variable." },
  { name: "Google Gemini", description: "Gemini models with streaming.", note: "API key from an environment variable." },
  { name: "Ollama", description: "Local models served by your own Ollama.", note: "No key; points at your local server." },
  { name: "OpenAI-compatible endpoint", description: "Any server that speaks the OpenAI chat API.", note: "Endpoint URL plus an optional key from an environment variable." },
];
