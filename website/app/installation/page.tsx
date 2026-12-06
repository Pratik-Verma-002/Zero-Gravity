import type { Metadata } from "next";
import { Badge, CodeBlock, PageHeader, SectionHeading } from "@/components/ui";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Installation",
  description: "How to install ZERO GRAVITY on Linux, Termux, Windows and macOS, and how to update or remove it.",
  alternates: { canonical: "/installation" },
  openGraph: { url: "/installation", title: "Installation · ZERO GRAVITY" },
};

const pkg = site.npmPackage;

interface Target {
  id: string;
  name: string;
  status: "verified" | "partial" | "untested";
  statusLabel: string;
  note: string;
  label: string;
  code: string;
}

const targets: Target[] = [
  {
    id: "termux",
    name: "Android (Termux)",
    status: "untested",
    statusLabel: "Not yet run in Termux",
    note: "All runtime dependencies are plain JavaScript, so no compiler is needed. Do not use sudo.",
    label: "Termux",
    code: `pkg update\npkg install nodejs-lts git\nnpm install -g ${pkg}\nzg doctor`,
  },
  {
    id: "ubuntu",
    name: "Ubuntu",
    status: "verified",
    statusLabel: "Verified in CI",
    note: "Install Node.js 22 or newer first (NodeSource, nvm or your distribution). If npm install -g fails with EACCES, do not use sudo: give npm a prefix in your home folder.",
    label: "bash",
    code: `npm install -g ${pkg}\n\n# only if you get EACCES:\nnpm config set prefix ~/.npm-global\necho 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.bashrc\nsource ~/.bashrc`,
  },
  {
    id: "debian",
    name: "Debian",
    status: "untested",
    statusLabel: "Not yet run on Debian",
    note: "Expected to behave like Ubuntu. Same steps.",
    label: "bash",
    code: `npm install -g ${pkg}\nzg doctor`,
  },
  {
    id: "linux",
    name: "Other Linux",
    status: "untested",
    statusLabel: "Not yet run",
    note: "Needs Node.js 22+ and npm. Alpine and other musl systems have not been run.",
    label: "bash",
    code: `npm install -g ${pkg}\nzg doctor`,
  },
  {
    id: "powershell",
    name: "Windows PowerShell",
    status: "partial",
    statusLabel: "Partially verified",
    note: "Install Node.js 22+ from nodejs.org first. CI runs the tests and a tarball install on Windows Server through bash; PowerShell itself was not run. If scripts are blocked, run the Set-ExecutionPolicy line yourself or use CMD.",
    label: "PowerShell",
    code: `npm install -g ${pkg}\nzg doctor\n\n# only if scripts are blocked:\nSet-ExecutionPolicy -Scope CurrentUser RemoteSigned\n\n# set an API key for this window (replace the placeholder):\n$env:OPENAI_API_KEY="your-key"`,
  },
  {
    id: "cmd",
    name: "Windows CMD",
    status: "partial",
    statusLabel: "Partially verified",
    note: "Same as PowerShell. In CMD, set a key without quotes.",
    label: "cmd",
    code: `npm install -g ${pkg}\nzg doctor\n\nset OPENAI_API_KEY=your-key`,
  },
  {
    id: "macos",
    name: "macOS",
    status: "verified",
    statusLabel: "Verified on Apple Silicon (CI)",
    note: "Install Node.js 22+ (nodejs.org, Homebrew or nvm). Intel Macs have not been run.",
    label: "Terminal",
    code: `npm install -g ${pkg}\nzg doctor`,
  },
];

const toc = [
  { id: "quick", label: "Quick install" },
  ...targets.map((t) => ({ id: t.id, label: t.name })),
  { id: "source", label: "From source" },
  { id: "troubleshooting", label: "Troubleshooting" },
  { id: "updating", label: "Updating" },
  { id: "uninstalling", label: "Uninstalling" },
];

export default function InstallationPage() {
  return (
    <div className="space-y-14">
      <PageHeader eyebrow="Installation" title="Install ZERO GRAVITY" intro="Requires Node.js 22 or newer. No native dependencies, Bash, systemd or Docker needed." />

      <nav aria-label="On this page">
        <ul className="flex flex-wrap gap-2">
          {toc.map((t) => (
            <li key={t.id}>
              <a href={`#${t.id}`} className="btn btn-glass !px-4 !py-2 !text-xs">
                {t.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <section id="quick" aria-labelledby="quick-title" className="scroll-mt-28 space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <SectionHeading id="quick-title" title="Quick install" />
          <Badge kind={site.npmPublished ? "implemented" : "soon"}>{site.npmPublished ? "Published on npm" : "Coming soon"}</Badge>
        </div>
        {!site.npmPublished && (
          <p className="max-w-2xl rounded-2xl border border-amber-400/30 bg-amber-400/5 p-4 text-sm text-amber-200">
            The package <code className="font-mono">{pkg}</code> is not available on npm yet. Use the source install below.
          </p>
        )}
        <CodeBlock label="npm" code={`npm install -g ${pkg}\nzg --version\nzg doctor\nzg`} />
        <p className="text-sm text-slate-400">
          Then choose a provider and set its API key in an environment variable (<code className="font-mono text-slate-200">zg provider</code> shows how). zg never writes keys to its own files.
        </p>
      </section>

      <section aria-labelledby="platforms-title" className="space-y-8">
        <SectionHeading id="platforms-title" eyebrow="By platform" title="Pick your system" />
        <div className="grid gap-6 lg:grid-cols-2">
          {targets.map((t) => (
            <article key={t.id} id={t.id} className="scroll-mt-28 min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg font-semibold text-white">{t.name}</h3>
                <Badge kind={t.status}>{t.statusLabel}</Badge>
              </div>
              <p className="text-sm leading-relaxed text-slate-400">{t.note}</p>
              <CodeBlock label={t.label} code={t.code} />
            </article>
          ))}
        </div>
      </section>

      <section id="source" aria-labelledby="source-title" className="scroll-mt-28 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <SectionHeading id="source-title" title="From source" />
          <Badge kind="implemented">Available now</Badge>
        </div>
        <p className="text-sm text-slate-400">
          Works the same on every platform that has Node.js 22+ and git. On Windows use PowerShell; on Termux run <code className="font-mono text-slate-200">pkg install git nodejs-lts</code> first.
        </p>
        <CodeBlock
          label="Development install"
          code={`git clone https://github.com/Pratik-Verma-002/Zero-Gravity.git\ncd Zero-Gravity/cli\nnpm install\nnpm run build\nnpm link\nzg doctor\nzg`}
        />
      </section>

      <section id="troubleshooting" aria-labelledby="trouble-title" className="scroll-mt-28 space-y-5">
        <SectionHeading id="trouble-title" title="Troubleshooting" />
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="min-w-0 space-y-3">
            <h3 className="font-medium text-white">zg: command not found</h3>
            <p className="text-sm text-slate-400">npm’s global bin folder is not on your PATH. Add the folder npm prints (plus /bin on Linux and macOS).</p>
            <CodeBlock label="bash" code={`npm prefix -g\nexport PATH="$(npm prefix -g)/bin:$PATH"\nhash -r\nzg --version`} />
          </div>
          <div className="min-w-0 space-y-3">
            <h3 className="font-medium text-white">No matching version found (ETARGET)</h3>
            <p className="text-sm text-slate-400">Right after a release the registry or your npm cache may not know the new version yet. Wait a few minutes, then bypass the cache.</p>
            <CodeBlock label="bash" code={`npm cache clean --force\nnpm install -g ${pkg} --prefer-online`} />
          </div>
        </div>
        <p className="text-sm text-slate-400">
          <code className="font-mono text-slate-200">zg doctor</code> reports what zg detected on your machine. It does not certify compatibility.
        </p>
      </section>

      <section id="updating" aria-labelledby="update-title" className="scroll-mt-28 space-y-4">
        <SectionHeading id="update-title" title="Updating" />
        <CodeBlock label="any platform" code={`npm update -g ${pkg}\n# or a specific version:\nnpm install -g ${pkg}@${site.version}`} />
      </section>

      <section id="uninstalling" aria-labelledby="uninstall-title" className="scroll-mt-28 space-y-4">
        <SectionHeading id="uninstall-title" title="Uninstalling" />
        <CodeBlock label="any platform" code={`npm uninstall -g ${pkg}`} />
        <p className="text-sm text-slate-400">
          Your configuration, sessions and memory live in your own config folder (<code className="font-mono text-slate-200">zg config path</code>), not in the package. Updating, reinstalling and uninstalling never delete them. Delete that folder yourself if you want them gone.
        </p>
      </section>
    </div>
  );
}
