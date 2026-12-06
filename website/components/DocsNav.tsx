"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { Icon } from "./Icon";

export interface DocNavItem {
  slug: string;
  title: string;
  summary: string;
  /** Lower-cased text of the whole page, used only for search. */
  haystack: string;
}

function List({ items, current }: { items: DocNavItem[]; current: string }) {
  const [query, setQuery] = useState("");
  const id = useId();
  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((d) => d.haystack.includes(q)) : items;

  return (
    <div>
      <label htmlFor={id} className="sr-only">
        Search the documentation
      </label>
      <div className="relative">
        <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          id={id}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search docs"
          autoComplete="off"
          className="w-full rounded-full border border-white/10 bg-ink-950/60 py-2 pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-cyan-glow/60 focus:outline-none"
        />
      </div>
      <ul className="mt-3 space-y-1">
        {shown.map((d) => (
          <li key={d.slug}>
            <Link
              href={`/docs/${d.slug}`}
              aria-current={d.slug === current ? "page" : undefined}
              className={`block rounded-xl px-3 py-2 text-sm transition-colors ${
                d.slug === current ? "bg-cyan-glow/15 text-cyan-glow" : "text-slate-300 hover:bg-white/8 hover:text-white"
              }`}
            >
              {d.title}
            </Link>
          </li>
        ))}
        {shown.length === 0 && (
          <li className="px-3 py-2 text-sm text-slate-400" role="status">
            No page matches “{query}”.
          </li>
        )}
      </ul>
    </div>
  );
}

/** Glass sidebar on large screens; a collapsible panel on small screens. */
export function DocsNav({ items, current }: { items: DocNavItem[]; current: string }) {
  return (
    <nav aria-label="Documentation" className="lg:sticky lg:top-28 lg:self-start">
      <details className="glass rounded-2xl lg:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium text-white">
          Documentation menu
          <Icon name="right" size={16} />
        </summary>
        <div className="px-3 pb-3">
          <List items={items} current={current} />
        </div>
      </details>
      <div className="glass hidden rounded-2xl p-3 lg:block">
        <List items={items} current={current} />
      </div>
    </nav>
  );
}
