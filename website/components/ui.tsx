import type { ReactNode } from "react";

export function PageHeader({ title, intro, eyebrow }: { title: string; intro?: string; eyebrow?: string }) {
  return (
    <div className="animate-fade-up border-b border-line/60 pb-8">
      {eyebrow && <p className="text-xs font-semibold uppercase tracking-[0.25em] text-cyan-glow">{eyebrow}</p>}
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white sm:text-4xl">{title}</h1>
      {intro && <p className="mt-3 max-w-2xl text-slate-400">{intro}</p>}
    </div>
  );
}

const badgeStyles: Record<string, string> = {
  implemented: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  completed: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  verified: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  "in-progress": "border-cyan-glow/40 bg-cyan-glow/10 text-cyan-glow",
  simulated: "border-amber-400/40 bg-amber-400/10 text-amber-300",
  planned: "border-slate-500/40 bg-slate-500/10 text-slate-300",
  untested: "border-slate-500/40 bg-slate-500/10 text-slate-300",
  soon: "border-amber-400/40 bg-amber-400/10 text-amber-300",
};

export function Badge({ kind, children }: { kind: keyof typeof badgeStyles | string; children: ReactNode }) {
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        badgeStyles[kind] ?? badgeStyles["planned"]
      }`}
    >
      {children}
    </span>
  );
}

export function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-ink-900">
      {label && <div className="border-b border-line px-4 py-1.5 text-xs text-slate-400">{label}</div>}
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-line bg-navy-800/60 p-5 transition-colors hover:border-cyan-glow/40 ${className}`}>
      {children}
    </div>
  );
}
