import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CodeBlock } from "@/components/ui";
import { docPages, getDoc } from "@/lib/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return docPages.map((d) => ({ slug: d.slug }));
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const doc = getDoc(slug);
  if (!doc) return {};
  return {
    title: doc.title,
    description: doc.summary,
    alternates: { canonical: `/docs/${doc.slug}` },
    openGraph: { url: `/docs/${doc.slug}`, title: `${doc.title} · ZERO GRAVITY` },
  };
}

export default async function DocPageView({ params }: Props) {
  const { slug } = await params;
  const doc = getDoc(slug);
  if (!doc) notFound();

  return (
    <div className="grid gap-10 lg:grid-cols-[220px_1fr]">
      <nav aria-label="Documentation" className="lg:sticky lg:top-24 lg:self-start">
        <ul className="flex flex-wrap gap-2 lg:flex-col lg:gap-1">
          {docPages.map((d) => (
            <li key={d.slug}>
              <Link
                href={`/docs/${d.slug}`}
                aria-current={d.slug === slug ? "page" : undefined}
                className={`block rounded-md px-3 py-1.5 text-sm ${
                  d.slug === slug ? "bg-navy-700 text-cyan-glow" : "text-slate-400 hover:text-white"
                }`}
              >
                {d.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <article className="min-w-0 max-w-3xl space-y-4">
        <h1 className="text-3xl font-semibold tracking-tight text-white">{doc.title}</h1>
        {doc.blocks.map((b, i) => {
          switch (b.type) {
            case "h":
              return (
                <h2 key={i} className="pt-4 text-xl font-semibold text-white">
                  {b.text}
                </h2>
              );
            case "p":
              return (
                <p key={i} className="leading-relaxed text-slate-300">
                  {b.text}
                </p>
              );
            case "code":
              return <CodeBlock key={i} code={b.text} />;
            case "list":
              return (
                <ul key={i} className="list-disc space-y-1.5 pl-5 text-slate-300">
                  {b.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              );
          }
        })}
      </article>
    </div>
  );
}
