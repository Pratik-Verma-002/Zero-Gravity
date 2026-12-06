import type { Metadata } from "next";
import { GitHubLink } from "@/components/GitHubLink";
import { Badge, Card, PageHeader } from "@/components/ui";
import { releases } from "@/lib/releases";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Releases",
  description: "ZERO GRAVITY release history.",
  alternates: { canonical: "/releases" },
  openGraph: { url: "/releases", title: "Releases · ZERO GRAVITY" },
};

export default function ReleasesPage() {
  return (
    <div className="space-y-10">
      <PageHeader eyebrow="Releases" title="Release history" intro="The npm release is listed first. GitHub release entries appear once a GitHub release exists for them." />

      {site.npmPublished && (
        <Card>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">v{site.version}</h2>
            <Badge kind="implemented">Published on npm</Badge>
          </div>
          <p className="mt-2 text-sm text-slate-400">First release: {site.npmPackage}. Dated 2026-12-06 in the changelog.</p>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-300">
            <li>Interactive chat with streaming responses, slash commands and context budgeting.</li>
            <li>Agent with reviewed file edits, approved commands and Git changes.</li>
            <li>MCP client, skills, plugins and custom agents.</li>
            <li>Security and permission system with an audit log.</li>
          </ul>
          <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <a href={`https://www.npmjs.com/package/${site.npmPackage}`} target="_blank" rel="noopener noreferrer" className="text-cyan-glow hover:underline">
              npm package<span className="sr-only"> (opens in a new tab)</span>
            </a>
            <GitHubLink path="/blob/main/cli/CHANGELOG.md" className="text-cyan-glow hover:underline">
              Full changelog
            </GitHubLink>
          </p>
        </Card>
      )}

      {releases.length === 0 ? (
        <Card>
          <h2 className="font-medium text-white">No GitHub release yet</h2>
          <p className="mt-2 text-sm text-slate-400">
            Entries appear below once a GitHub release exists for them. Until then the npm release above is the source of truth.
          </p>
          <p className="mt-3 text-sm">
            <GitHubLink path="/releases" className="text-cyan-glow hover:underline">
              GitHub releases
            </GitHubLink>
          </p>
        </Card>
      ) : (
        <ol className="space-y-5">
          {releases.map((r) => (
            <li key={r.version}>
              <Card>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-lg font-semibold text-white">v{r.version}</h2>
                  <time dateTime={r.date} className="text-sm text-slate-400">
                    {r.date}
                  </time>
                </div>
                <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-300">
                  {r.changelog.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                <a
                  href={r.githubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 inline-block text-sm text-cyan-glow hover:underline"
                >
                  GitHub release<span className="sr-only"> for v{r.version} (opens in a new tab)</span>
                </a>
              </Card>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
