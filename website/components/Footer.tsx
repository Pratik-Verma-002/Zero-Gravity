import Link from "next/link";
import { navItems } from "@/lib/nav";
import { site } from "@/lib/site";
import { GitHubLink } from "./GitHubLink";
import { Logo } from "./Logo";

const linkClass = "text-slate-300 transition-colors hover:text-white";

export function Footer() {
  return (
    <footer className="main-pad mt-24 px-3 sm:px-6">
      <div className="glass mx-auto max-w-6xl rounded-[2rem]">
        <div className="grid gap-8 px-6 py-10 sm:px-10 md:grid-cols-[1.6fr_1fr_1fr]">
          <div>
            <Logo />
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-slate-400">
              {site.tagline} Version {site.version}. Providers are tested against local fake servers, not yet against the live services.
            </p>
          </div>
          <nav aria-label="Footer">
            <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-500">Explore</h2>
            <ul className="mt-3 space-y-2 text-sm">
              {navItems.map((item) => (
                <li key={item.href}>
                  <Link href={item.href} className={linkClass}>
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
                <GitHubLink className={linkClass}>GitHub repository</GitHubLink>
              </li>
              <li>
                <GitHubLink path="/releases" className={linkClass}>
                  GitHub releases
                </GitHubLink>
              </li>
              <li>
                <GitHubLink path="/issues" className={linkClass}>
                  Report an issue
                </GitHubLink>
              </li>
              <li>
                <GitHubLink path="/blob/main/LICENSE" className={linkClass}>
                  MIT license
                </GitHubLink>
              </li>
              {site.npmPublished && (
                <li>
                  <a href={`https://www.npmjs.com/package/${site.npmPackage}`} target="_blank" rel="noopener noreferrer" className={linkClass}>
                    npm package<span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </li>
              )}
            </ul>
          </div>
        </div>
        <div className="border-t border-white/5 px-6 py-4 text-center text-xs text-slate-500 sm:px-10">
          © {new Date().getFullYear()} ZERO GRAVITY contributors. MIT licensed.
        </div>
      </div>
    </footer>
  );
}
