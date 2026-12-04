import type { Metadata } from "next";
import { Badge, PageHeader } from "@/components/ui";
import { phases, type PhaseStatus } from "@/lib/roadmap";

export const metadata: Metadata = {
  title: "Roadmap",
  description: "The 14 planned development phases of ZERO GRAVITY.",
  alternates: { canonical: "/roadmap" },
  openGraph: { url: "/roadmap", title: "Roadmap · ZERO GRAVITY" },
};

const label: Record<PhaseStatus, string> = {
  planned: "Planned",
  "in-progress": "In progress",
  completed: "Completed",
};

const dot: Record<PhaseStatus, string> = {
  completed: "bg-[#28c840] shadow-[0_0_14px_rgba(40,200,64,0.6)]",
  "in-progress": "bg-cyan-glow shadow-[0_0_14px_rgba(34,211,238,0.7)] animate-pulse-glow",
  planned: "bg-slate-600",
};

const card: Record<PhaseStatus, string> = {
  completed: "border-emerald-400/25 from-emerald-400/[0.07]",
  "in-progress": "border-cyan-glow/40 from-cyan-glow/[0.12]",
  planned: "border-line from-slate-400/[0.05]",
};

export default function RoadmapPage() {
  return (
    <div className="space-y-10">
      <PageHeader
        eyebrow="Roadmap"
        title="14 phases"
        intro="Phases 1 to 14 are complete. Phase 15 (npm publishing and production release) is in preparation: nothing has been published or deployed."
      />
      <ol className="relative space-y-4 border-l border-line pl-6 sm:pl-8">
        {phases.map((p) => (
          <li key={p.number} className="relative" aria-label={`Phase ${p.number}: ${p.title}, ${label[p.status]}`}>
            <span className={`absolute -left-[31px] top-5 h-3 w-3 rounded-full sm:-left-[39px] ${dot[p.status]}`} aria-hidden="true" />
            <div className={`flex gap-4 rounded-xl border bg-gradient-to-br to-ink-900/80 p-4 ${card[p.status]}`}>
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
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
