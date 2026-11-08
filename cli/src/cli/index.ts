// Entry point. Keep this file tiny and dependency-free so the Node version
// guard runs before anything that might use newer syntax or APIs.
export {};

const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);

if (major < 22) {
  process.stderr.write(
    `zg requires Node.js 22 or newer (found ${process.versions.node}).\n` +
      "Install a current Node.js LTS release and try again.\n",
  );
  process.exit(1);
}

const { run } = await import("./main");
await run(process.argv);
