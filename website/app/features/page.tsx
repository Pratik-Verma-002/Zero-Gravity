import type { Metadata } from "next";
import { Badge, Card, PageHeader } from "@/components/ui";
import { features } from "@/lib/features";

export const metadata: Metadata = {
  title: "Features",
  description: "What ZERO GRAVITY can do today, and what is still planned.",
  alternates: { canonical: "/features" },
  openGraph: { url: "/features", title: "Features · ZERO GRAVITY" },
};

export default function FeaturesPage() {
  const implemented = features.filter((f) => f.status === "implemented");
  const planned = features.filter((f) => f.status === "planned");

  return (
    <div className="space-y-12">
      <PageHeader
        eyebrow="Features"
        title="What exists, and what does not yet"
        intro="Version 0.1.0 is the foundation. Anything under “Planned” is not available."
      />

      <section aria-labelledby="impl-title">
        <div className="flex items-center gap-3">
          <h2 id="impl-title" className="text-xl font-semibold text-white">
            Implemented
          </h2>
          <Badge kind="implemented">Available in 0.1.0</Badge>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {implemented.map((f) => (
            <Card key={f.title}>
              <h3 className="font-medium text-white">{f.title}</h3>
              <p className="mt-2 text-sm text-slate-400">{f.description}</p>
            </Card>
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
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {planned.map((f) => (
            <Card key={f.title} className="opacity-90">
              <h3 className="font-medium text-white">{f.title}</h3>
              <p className="mt-2 text-sm text-slate-400">{f.description}</p>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
