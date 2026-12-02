import type { LspServerSpec } from "./types";

/**
 * Well-known language servers. This is a list of NAMES to look for on your computer; zg downloads and installs nothing.
 * `installHint` is text for you to run yourself (for example through zg's approved command execution).
 */
export const KNOWN_SERVERS: readonly LspServerSpec[] = [
  { languages: ["typescript", "javascript"], name: "TypeScript language server", command: "typescript-language-server", args: ["--stdio"], source: "known", installHint: "npm install -g typescript-language-server typescript" },
  { languages: ["python"], name: "Pyright", command: "pyright-langserver", args: ["--stdio"], source: "known", installHint: "npm install -g pyright   (or: pip install python-lsp-server, then configure pylsp)" },
  { languages: ["python"], name: "python-lsp-server", command: "pylsp", args: [], source: "known", installHint: "pip install python-lsp-server" },
  { languages: ["java"], name: "Eclipse JDT language server", command: "jdtls", args: [], source: "known", installHint: "see https://github.com/eclipse-jdtls/eclipse.jdt.ls (needs a JDK)" },
  { languages: ["kotlin"], name: "Kotlin language server", command: "kotlin-language-server", args: [], source: "known", installHint: "see https://github.com/fwcd/kotlin-language-server" },
  { languages: ["c", "cpp"], name: "clangd", command: "clangd", args: [], source: "known", installHint: "install clangd with your package manager (Termux: pkg install clang)" },
  { languages: ["go"], name: "gopls", command: "gopls", args: [], source: "known", installHint: "go install golang.org/x/tools/gopls@latest" },
  { languages: ["rust"], name: "rust-analyzer", command: "rust-analyzer", args: [], source: "known", installHint: "rustup component add rust-analyzer" },
  { languages: ["html"], name: "HTML language server", command: "vscode-html-language-server", args: ["--stdio"], source: "known", installHint: "npm install -g vscode-langservers-extracted" },
  { languages: ["css"], name: "CSS language server", command: "vscode-css-language-server", args: ["--stdio"], source: "known", installHint: "npm install -g vscode-langservers-extracted" },
  { languages: ["json"], name: "JSON language server", command: "vscode-json-language-server", args: ["--stdio"], source: "known", installHint: "npm install -g vscode-langservers-extracted" },
];
