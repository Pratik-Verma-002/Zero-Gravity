import { WindowFrame } from "./WindowFrame";

/**
 * Static demo, not an interactive terminal. The text is real output from
 * `zg` 0.1.0 captured in a pseudo-terminal on Ubuntu 24.04 x64 (session id
 * shortened, trailing exit lines trimmed). Update it by re-capturing, not by hand.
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
  [["  Provider  ", "dim"], ["Not configured", "gold"]],
  [["  Session   ", "dim"], ["Active", "ok"], [" • 780b1a64", "dim"]],
  [["  Status    ", "dim"], ["Ready", "ok"]],
  [],
  [["  Type "], ["/help", "gold"], [" to see available commands."]],
  [["  Ctrl+C cancels input or a request, Ctrl+D exits.", "dim"]],
  [],
  [["❯ ", "cyan"], ["hello"]],
  [["  • ", "cyan"], ["No AI provider is connected, so there is no reply to show. AI provider"]],
  [["    integration will be configured in the next phase of development (Phase 3)."]],
  [],
  [["❯ ", "cyan"], ["/history"]],
  [["  Session history (1 message)", "bold"]],
  [["  1  ", "dim"], ["you", "cyan"], ["       13:32  hello", "plain"]],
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
    <WindowFrame title="zg: ZERO GRAVITY 0.1.0 (example output)" tone="cyan" className="shadow-[0_0_80px_-20px_rgba(34,211,238,0.35)]">
      <pre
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
