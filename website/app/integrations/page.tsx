import type { Metadata } from "next";
import { Icon } from "@/components/Icon";
import { Badge, Card, PageHeader, SectionHeading } from "@/components/ui";
import { availabilityLabel, categoryLabel, integrations, providers, type Availability, type IntegrationCategory } from "@/lib/integrations";

export const metadata: Metadata = {
  title: "Integrations",
  description: "The AI providers and MCP integrations built into ZERO GRAVITY, and how far each one is verified.",
  alternates: { canonical: "/integrations" },
  openGraph: { url: "/integrations", title: "Integrations · ZERO GRAVITY" },
};

const badgeKind: Record<Availability, string> = {
  verified: "verified",
  restricted: "partial",
  "unverified-details": "untested",
  "community-dependent": "untested",
  unavailable: "untested",
};

export default function IntegrationsPage() {
  const categories = [...new Set(integrations.map((i) => i.category))] as IntegrationCategory[];

  return (
    <div className="space-y-14">
      <PageHeader
        eyebrow="Integrations"
        title="Providers and MCP integrations"
        intro="Only what is built into zg 0.1.0. A listing is not a partnership and not a connected service: nothing here is connected until you connect it, and every connection asks for your approval first."
      />

      <section aria-labelledby="providers-title" className="space-y-6">
        <SectionHeading id="providers-title" title="AI providers" intro="Tested with automated tests and local fake servers. No live provider has been tested yet. API keys come from environment variables." />
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {providers.map((p) => (
            <li key={p.name}>
              <Card className="h-full">
                <h3 className="font-medium text-white">{p.name}</h3>
                <p className="mt-2 text-sm text-slate-400">{p.description}</p>
                <p className="mt-2 text-xs text-slate-500">{p.note}</p>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="mcp-title" className="space-y-10">
        <SectionHeading
          id="mcp-title"
          title="MCP integrations catalog"
          intro="MCP support is off until you enable it. The status of each entry comes from the vendor’s own documentation on the date shown; zg has not been run against these services."
        />
        {categories.map((c) => (
          <div key={c} className="space-y-4">
            <h3 className="text-lg font-semibold text-white">{categoryLabel[c]}</h3>
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {integrations
                .filter((i) => i.category === c)
                .map((i) => (
                  <li key={i.id}>
                    <Card className="flex h-full flex-col">
                      <div className="flex items-start justify-between gap-3">
                        <h4 className="font-medium text-white">{i.name}</h4>
                        <Badge kind={badgeKind[i.availability]}>{availabilityLabel[i.availability]}</Badge>
                      </div>
                      <p className="mt-2 flex-1 text-sm text-slate-400">{i.description}</p>
                      <p className="mt-3 text-xs text-slate-500">
                        {i.publisher === "official" ? "Official server" : i.publisher === "community" ? "Community server" : "No server confirmed"} · docs checked {i.checked}
                      </p>
                      <a href={i.docs} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1.5 text-sm text-cyan-glow hover:underline">
                        Vendor documentation
                        <Icon name="external" size={14} />
                        <span className="sr-only"> for {i.name} (opens in a new tab)</span>
                      </a>
                    </Card>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}
