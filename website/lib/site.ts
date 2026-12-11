/**
 * Single source of truth for site-wide facts. Components must read from here
 * rather than hard-coding URLs or package names.
 */

/** Public repo URL. Set NEXT_PUBLIC_REPO_URL (Vercel env var) or edit here once the repo exists. */
const repoUrl = (process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/Pratik-Verma-002/Zero-Gravity").replace(/\/+$/, "");

/** Public site origin, used for sitemap and canonical/Open Graph URLs. */
const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/+$/, "");

export const site = {
  name: "ZERO GRAVITY",
  command: "zg",
  tagline: "An independent AI coding terminal.",
  description:
    "ZERO GRAVITY (zg) is an independent, cross-platform AI coding terminal built with TypeScript. It is an early release (0.1.0), available on npm. It has a multi-provider streaming chat, agents and task plans, reviewed file edits, approved command execution, Git integration, memory and sessions, MCP, skills and plugins, advanced coding helpers and a central permission system. Automated tests run on Linux; other platforms are unverified.",
  version: "0.1.2",
  url: siteUrl,
  /** null until configured: the UI then shows a disabled "link pending" state instead of a dead link. */
  repoUrl: repoUrl === "" ? null : repoUrl,
  npmPackage: "@zero-gravity/zero-gravity",
  /**
   * Published 2026-12-06 (`npm view @zero-gravity/zero-gravity` shows 0.1.0; install verified by the maintainer).
   * Keep this true only while a version is available on npm.
   */
  npmPublished: true,
} as const;

export function repoHref(path = ""): string | null {
  return site.repoUrl ? `${site.repoUrl}${path}` : null;
}
