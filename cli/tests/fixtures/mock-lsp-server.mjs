// A tiny fake language server for tests. It speaks just enough LSP over stdio. Never shipped.
// Flags: --slow (never answers hover), --crash-on-init (exits immediately), --echo-env (reports a variable in hover)
const slow = process.argv.includes("--slow");
if (process.argv.includes("--crash-on-init")) process.exit(3);
let buf = Buffer.alloc(0);
const send = (m) => {
  const body = Buffer.from(JSON.stringify(m));
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
};
const docs = new Map();
const rng = (l, c, e) => ({ start: { line: l, character: c }, end: { line: l, character: e } });
function handle(m) {
  const id = m.id;
  const p = m.params ?? {};
  const uri = p.textDocument?.uri;
  switch (m.method) {
    case "initialize": return send({ jsonrpc: "2.0", id, result: { capabilities: {} } });
    case "textDocument/didOpen": {
      docs.set(p.textDocument.uri, p.textDocument.text);
      const lines = p.textDocument.text.split("\n");
      const diagnostics = [];
      lines.forEach((l, i) => { const c = l.indexOf("BUG"); if (c >= 0) diagnostics.push({ range: rng(i, c, c + 3), severity: 1, message: "mock: found BUG", code: "M1", source: "mock-lsp" }); });
      return send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: p.textDocument.uri, diagnostics } });
    }
    case "textDocument/definition": return send({ jsonrpc: "2.0", id, result: [{ uri, range: rng(0, 0, 3) }] });
    case "textDocument/references": return send({ jsonrpc: "2.0", id, result: [{ uri, range: rng(0, 0, 3) }, { uri, range: rng(2, 4, 7) }] });
    case "textDocument/hover":
      if (slow) return;
      return send({ jsonrpc: "2.0", id, result: { contents: { kind: "plaintext", value: "mock hover" } } });
    case "textDocument/documentSymbol": return send({ jsonrpc: "2.0", id, result: [{ name: "mockSym", kind: 12, range: rng(0, 0, 5), selectionRange: rng(0, 0, 5), children: [{ name: "inner", kind: 13, range: rng(1, 0, 2), selectionRange: rng(1, 0, 2) }] }] });
    case "workspace/symbol": return send({ jsonrpc: "2.0", id, result: [{ name: "wsSym", kind: 5, location: { uri: uri ?? Array.from(docs.keys())[0], range: rng(3, 0, 4) } }] });
    case "textDocument/completion": return send({ jsonrpc: "2.0", id, result: { items: [{ label: "alpha" }, { label: "beta" }] } });
    case "textDocument/prepareRename": return send({ jsonrpc: "2.0", id, result: { range: rng(p.position.line, 0, 1), placeholder: "x" } });
    case "textDocument/rename": return send({ jsonrpc: "2.0", id, result: { changes: { [uri]: [{ range: rng(p.position.line, p.position.character, p.position.character + 3), newText: p.newName }] } } });
    case "shutdown": return send({ jsonrpc: "2.0", id, result: null });
    case "exit": return process.exit(0);
    default: if (id !== undefined) send({ jsonrpc: "2.0", id, result: null });
  }
}
process.stdin.on("data", (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const he = buf.indexOf("\r\n\r\n");
    if (he < 0) return;
    const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.subarray(0, he).toString())[1]);
    if (buf.length < he + 4 + len) return;
    const msg = JSON.parse(buf.subarray(he + 4, he + 4 + len).toString());
    buf = buf.subarray(he + 4 + len);
    handle(msg);
  }
});
