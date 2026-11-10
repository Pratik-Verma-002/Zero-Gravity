"use client";

import { useEffect, useRef, useState } from "react";

type State = "idle" | "copied" | "failed";

/** Copies text to the clipboard. Falls back to a visible hint if the browser blocks it. */
export function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<State>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="rounded-md border border-white/10 px-2 py-0.5 text-[11px] text-slate-300 transition hover:border-cyan-glow/50 hover:text-white"
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Select it" : "Copy"}
      <span className="sr-only" role="status" aria-live="polite">
        {state === "copied" ? "Copied to clipboard" : state === "failed" ? "Copy failed, select the text manually" : ""}
      </span>
    </button>
  );
}
