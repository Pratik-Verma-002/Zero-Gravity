import type { Metadata } from "next";
import { Badge, PageHeader } from "@/components/ui";
import { phases, type PhaseStatus } from "@/lib/roadmap";

export const metadata: Metadata = {
  title: "Roadmap",
  description: "The 15 planned development phases of ZERO GRAVITY.",
  alternates: { canonical: "/roadmap" },
  openGraph: { url: "/roadmap", title: "Roadmap · ZERO GRAVITY" },
};

const label: Record<PhaseStatus, string> = {
  planned: "Planned",
  "in-progress": "In progress",
  completed: "Completed",
};

export default function RoadmapPage() {
  return (
    <div className="space-y-10">
      <PageHeader
        eyebrow="Roadmap"
        title="15 phases"
        intro="Phase 1 is in progress. Later phases are an outline and may change."
      />
      <ol className="space-y-3">
        {phases.map((p) => (
          <li
            key={p.number}
            className="flex gap-4 rounded-xl border border-line bg-navy-800/50 p-4"
            aria-label={`Phase ${p.number}: ${p.title}, ${label[p.status]}`}
          >
            <span className="font-mono text-2xl font-semibold text-slate-500" aria-hidden="true">
              {String(p.number).padStart(2, "0")}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-medium text-white">{p.title}</h2>
                <Badge kind={p.status}>{label[p.status]}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-400">{p.summary}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
