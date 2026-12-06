import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Card, PageHeader } from "@/components/ui";
import { docPages } from "@/lib/docs";

export const metadata: Metadata = {
  title: "Documentation",
  description: "Documentation for ZERO GRAVITY: getting started, commands, configuration and more.",
  alternates: { canonical: "/docs" },
  openGraph: { url: "/docs", title: "Documentation · ZERO GRAVITY" },
};

export default function DocsIndexPage() {
  return (
    <div className="space-y-10">
      <PageHeader eyebrow="Documentation" title="Docs" intro="Everything about version 0.1.0: the interactive chat, commands, configuration and troubleshooting." />
      <div className="grid gap-4 sm:grid-cols-2">
        {docPages.map((d) => (
          <Link key={d.slug} href={`/docs/${d.slug}`} className="block">
            <Card tone="blue" className="h-full">
              <h2 className="flex items-center justify-between font-medium text-white">{d.title}<Icon name="right" size={16} className="text-cyan-glow" /></h2>
              <p className="mt-2 text-sm text-slate-400">{d.summary}</p>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
