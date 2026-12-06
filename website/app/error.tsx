"use client";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="grid place-items-center py-16">
      <div className="glass max-w-md rounded-[2rem] p-10 text-center">
        <h1 className="text-2xl font-semibold text-white">Something went wrong</h1>
        <p className="mt-2 text-slate-300">An unexpected error occurred while loading this page.</p>
        <button type="button" onClick={reset} className="btn btn-glass mt-6">
          Try again
        </button>
      </div>
    </div>
  );
}
