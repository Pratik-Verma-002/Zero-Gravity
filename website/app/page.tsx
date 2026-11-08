import Link from "next/link";
import { GitHubLink } from "@/components/GitHubLink";
import { Terminal } from "@/components/Terminal";
import { Badge, Card, CodeBlock } from "@/components/ui";
import { features } from "@/lib/features";
import { platforms, verificationLabel } from "@/lib/platforms";
import { site } from "@/lib/site";

const btnPrimary =
  "inline-flex items-center rounded-lg bg-cyan-glow px-5 py-2.5 text-sm font-semibold text-ink-950 transition hover:bg-cyan-300";
const btnSecondary =
  "inline-flex items-center rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-slate-100 transition hover:border-cyan-glow/60";

export default function HomePage() {
  const implemented = features.filter((f) => f.status === "implemented");

  return (
    <div className="space-y-24">
      {/* Hero */}
      <section className="grid items-center gap-10 lg:grid-cols-2" aria-labelledby="hero-title">
        <div className="animate-fade-up">
          <Badge kind="in-progress">Phase 1 in progress · v{site.version}</Badge>
          <h1 id="hero-title" className="mt-5 text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            Code at <span className="text-cyan-glow">zero gravity</span>.
          </h1>
          <p className="mt-5 max-w-xl text-lg text-slate-300">
            {site.name} is an independent AI coding terminal, built in TypeScript to run on Linux, macOS, Windows
            and Android Termux.
          </p>
          <p className="mt-3 max-w-xl text-sm text-slate-400">
            Honest status: this release is the foundation only. There is no AI agent yet. See the roadmap for what
            comes next.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/docs" className={btnPrimary}>
              Read the docs
            </Link>
            <GitHubLink className={btnSecondary}>View on GitHub</GitHubLink>
          </div>
        </div>
        <Terminal />
      </section>

      {/* What exists today */}
      <section aria-labelledby="highlights-title">
        <h2 id="highlights-title" className="text-2xl font-semibold text-white">
          What works today
        </h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {implemented.map((f) => (
            <Card key={f.title}>
              <h3 className="font-medium text-white">{f.title}</h3>
              <p className="mt-2 text-sm text-slate-400">{f.description}</p>
            </Card>
          ))}
        </div>
        <p className="mt-4 text-sm text-slate-400">
          AI providers, the coding agent, file editing and command execution are planned.{" "}
          <Link href="/features" className="text-cyan-glow hover:underline">
            See planned vs. implemented
          </Link>
          .
        </p>
      </section>

      {/* Platforms */}
      <section aria-labelledby="platforms-title">
        <h2 id="platforms-title" className="text-2xl font-semibold text-white">
          Supported platforms
        </h2>
        <p className="mt-2 max-w-2xl text-slate-400">
          Designed for all of these. Only what is marked as tested has been run on a real system.
        </p>
        <ul className="mt-6 grid gap-3 sm:grid-cols-2">
          {platforms.map((p) => (
            <li key={p.name} className="flex items-start justify-between gap-3 rounded-lg border border-line bg-navy-800/50 p-4">
              <div>
                <p className="font-medium text-white">{p.name}</p>
                <p className="mt-1 text-xs text-slate-400">{p.note}</p>
              </div>
              <Badge kind={p.verification}>{verificationLabel[p.verification]}</Badge>
            </li>
          ))}
        </ul>
      </section>

      {/* Install preview */}
      <section aria-labelledby="install-title">
        <h2 id="install-title" className="text-2xl font-semibold text-white">
          Install
        </h2>
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <div>
            <div className="mb-2 flex items-center gap-2">
              <h3 className="font-medium text-white">From npm</h3>
              <Badge kind="soon">Coming soon</Badge>
            </div>
            <CodeBlock code={`npm install -g ${site.npmPackage}`} label="Not published yet" />
          </div>
          <div>
            <div className="mb-2 flex items-center gap-2">
              <h3 className="font-medium text-white">From source</h3>
              <Badge kind="implemented">Available now</Badge>
            </div>
            <CodeBlock code={`cd cli\nnpm install\nnpm run build\nnpm link`} label="Requires Node.js 22+" />
          </div>
        </div>
        <p className="mt-4 text-sm">
          <Link href="/installation" className="text-cyan-glow hover:underline">
            Full instructions for Linux, Termux, Windows and macOS
          </Link>
        </p>
      </section>

      {/* CTA */}
      <section className="rounded-2xl border border-line bg-navy-800/60 p-8 text-center" aria-labelledby="cta-title">
        <h2 id="cta-title" className="text-2xl font-semibold text-white">
          Follow the build
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-slate-400">
          Development happens in the open. Read the documentation or watch the repository.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/docs" className={btnPrimary}>
            Documentation
          </Link>
          <GitHubLink className={btnSecondary}>GitHub</GitHubLink>
        </div>
      </section>
    </div>
  );
}
