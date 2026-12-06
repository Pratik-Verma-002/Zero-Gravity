import { WindowFrame } from "./WindowFrame";

/**
 * Static demo, not an interactive terminal. The text is real output from
 * `zg` 0.1.0 captured in a pseudo-terminal on Ubuntu 24.04 x64 against a LOCAL
 * FAKE OpenAI-compatible server (not a real AI provider). Update it by re-capturing, not by hand.
 */
type Tone = "cyan" | "blue" | "gold" | "ok" | "dim" | "bold" | "plain";
type Seg = [text: string, tone?: Tone];
const lines: Seg[][] = [
  [["$ zg", "cyan"]],
  [],
  [["  ━━━", "blue"], ["◉", "gold"], ["━━━", "blue"], ["  ZERO GRAVITY", "cyan"]],
  [["           AI CODING TERMINAL  ·  v0.1.0", "dim"]],
  [],
  [["  ────────────────────────────────────────────────", "dim"]],
  [["  Welcome to Zero Gravity!", "bold"]],
  [],
  [["  Provider   ", "dim"], ["Custom endpoint · fake-model"]],
  [["  Session    ", "dim"], ["Active", "ok"], [" • 6e878ee1", "dim"]],
  [["  Status     ", "dim"], ["Configured, not verified", "gold"], [" (use /connect to check)", "dim"]],
  [["  Streaming  ", "dim"], ["on"]],
  [],
  [["  Type "], ["/help", "gold"], [" to see available commands."]],
  [["  Ctrl+C cancels input or a response, Ctrl+D exits.", "dim"]],
  [],
  [["❯ ", "cyan"], ["hello there"]],
  [],
  [["  ◆ ", "blue"], ["ZERO GRAVITY", "cyan"], ["  Custom endpoint · fake-model", "dim"]],
  [["    Echo of 1 message(s): hello there"]],
  [],
  [["  ✔ ", "ok"], ["Response complete", "ok"], [" · tokens: 9 in · 6 out · 15 total", "dim"]],
  [],
  [["❯ ", "cyan"]],
];

const toneClass: Record<Tone, string> = {
  cyan: "text-cyan-glow",
  blue: "text-electric",
  gold: "text-gold",
  ok: "text-emerald-300",
  dim: "text-slate-500",
  bold: "text-white font-semibold",
  plain: "text-slate-200",
};

export function Terminal() {
  return (
    <WindowFrame title="zg: ZERO GRAVITY 0.1.0 (example output, local test server)" tone="cyan" solidBody className="shadow-[0_0_90px_-30px_rgba(34,211,238,0.5)]">
      <pre
        tabIndex={0}
        className="overflow-x-auto p-4 font-mono text-[11.5px] leading-[1.65] sm:p-5 sm:text-[13px]"
        aria-label="Example output of the zg interactive chat: the startup screen, a message that gets no AI reply because no provider is connected, and the /history command"
      >
        {lines.map((segs, i) => (
          <div key={i} className="whitespace-pre">
            {segs.length === 0
              ? " "
              : segs.map(([text, tone], j) => (
                  <span key={j} className={toneClass[tone ?? "plain"]}>
                    {text}
                  </span>
                ))}
            {i === lines.length - 1 && <span className="animate-blink ml-px inline-block h-[1.1em] w-[0.55em] translate-y-[0.2em] bg-cyan-glow" aria-hidden="true" />}
          </div>
        ))}
      </pre>
    </WindowFrame>
  );
}
