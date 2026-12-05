import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Many tests start real `git` and MCP server processes and the CLI probes `git`/`npm`. On a slow or busy machine
    // (small CI runners, phones, containers) vitest's 5 s default made correct tests fail with "Test timed out".
    // These limits only bound a hang; they do not slow passing tests down.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
