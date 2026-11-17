import type { Metadata } from "next";
import { Badge, PageHeader } from "@/components/ui";
import { WindowFrame, type Tone } from "@/components/WindowFrame";
import { features } from "@/lib/features";

export const metadata: Metadata = {
  title: "Features",
  description: "What ZERO GRAVITY can do today, and what is still planned.",
  alternates: { canonical: "/features" },
  openGraph: { url: "/features", title: "Features · ZERO GRAVITY" },
};

const tones: Tone[] = ["cyan", "blue", "gold"];

export default function FeaturesPage() {
  const implemented = features.filter((f) => f.status === "implemented");
  const planned = features.filter((f) => f.status === "planned");

  return (
    <div className="space-y-14">
      <PageHeader
        eyebrow="Features"
        title="What exists, and what does not yet"
        intro="Version 0.1.0 has an interactive chat with streaming AI providers (tested against local fake servers, not yet against the live services). Anything under “Planned” is not available."
      />

      <section aria-labelledby="impl-title">
        <div className="flex items-center gap-3">
          <h2 id="impl-title" className="text-xl font-semibold text-white">
            Implemented
          </h2>
          <Badge kind="implemented">Available in 0.1.0</Badge>
        </div>
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          {implemented.map((f, i) => (
            <WindowFrame key={f.slug} title={`~/zg/${f.slug}`} tone={tones[i % tones.length] ?? "cyan"} className="h-full" bodyClassName="h-full p-5">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-medium text-white">{f.title}</h3>
                <Badge kind="implemented">Implemented</Badge>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{f.description}</p>
            </WindowFrame>
          ))}
        </div>
      </section>

      <section aria-labelledby="planned-title">
        <div className="flex items-center gap-3">
          <h2 id="planned-title" className="text-xl font-semibold text-white">
            Planned
          </h2>
          <Badge kind="planned">Not available yet</Badge>
        </div>
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          {planned.map((f) => (
            <WindowFrame key={f.slug} title={`~/zg/${f.slug} (planned)`} tone="slate" className="h-full opacity-90" bodyClassName="h-full p-5">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-medium text-white">{f.title}</h3>
                <Badge kind="planned">Planned</Badge>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{f.description}</p>
            </WindowFrame>
          ))}
        </div>
      </section>
    </div>
  );
}
