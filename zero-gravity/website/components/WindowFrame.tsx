import type { ReactNode } from "react";

/** The macOS-style red / yellow / green window buttons. Decorative only. */
export function TrafficLights() {
  return (
    <span className="flex shrink-0 items-center gap-2" aria-hidden="true">
      <i className="block h-3 w-3 rounded-full bg-[#ff5f57] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.25)]" />
      <i className="block h-3 w-3 rounded-full bg-[#febc2e] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.25)]" />
      <i className="block h-3 w-3 rounded-full bg-[#28c840] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.25)]" />
    </span>
  );
}

export type Tone = "cyan" | "blue" | "gold" | "slate";

/** Gradient fills for the window body and a matching header tint. */
export const toneStyles: Record<Tone, { body: string; bar: string; border: string; glow: string }> = {
  cyan: {
    body: "bg-gradient-to-br from-cyan-glow/[0.09] via-navy-800/80 to-ink-900/90",
    bar: "bg-gradient-to-r from-cyan-glow/20 to-navy-700/80",
    border: "border-cyan-glow/25 hover:border-cyan-glow/55",
    glow: "hover:shadow-[0_0_40px_-12px_rgba(34,211,238,0.45)]",
  },
  blue: {
    body: "bg-gradient-to-br from-electric/[0.12] via-navy-800/80 to-ink-900/90",
    bar: "bg-gradient-to-r from-electric/25 to-navy-700/80",
    border: "border-electric/25 hover:border-electric/55",
    glow: "hover:shadow-[0_0_40px_-12px_rgba(59,130,246,0.5)]",
  },
  gold: {
    body: "bg-gradient-to-br from-gold/[0.10] via-navy-800/80 to-ink-900/90",
    bar: "bg-gradient-to-r from-gold/20 to-navy-700/80",
    border: "border-gold/25 hover:border-gold/55",
    glow: "hover:shadow-[0_0_40px_-12px_rgba(245,185,66,0.4)]",
  },
  slate: {
    body: "bg-gradient-to-br from-slate-400/[0.07] via-navy-800/70 to-ink-900/90",
    bar: "bg-gradient-to-r from-slate-400/15 to-navy-700/70",
    border: "border-line hover:border-slate-500/60",
    glow: "",
  },
};

interface WindowFrameProps {
  /** Shown centred in the title bar, like a terminal window title. */
  title?: string;
  tone?: Tone;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** Slot at the right of the title bar (for example a copy button). */
  action?: ReactNode;
}

/**
 * A window card in the style of a macOS terminal: filled gradient body and a
 * title bar with red, yellow and green buttons.
 */
export function WindowFrame({ title, tone = "cyan", children, className = "", bodyClassName = "", action }: WindowFrameProps) {
  const t = toneStyles[tone];
  return (
    <div
      className={`min-w-0 overflow-hidden rounded-xl border shadow-[0_10px_40px_-20px_rgba(0,0,0,0.8)] transition duration-300 ${t.border} ${t.glow} ${className}`}
    >
      <div className={`flex items-center gap-3 border-b border-white/5 px-4 py-2.5 ${t.bar}`}>
        <TrafficLights />
        <span className="min-w-0 flex-1 truncate text-center font-mono text-xs text-slate-300/80">{title ?? " "}</span>
        <span className="flex w-[52px] shrink-0 justify-end">{action}</span>
      </div>
      <div className={`${t.body} ${bodyClassName}`}>{children}</div>
    </div>
  );
}
