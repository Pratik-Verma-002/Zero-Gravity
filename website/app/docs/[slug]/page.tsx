import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { DocsNav, type DocNavItem } from "@/components/DocsNav";
import { Icon } from "@/components/Icon";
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

/** Renders `code` spans written with backticks in the doc text. */
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={i} className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[0.92em] text-cyan-glow">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}

export default async function DocPageView({ params }: Props) {
  const { slug } = await params;
  const doc = getDoc(slug);
  if (!doc) notFound();

  const items: DocNavItem[] = docPages.map((d) => ({
    slug: d.slug,
    title: d.title,
    summary: d.summary,
    haystack: [d.title, d.summary, ...d.blocks.map((b) => (b.type === "list" ? b.items.join(" ") : b.text))].join(" ").toLowerCase(),
  }));
  const index = docPages.findIndex((d) => d.slug === slug);
  const prev = index > 0 ? docPages[index - 1] : undefined;
  const next = index < docPages.length - 1 ? docPages[index + 1] : undefined;

  return (
    <div className="grid gap-8 lg:grid-cols-[250px_minmax(0,1fr)]">
      <DocsNav items={items} current={slug} />

      <div className="min-w-0 space-y-5">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1.5 text-sm text-slate-400">
            <li>
              <Link href="/" className="hover:text-white">
                Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li>
              <Link href="/docs" className="hover:text-white">
                Docs
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-slate-200">
              {doc.title}
            </li>
          </ol>
        </nav>

        <article className="surface min-w-0 max-w-3xl space-y-4 rounded-3xl p-6 sm:p-10">
          <h1 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">{doc.title}</h1>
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
                    {inline(b.text)}
                  </p>
                );
              case "code":
                return <CodeBlock key={i} code={b.text} />;
              case "list":
                return (
                  <ul key={i} className="list-disc space-y-1.5 pl-5 text-slate-300">
                    {b.items.map((item) => (
                      <li key={item}>{inline(item)}</li>
                    ))}
                  </ul>
                );
            }
          })}
        </article>

        <nav aria-label="Previous and next page" className="grid max-w-3xl gap-3 sm:grid-cols-2">
          {prev ? (
            <Link href={`/docs/${prev.slug}`} className="glass glass-hover flex items-center gap-3 rounded-2xl p-4">
              <Icon name="left" size={18} className="text-cyan-glow" />
              <span>
                <span className="block text-xs text-slate-400">Previous</span>
                <span className="text-sm font-medium text-white">{prev.title}</span>
              </span>
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link href={`/docs/${next.slug}`} className="glass glass-hover flex items-center justify-end gap-3 rounded-2xl p-4 text-right">
              <span>
                <span className="block text-xs text-slate-400">Next</span>
                <span className="text-sm font-medium text-white">{next.title}</span>
              </span>
              <Icon name="right" size={18} className="text-cyan-glow" />
            </Link>
          ) : null}
        </nav>
      </div>
    </div>
  );
}
