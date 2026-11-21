"use client";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="py-24 text-center">
      <h1 className="text-2xl font-semibold text-white">Something went wrong</h1>
      <p className="mt-2 text-slate-400">An unexpected error occurred while loading this page.</p>
      <button
        type="button"
        onClick={reset}
        className="mt-6 rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-slate-100 hover:border-cyan-glow/60"
      >
        Try again
      </button>
    </div>
  );
}
