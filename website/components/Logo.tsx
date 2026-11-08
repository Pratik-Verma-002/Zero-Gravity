export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="shrink-0">
      <ellipse cx="32" cy="32" rx="24" ry="9" transform="rotate(-25 32 32)" fill="none" stroke="#22d3ee" strokeWidth="3.5" />
      <circle cx="32" cy="32" r="8" fill="#3b82f6" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark />
      <span className="text-sm font-semibold tracking-[0.2em] text-white">ZERO GRAVITY</span>
    </span>
  );
}
