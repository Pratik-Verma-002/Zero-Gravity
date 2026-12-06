"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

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
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
        state === "copied"
          ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
          : "border-white/12 bg-white/5 text-slate-200 hover:border-cyan-glow/50 hover:text-white"
      }`}
    >
      <Icon name={state === "copied" ? "check" : "copy"} size={13} />
      {state === "copied" ? "Copied" : state === "failed" ? "Select it" : "Copy"}
      <span className="sr-only" role="status" aria-live="polite">
        {state === "copied" ? "Copied to clipboard" : state === "failed" ? "Copy failed, select the text manually" : ""}
      </span>
    </button>
  );
}
