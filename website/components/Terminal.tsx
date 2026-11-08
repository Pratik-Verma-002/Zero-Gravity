/**
 * Static demo. The text is real `zg doctor` output captured on Ubuntu 24.04 x64
 * (v0.1.0), lightly trimmed. It is not an interactive terminal.
 */
const lines: { text: string; tone?: "ok" | "dim" | "cmd" | "bold" }[] = [
  { text: "$ zg doctor", tone: "cmd" },
  { text: "" },
  { text: "  zg doctor", tone: "bold" },
  { text: "" },
  { text: "  ✔ Node.js            v22.23.4 (requires >= 22)", tone: "ok" },
  { text: "  ✔ Operating system   Ubuntu 24.04.5 LTS (linux)", tone: "ok" },
  { text: "  ✔ CPU architecture   x64", tone: "ok" },
  { text: "  • Terminal           interactive, colour level 3, unicode yes", tone: "dim" },
  { text: "  ✔ Config directory   ~/.config/zero-gravity", tone: "ok" },
  { text: "  • Config file        not created yet; defaults in use", tone: "dim" },
  { text: "" },
  { text: "  No problems found.", tone: "ok" },
];

const tone: Record<string, string> = {
  ok: "text-emerald-300",
  dim: "text-slate-400",
  cmd: "text-cyan-glow",
  bold: "text-white font-semibold",
};

export function Terminal() {
  return (
    <figure className="animate-float overflow-hidden rounded-xl border border-line bg-ink-900 shadow-[0_0_60px_-15px_rgba(34,211,238,0.35)]">
      <div className="flex items-center gap-2 border-b border-line bg-navy-800 px-4 py-2.5">
        <span className="h-3 w-3 rounded-full bg-slate-600" aria-hidden="true" />
        <span className="h-3 w-3 rounded-full bg-slate-600" aria-hidden="true" />
        <span className="h-3 w-3 rounded-full bg-slate-600" aria-hidden="true" />
        <figcaption className="ml-2 text-xs text-slate-400">zg doctor: example output (Ubuntu, v0.1.0)</figcaption>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[12.5px] leading-6 sm:text-[13px]" aria-label="Example output of the zg doctor command">
        {lines.map((l, i) => (
          <div key={i} className={l.tone ? tone[l.tone] : "text-slate-200"}>
            {l.text || " "}
          </div>
        ))}
      </pre>
    </figure>
  );
}
