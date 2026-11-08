import type { Metadata } from "next";
import { GitHubLink } from "@/components/GitHubLink";
import { Card, PageHeader } from "@/components/ui";
import { releases } from "@/lib/releases";

export const metadata: Metadata = {
  title: "Releases",
  description: "ZERO GRAVITY release history.",
  alternates: { canonical: "/releases" },
  openGraph: { url: "/releases", title: "Releases · ZERO GRAVITY" },
};

export default function ReleasesPage() {
  return (
    <div className="space-y-10">
      <PageHeader eyebrow="Releases" title="Release history" intro="Every entry here links to a real GitHub release." />

      {releases.length === 0 ? (
        <Card>
          <h2 className="font-medium text-white">No releases yet</h2>
          <p className="mt-2 text-sm text-slate-400">
            Version 0.1.0 is in development and has not been released. Releases will be listed here once published.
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
