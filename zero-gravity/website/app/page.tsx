import Image from "next/image";
import Link from "next/link";
import { GitHubLink } from "@/components/GitHubLink";
import { Terminal } from "@/components/Terminal";
import { Badge, Card, CodeBlock } from "@/components/ui";
import { WindowFrame, type Tone } from "@/components/WindowFrame";
import { features } from "@/lib/features";
import { platforms, verificationLabel } from "@/lib/platforms";
import { site } from "@/lib/site";

const btnPrimary =
  "inline-flex items-center justify-center rounded-lg bg-gradient-to-r from-cyan-glow to-electric px-6 py-3 text-sm font-semibold text-ink-950 shadow-[0_0_30px_-8px_rgba(34,211,238,0.7)] transition hover:brightness-110";
const btnSecondary =
  "inline-flex items-center justify-center rounded-lg border border-gold/40 bg-gold/5 px-6 py-3 text-sm font-semibold text-gold-soft transition hover:border-gold/70 hover:bg-gold/10";

const stats = [
  { value: "8", label: "slash commands" },
  { value: "3", label: "runtime dependencies" },
  { value: "0", label: "native modules" },
  { value: "MIT", label: "licensed" },
];

const tones: Tone[] = ["cyan", "blue", "gold"];

export default function HomePage() {
  const implemented = features.filter((f) => f.status === "implemented");

  return (
    <div className="space-y-24 sm:space-y-28">
      {/* Hero */}
      <section className="relative text-center" aria-labelledby="hero-title">
        <div className="pointer-events-none absolute left-1/2 top-24 -z-10 h-72 w-72 -translate-x-1/2 rounded-full bg-gold/15 blur-[90px] animate-pulse-glow sm:h-96 sm:w-96" aria-hidden="true" />
        <div>
          <Image
            src="/logo.webp"
            alt="ZERO GRAVITY logo: a glowing black hole with blue and gold accretion rings"
            width={900}
            height={737}
            priority
            sizes="(max-width: 640px) 80vw, 440px"
            className="mx-auto h-auto w-[min(440px,82vw)] animate-float mix-blend-screen"
          />
        </div>
        <div className="animate-fade-up">
          <Badge kind={site.npmPublished ? "implemented" : "in-progress"}>v{site.version}{site.npmPublished ? " · on npm" : " · pre-release"}</Badge>
          <h1 id="hero-title" className="mx-auto mt-5 max-w-3xl text-4xl font-semibold tracking-tight text-white sm:text-6xl">
            An independent <span className="text-gradient">AI coding terminal</span>
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-slate-300">
            {site.name} is built in TypeScript to run on Linux, macOS, Windows and Android Termux. Run <code className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[0.95em] text-cyan-glow">zg</code> for
            an interactive terminal chat.
          </p>
          <p className="mx-auto mt-3 max-w-xl text-sm text-slate-400">
            Honest status: five AI providers are implemented and tested against local fake servers. They have not yet been tested against the live services, and there is no coding agent yet.
          </p>
          <div className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
            <Link href="/docs/getting-started" className={btnPrimary}>
              Get started
            </Link>
            <GitHubLink className={btnSecondary}>View on GitHub</GitHubLink>
          </div>
        </div>
      </section>

      {/* Terminal demo */}
      <section aria-labelledby="demo-title" className="mx-auto w-full max-w-3xl">
        <div className="mb-5 text-center">
          <h2 id="demo-title" className="text-2xl font-semibold text-white">
            See it run
          </h2>
          <p className="mt-2 text-sm text-slate-400">Real output from the current build, captured on Ubuntu 24.04.</p>
        </div>
        <Terminal />
      </section>

      {/* Stats */}
      <section aria-label="At a glance">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {stats.map((s) => (
            <div key={s.label} className="rounded-xl border border-line bg-gradient-to-b from-navy-700/50 to-ink-900/80 p-4 text-center">
              <dd className="text-3xl font-semibold text-gold-gradient">{s.value}</dd>
              <dt className="mt-1 text-xs uppercase tracking-wider text-slate-400">{s.label}</dt>
            </div>
          ))}
        </dl>
      </section>

      {/* What works today */}
      <section aria-labelledby="highlights-title">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold">Implemented</p>
        <h2 id="highlights-title" className="mt-2 text-2xl font-semibold text-white sm:text-3xl">
          What works today
        </h2>
        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {implemented.map((f, i) => (
            <WindowFrame key={f.slug} title={`~/zg/${f.slug}`} tone={tones[i % tones.length] ?? "cyan"} className="h-full" bodyClassName="h-full p-5">
              <h3 className="font-medium text-white">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{f.description}</p>
            </WindowFrame>
          ))}
        </div>
        <p className="mt-6 text-sm text-slate-400">
          The coding agent, file editing and command execution are planned and not available yet.{" "}
          <Link href="/features" className="text-cyan-glow hover:underline">
            See planned vs. implemented
          </Link>
          .
        </p>
      </section>

      {/* Platforms */}
      <section aria-labelledby="platforms-title">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold">Platforms</p>
        <h2 id="platforms-title" className="mt-2 text-2xl font-semibold text-white sm:text-3xl">
          Designed for everywhere, tested where it says so
        </h2>
        <p className="mt-2 max-w-2xl text-slate-400">Only entries marked as tested have been run on a real system.</p>
        <ul className="mt-8 grid gap-3 sm:grid-cols-2">
          {platforms.map((p) => (
            <li key={p.name}>
              <Card tone={p.verification === "verified" ? "cyan" : "slate"} className="flex h-full items-start justify-between gap-3">
                <div>
                  <p className="font-medium text-white">{p.name}</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">{p.note}</p>
                </div>
                <Badge kind={p.verification}>{verificationLabel[p.verification]}</Badge>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      {/* Install */}
      <section aria-labelledby="install-title">
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold">Install</p>
        <h2 id="install-title" className="mt-2 text-2xl font-semibold text-white sm:text-3xl">
          Run it from source today
        </h2>
        <div className="mt-8 grid gap-6 lg:grid-cols-2">
          <div>
            <div className="mb-3 flex items-center gap-2">
              <h3 className="font-medium text-white">From source</h3>
              <Badge kind="implemented">Available now</Badge>
            </div>
            <CodeBlock code={`cd cli\nnpm install\nnpm run build\nnpm link\nzg`} label="Requires Node.js 22+" />
          </div>
          <div>
            <div className="mb-3 flex items-center gap-2">
              <h3 className="font-medium text-white">From npm</h3>
              <Badge kind={site.npmPublished ? "implemented" : "soon"}>{site.npmPublished ? "Published" : "Coming soon"}</Badge>
            </div>
            <CodeBlock code={`npm install -g ${site.npmPackage}`} label={site.npmPublished ? "Requires Node.js 22+" : "Not published yet"} />
          </div>
        </div>
        <p className="mt-5 text-sm">
          <Link href="/installation" className="text-cyan-glow hover:underline">
            Full instructions for Linux, Termux, Windows and macOS
          </Link>
        </p>
      </section>

      {/* CTA */}
      <section
        className="relative overflow-hidden rounded-2xl border border-gold/20 bg-gradient-to-br from-gold/[0.08] via-navy-800/70 to-electric/[0.10] p-8 text-center sm:p-12"
        aria-labelledby="cta-title"
      >
        <h2 id="cta-title" className="text-2xl font-semibold text-white sm:text-3xl">
          Follow the build
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-slate-300">Development happens in the open. Read the documentation or watch the repository.</p>
        <div className="mt-7 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
          <Link href="/docs" className={btnPrimary}>
            Documentation
          </Link>
          <GitHubLink className={btnSecondary}>GitHub</GitHubLink>
        </div>
      </section>
    </div>
  );
}
