import type { Metadata } from "next";
import { Badge, CodeBlock, PageHeader } from "@/components/ui";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Installation",
  description: "How to install ZERO GRAVITY on Linux, Termux, Windows and macOS.",
  alternates: { canonical: "/installation" },
  openGraph: { url: "/installation", title: "Installation · ZERO GRAVITY" },
};

const pkg = site.npmPackage;

const targets = [
  { name: "Ubuntu / Linux", label: "bash", code: `npm install -g ${pkg}` },
  {
    name: "Android (Termux)",
    label: "Termux",
    code: `pkg update\npkg install nodejs-lts\nnpm install -g ${pkg}`,
  },
  {
    name: "Windows",
    label: "PowerShell (install Node.js 22+ first)",
    code: `npm install -g ${pkg}`,
  },
  {
    name: "macOS",
    label: "Terminal (install Node.js 22+ first)",
    code: `npm install -g ${pkg}`,
  },
];

export default function InstallationPage() {
  return (
    <div className="space-y-12">
      <PageHeader
        eyebrow="Installation"
        title="Install ZERO GRAVITY"
        intro="Requires Node.js 22 or newer. No native dependencies, Bash, systemd or Docker needed."
      />

      <section aria-labelledby="source-title">
        <div className="flex items-center gap-3">
          <h2 id="source-title" className="text-xl font-semibold text-white">
            From source
          </h2>
          <Badge kind="implemented">Available now</Badge>
        </div>
        <p className="mt-2 text-sm text-slate-400">
          Works the same on every platform that has Node.js 22+ and git. On Windows use PowerShell; on Termux run{" "}
          <code className="font-mono text-slate-200">pkg install git nodejs-lts</code> first.
        </p>
        <div className="mt-4">
          <CodeBlock
            label="Development install"
            code={`git clone <repository-url> zero-gravity\ncd zero-gravity/cli\nnpm install\nnpm run build\nnpm link\nzg doctor\nzg`}
          />
        </div>
      </section>

      <section aria-labelledby="npm-title">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="npm-title" className="text-xl font-semibold text-white">
            From npm
          </h2>
          <Badge kind={site.npmPublished ? "implemented" : "soon"}>
            {site.npmPublished ? "Published" : "Coming soon"}
          </Badge>
        </div>
        {!site.npmPublished && (
          <p className="mt-2 max-w-2xl rounded-lg border border-amber-400/30 bg-amber-400/5 p-3 text-sm text-amber-200">
            The package is not published yet and the name <code className="font-mono">{pkg}</code> is provisional
            (availability not verified). These commands will not work until the first release.
          </p>
        )}
        <div className="mt-5 grid gap-5 md:grid-cols-2">
          {targets.map((t) => (
            <div key={t.name} className="min-w-0">
              <h3 className="mb-2 font-medium text-white">{t.name}</h3>
              <CodeBlock code={t.code} label={t.label} />
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="verify-title">
        <h2 id="verify-title" className="text-xl font-semibold text-white">
          Verify, then start chatting
        </h2>
        <p className="mt-2 text-sm text-slate-400">
          Running <code className="font-mono text-slate-200">zg</code> opens the interactive chat. Choose a provider with <code className="font-mono text-slate-200">zg provider</code> and set its API key in an environment variable first; with none selected, the chat says so instead of replying.
        </p>
        <div className="mt-4">
          <CodeBlock code={`zg --version\nzg doctor\nzg`} />
        </div>
      </section>
    </div>
  );
}
