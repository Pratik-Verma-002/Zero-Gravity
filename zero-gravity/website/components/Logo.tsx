import Image from "next/image";

export function LogoMark({ size = 30 }: { size?: number }) {
  return (
    <Image
      src="/mark.webp"
      alt=""
      width={size}
      height={size}
      className="shrink-0 rounded-full ring-1 ring-gold/30"
      aria-hidden="true"
    />
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark />
      <span className="text-sm font-semibold tracking-[0.2em] text-white">
        ZERO <span className="text-gold-gradient">GRAVITY</span>
      </span>
    </span>
  );
}
