import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/cli/index.ts" },
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  sourcemap: false, // source maps are not shipped: they would embed the full source text in the package
  // Code splitting keeps `zg --version`, `zg config` and the other light commands from loading the chat, MCP and index code (measured: 235 ms -> 29 ms for --version).
  splitting: true,
  banner: { js: "#!/usr/bin/env node" },
});
