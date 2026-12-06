"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { navItems } from "@/lib/nav";
import { repoHref } from "@/lib/site";
import { GitHubLink } from "./GitHubLink";
import { Icon, type IconName } from "./Icon";
import { Logo } from "./Logo";

const icons: Record<string, IconName> = {
  "/": "home",
  "/features": "sparkles",
  "/docs": "book",
  "/installation": "download",
  "/integrations": "plug",
  "/roadmap": "route",
  "/releases": "tag",
};

/** Pages shown as tabs on small screens. Everything else lives in the "More" sheet. */
const tabHrefs = ["/", "/features", "/docs", "/installation"];

function useActive() {
  const pathname = usePathname() ?? "/";
  return (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));
}

export function Header() {
  const pathname = usePathname();
  const isActive = useActive();
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  // Close the sheet whenever the route changes.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const sheet = sheetRef.current;
    sheet?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        moreRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const tabs = navItems.filter((n) => tabHrefs.includes(n.href));
  const more = navItems.filter((n) => !tabHrefs.includes(n.href));
  const moreActive = more.some((n) => isActive(n.href));
  const desktopItems = navItems.filter((n) => n.href !== "/" && n.href !== "/installation");

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:rounded-full focus:bg-navy-700 focus:px-4 focus:py-2 focus:text-white"
      >
        Skip to content
      </a>

      {/* Desktop: floating capsule. */}
      <header className="pointer-events-none fixed inset-x-0 top-4 z-50 hidden justify-center px-4 lg:flex">
        <nav aria-label="Main" className="glass-strong pointer-events-auto flex items-center gap-1 rounded-full p-1.5 pl-4">
          <Link href="/" aria-label="ZERO GRAVITY home" aria-current={pathname === "/" ? "page" : undefined} className="mr-2 rounded-full py-1">
            <Logo />
          </Link>
          {desktopItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive(item.href) ? "page" : undefined}
              className={`rounded-full px-3.5 py-2 text-sm transition-colors ${
                isActive(item.href) ? "bg-white/12 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]" : "text-slate-300 hover:bg-white/8 hover:text-white"
              }`}
            >
              {item.label}
            </Link>
          ))}
          <GitHubLink className="ml-1 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm text-gold-soft transition-colors hover:bg-gold/10">
            <Icon name="github" size={16} />
            GitHub
          </GitHubLink>
          <Link href="/installation" aria-current={isActive("/installation") ? "page" : undefined} className="btn btn-primary ml-1 !px-5 !py-2">
            <Icon name="download" size={16} />
            Install
          </Link>
        </nav>
      </header>

      {/* Small screens: slim top bar. */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-40 px-3 pt-safe lg:hidden">
        <div className="glass-strong pointer-events-auto mx-auto flex h-12 max-w-md items-center justify-between rounded-full pl-4 pr-1.5">
          <Link href="/" aria-label="ZERO GRAVITY home">
            <Logo />
          </Link>
          {repoHref() ? (
            <GitHubLink className="grid h-9 w-9 place-items-center rounded-full text-gold-soft hover:bg-gold/10">
              <Icon name="github" size={18} />
              <span className="sr-only">GitHub</span>
            </GitHubLink>
          ) : null}
        </div>
      </header>

      {/* Small screens: floating tab bar. */}
      <nav aria-label="Primary" className="pointer-events-none fixed inset-x-0 bottom-0 z-50 px-3 pb-safe lg:hidden">
        <ul className="glass-strong pointer-events-auto mx-auto grid max-w-md grid-cols-5 gap-1 rounded-[1.75rem] p-1.5">
          {tabs.map((item) => {
            const active = isActive(item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex flex-col items-center gap-0.5 rounded-[1.25rem] px-1 py-2 text-[11px] font-medium transition-colors ${
                    active ? "bg-cyan-glow/15 text-cyan-glow shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]" : "text-slate-300 active:bg-white/10"
                  }`}
                >
                  <Icon name={icons[item.href] ?? "home"} size={20} />
                  {item.label}
                </Link>
              </li>
            );
          })}
          <li>
            <button
              ref={moreRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-controls="more-sheet"
              onClick={() => setOpen((v) => !v)}
              className={`flex w-full flex-col items-center gap-0.5 rounded-[1.25rem] px-1 py-2 text-[11px] font-medium transition-colors ${
                moreActive || open ? "bg-cyan-glow/15 text-cyan-glow shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]" : "text-slate-300 active:bg-white/10"
              }`}
            >
              <Icon name={open ? "x" : "more"} size={20} />
              More
            </button>
          </li>
        </ul>
      </nav>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button type="button" aria-label="Close menu" className="absolute inset-0 cursor-default bg-ink-950/60" onClick={() => setOpen(false)} />
          <div
            ref={sheetRef}
            id="more-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="More pages"
            className="glass-strong animate-fade-up sheet-pos absolute inset-x-3 mx-auto max-w-md rounded-3xl p-2"
          >
            <ul className="grid gap-1">
              {more.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={isActive(item.href) ? "page" : undefined}
                    className={`flex items-center gap-3 rounded-2xl px-4 py-3 text-base ${
                      isActive(item.href) ? "bg-cyan-glow/15 text-cyan-glow" : "text-slate-100 active:bg-white/10"
                    }`}
                  >
                    <Icon name={icons[item.href] ?? "home"} size={20} />
                    {item.label}
                  </Link>
                </li>
              ))}
              <li>
                <GitHubLink className="flex items-center gap-3 rounded-2xl px-4 py-3 text-base text-gold-soft active:bg-white/10">
                  <Icon name="github" size={20} />
                  GitHub
                </GitHubLink>
              </li>
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
