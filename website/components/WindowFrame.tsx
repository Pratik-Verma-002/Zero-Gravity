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

/** Tints for the title bar and the soft glow of a card. The glass itself comes from the .glass class. */
export const toneStyles: Record<Tone, { bar: string; glow: string; text: string }> = {
  cyan: { bar: "bg-cyan-glow/[0.08]", glow: "shadow-[0_0_80px_-40px_rgba(34,211,238,0.6)]", text: "text-cyan-glow" },
  blue: { bar: "bg-electric/[0.1]", glow: "shadow-[0_0_80px_-40px_rgba(59,130,246,0.6)]", text: "text-electric" },
  gold: { bar: "bg-gold/[0.08]", glow: "shadow-[0_0_80px_-40px_rgba(245,185,66,0.5)]", text: "text-gold" },
  slate: { bar: "bg-white/[0.04]", glow: "", text: "text-slate-300" },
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
  /** Code and terminal bodies are solid so their text stays readable. */
  solidBody?: boolean;
}

/**
 * A glass window in the style of a macOS terminal: a translucent frame with a
 * title bar and red, yellow and green buttons. Terminal and code bodies use a solid
 * dark surface (solidBody) so the text never depends on what is behind the glass.
 */
export function WindowFrame({ title, tone = "cyan", children, className = "", bodyClassName = "", action, solidBody = false }: WindowFrameProps) {
  const t = toneStyles[tone];
  return (
    <div className={`glass min-w-0 overflow-hidden rounded-2xl ${t.glow} ${className}`}>
      <div className={`flex items-center gap-3 border-b border-white/[0.06] px-4 py-2.5 ${t.bar}`}>
        <TrafficLights />
        <span className="min-w-0 flex-1 truncate text-center font-mono text-xs text-slate-300/80">{title ?? " "}</span>
        <span className="flex min-w-[52px] shrink-0 justify-end">{action}</span>
      </div>
      <div className={`${solidBody ? "bg-ink-950/80" : ""} ${bodyClassName}`}>{children}</div>
    </div>
  );
}
