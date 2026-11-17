import { describe, expect, it } from "vitest";
import { collect, last, textOf } from "./helpers/fake-fetch";
import { defaultConfig } from "../src/config/schema";
import { requireProvider } from "../src/providers/registry";

/**
 * OPTIONAL live integration tests. They are skipped unless you opt in:
 *   ZG_LIVE_TESTS=1 OPENAI_API_KEY=... npm test -- live-providers
 * They make real, tiny, billable requests with YOUR key. Without the opt-in (the default,
 * and in CI) nothing here runs and no network is used.
 */
const enabled = process.env["ZG_LIVE_TESTS"] === "1";
const real = (u: string, i: RequestInit) => fetch(u, i);

const targets: Array<{ id: string; envVar: string; model: string | undefined }> = [
  { id: "openai", envVar: "OPENAI_API_KEY", model: process.env["ZG_LIVE_OPENAI_MODEL"] },
  { id: "anthropic", envVar: "ANTHROPIC_API_KEY", model: process.env["ZG_LIVE_ANTHROPIC_MODEL"] },
  { id: "gemini", envVar: "GEMINI_API_KEY", model: process.env["ZG_LIVE_GEMINI_MODEL"] },
];

for (const t of targets) {
  const run = enabled && Boolean(process.env[t.envVar]);
  (run ? describe : describe.skip)(`LIVE ${t.id} (requires ZG_LIVE_TESTS=1 and ${t.envVar})`, () => {
    const backend = () => requireProvider(t.id).createBackend({ config: defaultConfig(), env: process.env, fetch: real, model: t.model ?? null });

    it("validates the connection with the real API", async () => {
      const r = await backend().validateConnection();
      expect(r.state).toBe("connected");
    });
    it("streams a short real reply and completes with a done event", async () => {
      const events = await collect(backend().chat([{ role: "user", content: "Reply with the single word: ok" }], { maxTokens: 64 }));
      expect(textOf(events).length).toBeGreaterThan(0);
      expect(last(events)?.type).toBe("done");
    });
  });
}
