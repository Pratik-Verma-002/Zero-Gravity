import type { ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import { toneStyles, WindowFrame, type Tone } from "./WindowFrame";

export function PageHeader({ title, intro, eyebrow }: { title: string; intro?: string; eyebrow?: string }) {
  return (
    <div className="animate-fade-up border-b border-line/60 pb-8">
      {eyebrow && <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold">{eyebrow}</p>}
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
  simulated: "border-gold/40 bg-gold/10 text-gold-soft",
  planned: "border-slate-500/40 bg-slate-500/10 text-slate-300",
  untested: "border-slate-500/40 bg-slate-500/10 text-slate-300",
  soon: "border-gold/40 bg-gold/10 text-gold-soft",
};

export function Badge({ kind, children }: { kind: string; children: ReactNode }) {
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

/** A code snippet in a terminal window with a copy button. */
export function CodeBlock({ code, label, copy = true }: { code: string; label?: string; copy?: boolean }) {
  return (
    <WindowFrame title={label ?? "terminal"} tone="blue" action={copy ? <CopyButton text={code} /> : undefined}>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </WindowFrame>
  );
}

/** A gradient-filled card (no window chrome). */
export function Card({ children, className = "", tone = "slate" }: { children: ReactNode; className?: string; tone?: Tone }) {
  const t = toneStyles[tone];
  return (
    <div className={`rounded-xl border p-5 transition duration-300 ${t.body} ${t.border} ${t.glow} ${className}`}>{children}</div>
  );
}
