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

// `zg --version` is answered here, without loading the command code (it is the most common start-up probe).
if (process.argv.length === 3 && (process.argv[2] === "-v" || process.argv[2] === "--version")) {
  const { VERSION } = await import("../core/version");
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}

const { run } = await import("./main");
await run(process.argv);
