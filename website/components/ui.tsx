import type { ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import { toneStyles, WindowFrame, type Tone } from "./WindowFrame";

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold">{children}</p>;
}

export function PageHeader({ title, intro, eyebrow }: { title: string; intro?: string; eyebrow?: string }) {
  return (
    <div className="animate-fade-up border-b border-white/[0.07] pb-8">
      {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-white sm:text-5xl">{title}</h1>
      {intro && <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">{intro}</p>}
    </div>
  );
}

/** A section heading with an eyebrow, used on the long pages. */
export function SectionHeading({ eyebrow, title, intro, id }: { eyebrow?: string; title: string; intro?: string; id: string }) {
  return (
    <div>
      {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
      <h2 id={id} className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-4xl">
        {title}
      </h2>
      {intro && <p className="mt-3 max-w-2xl text-slate-300">{intro}</p>}
    </div>
  );
}

// Status chips stay solid-tinted: a status must be readable at a glance, not glassy.
const badgeStyles: Record<string, string> = {
  implemented: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  completed: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  verified: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  "in-progress": "border-cyan-glow/40 bg-cyan-glow/10 text-cyan-glow",
  partial: "border-gold/40 bg-gold/10 text-gold-soft",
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

/** A command panel: glass frame, platform label, copy button and a solid code body. */
export function CodeBlock({ code, label, copy = true }: { code: string; label?: string; copy?: boolean }) {
  return (
    <WindowFrame title={label ?? "terminal"} tone="blue" solidBody action={copy ? <CopyButton text={code} /> : undefined}>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed text-slate-100" tabIndex={0}>
        <code>{code}</code>
      </pre>
    </WindowFrame>
  );
}

/** A glass card (no window chrome). */
export function Card({ children, className = "", tone = "slate" }: { children: ReactNode; className?: string; tone?: Tone }) {
  return <div className={`glass glass-hover rounded-2xl p-5 ${toneStyles[tone].glow} ${className}`}>{children}</div>;
}
