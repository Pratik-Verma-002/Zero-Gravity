import Image from "next/image";
import Link from "next/link";
import { GitHubLink } from "@/components/GitHubLink";
import { Icon, type IconName } from "@/components/Icon";
import { Terminal } from "@/components/Terminal";
import { Badge, Card, CodeBlock, Eyebrow, SectionHeading } from "@/components/ui";
import { features } from "@/lib/features";
import { categoryLabel, integrations, providers } from "@/lib/integrations";
import { platforms, verificationLabel } from "@/lib/platforms";
import { site } from "@/lib/site";

const stats = [
  { value: "1,441", label: "automated tests" },
  { value: "4", label: "runtime dependencies" },
  { value: "8", label: "permission levels" },
  { value: "MIT", label: "licensed" },
];

const coreSlugs: { slug: string; icon: IconName }[] = [
  { slug: "interactive-chat", icon: "terminal" },
  { slug: "task-planning", icon: "route" },
  { slug: "file-system-editing", icon: "layers" },
  { slug: "terminal-execution", icon: "terminal" },
  { slug: "git-integration", icon: "tag" },
  { slug: "memory-sessions", icon: "book" },
];

const extensions = [
  { title: "Skills", body: "14 built-in skills. A skill is guidance for the AI, treated as untrusted text, never as code that runs." },
  { title: "Plugins", body: "Third-party plugins run in a separate process under the Node.js permission model. zg reports honestly how isolated they are." },
  { title: "Custom agents", body: "8 built-in agents, plus your own agent files. Each agent works under the same permission rules as everything else." },
];

const coding = ["analyze", "search", "index", "explain", "debug", "review", "refactor", "test", "docs"];

const securityPoints = [
  "Eight permission levels; every file change, command, Git change and external tool call passes through one engine.",
  "Protected files that the AI cannot change without you approving it.",
  "A hash-chained audit log, so tampering shows up as a broken chain.",
  "Strict, balanced and custom security modes.",
  "API keys come from environment variables or the OS key store and are never written to zg’s config or project files.",
];

export default function HomePage() {
  const verifiedMcp = integrations.filter((i) => i.availability === "verified").length;
  const categories = [...new Set(integrations.map((i) => i.category))];

  return (
    <div className="space-y-24 sm:space-y-32">
      {/* 1. Hero */}
      <section className="relative text-center" aria-labelledby="hero-title">
        <div className="pointer-events-none absolute left-1/2 top-6 -z-10 h-64 w-64 -translate-x-1/2 rounded-full bg-gold/15 blur-[90px] animate-pulse-glow sm:h-96 sm:w-96" aria-hidden="true" />
        <Image
          src="/logo.webp"
          alt="ZERO GRAVITY logo: a glowing black hole with blue and gold accretion rings"
          width={900}
          height={737}
          priority
          sizes="(max-width: 640px) 56vw, 300px"
          className="mx-auto h-auto w-[min(300px,56vw)] animate-float mix-blend-screen"
        />
        <div className="animate-fade-up">
          <Badge kind={site.npmPublished ? "implemented" : "in-progress"}>
            v{site.version}
            {site.npmPublished ? " · on npm" : " · pre-release"}
          </Badge>
          <h1 id="hero-title" className="mx-auto mt-6 max-w-4xl text-4xl font-semibold leading-[1.05] tracking-tight text-white sm:text-6xl lg:text-7xl">
            Your AI Coding Terminal.
            <br />
            <span className="text-gradient">Without Limits.</span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
            An independent AI-powered coding CLI built to understand projects, assist with development, connect tools, and help developers build with confidence.
          </p>
          <div className="mt-9 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
            <Link href="/installation" className="btn btn-primary">
              <Icon name="download" size={16} />
              Install
            </Link>
            <Link href="/docs/getting-started" className="btn btn-glass">
              <Icon name="book" size={16} />
              Documentation
            </Link>
            <GitHubLink className="btn btn-gold">
              <Icon name="github" size={16} />
              GitHub
            </GitHubLink>
          </div>
          <p className="mx-auto mt-6 max-w-xl text-xs leading-relaxed text-slate-400">
            Honest status: AI providers are tested against local fake servers, not yet against the live services. Windows is partially verified; Termux and Intel macOS have not been run.
          </p>
        </div>
      </section>

      {/* 2. Terminal preview */}
      <section aria-labelledby="demo-title" className="mx-auto w-full max-w-3xl">
        <div className="mb-6 text-center">
          <h2 id="demo-title" className="text-2xl font-semibold text-white sm:text-3xl">
            See it run
          </h2>
          <p className="mt-2 text-sm text-slate-400">Real output of zg 0.1.0 from a local test server, not a live AI reply. Captured on Ubuntu 24.04.</p>
        </div>
        <Terminal />
      </section>

      {/* 3. At a glance */}
      <section aria-label="At a glance">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {stats.map((s) => (
            <div key={s.label} className="glass rounded-2xl p-5 text-center">
              <dd className="text-3xl font-semibold text-gold-gradient sm:text-4xl">{s.value}</dd>
              <dt className="mt-1 text-xs uppercase tracking-wider text-slate-400">{s.label}</dt>
            </div>
          ))}
        </dl>
      </section>

      {/* 4. Core features */}
      <section aria-labelledby="core-title" className="space-y-10">
        <SectionHeading
          id="core-title"
          eyebrow="Core features"
          title="Built to work on your project"
          intro="ZERO GRAVITY runs on your computer, talks to the AI provider you choose with your own key, and asks before it changes anything."
        />
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {coreSlugs.map(({ slug, icon }) => {
            const f = features.find((x) => x.slug === slug);
            if (!f) return null;
            return (
              <Card key={slug} className="h-full">
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-cyan-glow/10 text-cyan-glow">
                  <Icon name={icon} size={20} />
                </span>
                <h3 className="mt-4 font-medium text-white">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">{f.description}</p>
              </Card>
            );
          })}
        </div>
        <p className="text-sm text-slate-400">
          <Link href="/features" className="text-cyan-glow hover:underline">
            All features, and what is still planned
          </Link>
        </p>
      </section>

      {/* 5. AI providers */}
      <section aria-labelledby="providers-title" className="space-y-8">
        <SectionHeading
          id="providers-title"
          eyebrow="AI providers"
          title="Bring your own model"
          intro="One interface for five kinds of provider. Switch between them from the chat. Replies stream as they are generated."
        />
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {providers.map((p) => (
            <li key={p.name}>
              <div className="glass h-full rounded-2xl p-4">
                <p className="font-medium text-white">{p.name}</p>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">{p.note}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="text-xs text-slate-400">All providers are tested with automated tests and local fake servers. No live provider has been tested yet.</p>
      </section>

      {/* 6. MCP integrations */}
      <section aria-labelledby="mcp-title" className="grid items-center gap-8 lg:grid-cols-[1fr_1.1fr]">
        <div className="space-y-5">
          <SectionHeading
            id="mcp-title"
            eyebrow="MCP integrations"
            title="Connect your tools, on your terms"
            intro="zg is an MCP client (stdio and Streamable HTTP, using the official SDK). It is off until you turn it on, and you see what a server can access before you approve it."
          />
          <p className="text-sm text-slate-400">
            The built-in catalog lists {integrations.length} services across {categories.length} categories; {verifiedMcp} have connection details read in the vendor’s own documentation. A listing is not a partnership and not a connected service.
          </p>
          <Link href="/integrations" className="btn btn-glass">
            Browse the catalog
            <Icon name="right" size={16} />
          </Link>
        </div>
        <ul className="grid grid-cols-2 gap-3">
          {categories.map((c) => (
            <li key={c} className="glass rounded-2xl p-4">
              <p className="text-sm font-medium text-white">{categoryLabel[c]}</p>
              <p className="mt-1 text-xs text-slate-400">{integrations.filter((i) => i.category === c).map((i) => i.name).join(", ")}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* 7 and 8. Skills, plugins, agents */}
      <section aria-labelledby="ext-title" className="space-y-8">
        <SectionHeading id="ext-title" eyebrow="Extensions" title="Skills, plugins and custom agents" />
        <div className="grid gap-5 md:grid-cols-3">
          {extensions.map((e) => (
            <Card key={e.title} className="h-full">
              <h3 className="font-medium text-white">{e.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">{e.body}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* 9. Advanced coding */}
      <section aria-labelledby="coding-title" className="space-y-6">
        <SectionHeading
          id="coding-title"
          eyebrow="Advanced coding"
          title="Helpers for the daily work"
          intro="Commands that read your project and help with common tasks. Code intelligence is based on text patterns, not a full parser; language servers are optional."
        />
        <ul className="flex flex-wrap gap-2">
          {coding.map((c) => (
            <li key={c} className="glass rounded-full px-4 py-2 font-mono text-sm text-cyan-glow">
              zg {c}
            </li>
          ))}
        </ul>
      </section>

      {/* 10. Security */}
      <section aria-labelledby="sec-title" className="grid gap-8 lg:grid-cols-[1fr_1.2fr]">
        <div className="space-y-4">
          <SectionHeading id="sec-title" eyebrow="Security and permissions" title="You stay in control" />
          <p className="text-slate-300">
            <Icon name="shield" size={20} className="mr-2 inline text-cyan-glow" />
            zg asks before it edits files, runs commands or changes Git. Read how it works.
          </p>
          <Link href="/docs/security" className="btn btn-glass">
            Security documentation
            <Icon name="right" size={16} />
          </Link>
        </div>
        <ul className="surface space-y-3 rounded-2xl p-6 text-sm leading-relaxed text-slate-300">
          {securityPoints.map((p) => (
            <li key={p} className="flex gap-3">
              <Icon name="check" size={16} className="mt-0.5 text-cyan-glow" />
              <span>{p}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* 11. Platforms */}
      <section aria-labelledby="platforms-title" className="space-y-8">
        <SectionHeading
          id="platforms-title"
          eyebrow="Supported platforms"
          title="Designed for everywhere, tested where it says so"
          intro="Only entries marked as verified have been run by an automated test on that platform."
        />
        <ul className="grid gap-3 sm:grid-cols-2">
          {platforms.map((p) => (
            <li key={p.name}>
              <div className="glass flex h-full items-start justify-between gap-3 rounded-2xl p-4">
                <div>
                  <p className="font-medium text-white">{p.name}</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">{p.note}</p>
                </div>
                <Badge kind={p.verification}>{verificationLabel[p.verification]}</Badge>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* 12. Installation preview */}
      <section aria-labelledby="install-title" className="space-y-8">
        <SectionHeading id="install-title" eyebrow="Install" title="One command, then zg" intro="Needs Node.js 22 or newer." />
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <div className="mb-3 flex items-center gap-2">
              <h3 className="font-medium text-white">From npm</h3>
              <Badge kind={site.npmPublished ? "implemented" : "soon"}>{site.npmPublished ? "Published" : "Coming soon"}</Badge>
            </div>
            <CodeBlock code={`npm install -g ${site.npmPackage}\nzg doctor\nzg`} label="Node.js 22+" />
          </div>
          <div>
            <div className="mb-3 flex items-center gap-2">
              <h3 className="font-medium text-white">From source</h3>
              <Badge kind="implemented">Available</Badge>
            </div>
            <CodeBlock code={`cd cli\nnpm install\nnpm run build\nnpm link\nzg`} label="Requires Node.js 22+" />
          </div>
        </div>
        <p className="text-sm">
          <Link href="/installation" className="text-cyan-glow hover:underline">
            Linux, Termux, Windows and macOS instructions
          </Link>
        </p>
      </section>

      {/* 13 and 14. Documentation and GitHub */}
      <section className="glass relative overflow-hidden rounded-[2rem] p-8 text-center sm:p-14" aria-labelledby="cta-title">
        <Eyebrow>Open development</Eyebrow>
        <h2 id="cta-title" className="mt-3 text-2xl font-semibold text-white sm:text-4xl">
          Follow the build
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-slate-300">Development happens in the open. Read the documentation or watch the repository.</p>
        <div className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
          <Link href="/docs" className="btn btn-primary">
            <Icon name="book" size={16} />
            Documentation
          </Link>
          <GitHubLink className="btn btn-gold">
            <Icon name="github" size={16} />
            GitHub
          </GitHubLink>
        </div>
      </section>
    </div>
  );
}
