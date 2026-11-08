import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-24 text-center">
      <p className="font-mono text-sm text-cyan-glow">404</p>
      <h1 className="mt-3 text-3xl font-semibold text-white">Lost in space</h1>
      <p className="mx-auto mt-3 max-w-md text-slate-400">That page does not exist or has moved.</p>
      <Link
        href="/"
        className="mt-8 inline-flex rounded-lg bg-cyan-glow px-5 py-2.5 text-sm font-semibold text-ink-950 hover:bg-cyan-300"
      >
        Back to home
      </Link>
    </div>
  );
}
