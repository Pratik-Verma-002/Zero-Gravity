import Link from "next/link";
import { navItems } from "@/lib/nav";
import { site } from "@/lib/site";
import { GitHubLink } from "./GitHubLink";
import { Logo } from "./Logo";

export function Footer() {
  return (
    <footer className="mt-24 border-t border-line/70 bg-gradient-to-b from-ink-900/60 to-ink-950">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 sm:px-6 md:grid-cols-[1.5fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-3 max-w-sm text-sm text-slate-400">
            {site.tagline} Early development: version {site.version}. Interactive chat with streaming AI providers; not yet tested against live services.
          </p>
        </div>
        <nav aria-label="Footer">
          <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-500">Explore</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {navItems.map((item) => (
              <li key={item.href}>
                <Link href={item.href} className="text-slate-300 hover:text-white">
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-500">Project</h2>
          <ul className="mt-3 space-y-2 text-sm">
            <li>
              <GitHubLink className="text-slate-300 hover:text-white">GitHub repository</GitHubLink>
            </li>
            <li>
              <GitHubLink path="/issues" className="text-slate-300 hover:text-white">
                Report an issue
              </GitHubLink>
            </li>
          </ul>
        </div>
      </div>
      <div className="border-t border-line/50 py-4 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} ZERO GRAVITY contributors. MIT licensed.
      </div>
    </footer>
  );
}
