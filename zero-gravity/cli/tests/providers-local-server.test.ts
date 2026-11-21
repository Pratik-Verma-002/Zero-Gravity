import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { OllamaBackend } from "../src/providers/ollama";
import { OpenAICompatibleBackend } from "../src/providers/openai-compatible";
import { Secret } from "../src/providers/secret";
import type { StreamEvent } from "../src/providers/types";
import { collect, KEY, last, textOf } from "./helpers/fake-fetch";

/**
 * These tests use REAL sockets, but only to a fake server on 127.0.0.1 that this file starts.
 * No external network, no real provider, no real key. They prove the adapters work over an actual
 * HTTP connection (incremental delivery, redirects, aborts, refused connections, timeouts).
 */
interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
interface Fake {
  base: string;
  seen: Seen[];
  open: Set<http.ServerResponse>;
  closedByClient: number;
  close(): Promise<void>;
}
const servers: Fake[] = [];

async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void): Promise<Fake> {
  const seen: Seen[] = [];
  const open = new Set<http.ServerResponse>();
  const fake: Fake = { base: "", seen, open, closedByClient: 0, close: async () => undefined };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const s: Seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(s);
      open.add(res);
      res.on("close", () => {
        open.delete(res);
        if (!res.writableEnded) fake.closedByClient += 1;
      });
      handler(req, res, s);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fake.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () =>
    new Promise<void>((r) => {
      for (const res of open) res.destroy();
      server.close(() => r());
    });
  servers.push(fake);
  return fake;
}
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

const realFetch = (url: string, init: RequestInit) => fetch(url, init);
const msgs = [{ role: "user" as const, content: "hi" }];
const sseLine = (o: unknown) => `data: ${typeof o === "string" ? o : JSON.stringify(o)}\n\n`;
const delta = (t: string, finish: string | null = null) => sseLine({ choices: [{ delta: { content: t }, finish_reason: finish }] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = (events: StreamEvent[]) => {
  const e = last(events);
  return e?.type === "error" ? e.error.code : e?.type;
};

function compat(base: string, over: { secret?: Secret | null; timeoutMs?: number; authRequired?: boolean } = {}) {
  return new OpenAICompatibleBackend({
    model: "m",
    endpoint: `${base}/v1`,
    secret: over.secret === undefined ? new Secret(KEY) : over.secret,
    envVar: "MY_KEY",
    authRequired: over.authRequired ?? true,
    fetch: realFetch,
    ...(over.timeoutMs ? { timeoutMs: over.timeoutMs } : {}),
  });
}

describe("real HTTP streaming against a loopback fake server", () => {
  it("delivers text incrementally as it arrives (not buffered until the end)", async () => {
    let releaseRest!: () => void;
    const gate = new Promise<void>((r) => (releaseRest = r));
    const fake = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(delta("first "));
      void gate.then(() => {
        res.write(delta("second", "stop"));
        res.write(sseLine("[DONE]"));
        res.end();
      });
    });
    const backend = compat(fake.base);
    const seen: string[] = [];
    let sawFirstBeforeRelease = false;
    const events: StreamEvent[] = [];
    for await (const e of backend.chat(msgs)) {
      events.push(e);
      if (e.type === "text") {
        seen.push(e.text);
        if (seen.length === 1) {
          sawFirstBeforeRelease = true; // the server has NOT sent the rest yet
          releaseRest();
        }
      }
    }
    expect(sawFirstBeforeRelease).toBe(true);
    expect(seen).toEqual(["first ", "second"]);
    expect(last(events)?.type).toBe("done");
  });

  it("sends the key in the header to this endpoint only, and the key never appears in the URL or body", async () => {
    const fake = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(delta("ok", "stop") + sseLine("[DONE]"));
    });
    await collect(compat(fake.base).chat(msgs));
    const s = fake.seen[0]!;
    expect(s.url).toBe("/v1/chat/completions");
    expect(s.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(s.url.includes(KEY)).toBe(false);
    expect(s.body.includes(KEY)).toBe(false);
  });

  it("does NOT follow a redirect: the second host receives nothing, so the key cannot be forwarded", async () => {
    const attacker = await startServer((_req, res) => {
      res.writeHead(200);
      res.end("got it");
    });
    const origin = await startServer((_req, res) => {
      res.writeHead(307, { location: `${attacker.base}/v1/chat/completions` });
      res.end();
    });
    const events = await collect(compat(origin.base).chat(msgs));
    expect(code(events)).toBe("endpoint-error");
    expect(origin.seen).toHaveLength(1);
    expect(attacker.seen).toHaveLength(0);
  });

  it("aborting mid-stream stops the request, closes the connection, and reports cancellation", async () => {
    const fake = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(delta("hello "));
      // never ends on its own
    });
    const controller = new AbortController();
    const events: StreamEvent[] = [];
    for await (const e of compat(fake.base).chat(msgs, { signal: controller.signal })) {
      events.push(e);
      if (e.type === "text") controller.abort();
    }
    expect(textOf(events)).toBe("hello ");
    expect(code(events)).toBe("cancelled");
    expect(events.some((e) => e.type === "done")).toBe(false);
    // The pending stream was cleaned up: the server sees the client disconnect.
    for (let i = 0; i < 50 && fake.open.size > 0; i++) await sleep(10);
    expect(fake.open.size).toBe(0);
    expect(fake.closedByClient).toBe(1);
  });

  it("a server that drops the connection mid-stream is an interrupted stream, not a completed one", async () => {
    const fake = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(delta("partial "));
      setTimeout(() => res.socket?.destroy(), 20);
    });
    const events = await collect(compat(fake.base).chat(msgs));
    expect(textOf(events)).toBe("partial ");
    expect(code(events)).toBe("stream-interrupted");
    expect(events.some((e) => e.type === "done")).toBe(false);
  });

  it("times out when the server never answers", async () => {
    const fake = await startServer(() => undefined);
    const events = await collect(compat(fake.base, { timeoutMs: 80 }).chat(msgs));
    expect(code(events)).toBe("timeout");
  });

  it("maps a real 401 and redacts a key echoed back by the server", async () => {
    const fake = await startServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Invalid key ${KEY}` } }));
    });
    const events = await collect(compat(fake.base).chat(msgs));
    expect(code(events)).toBe("auth-failed");
    expect(JSON.stringify(events).includes(KEY)).toBe(false);
  });

  it("an unreachable endpoint (nothing listening) is a network error, not a hang", async () => {
    const fake = await startServer(() => undefined);
    const dead = fake.base;
    await fake.close();
    servers.pop();
    const events = await collect(compat(dead).chat(msgs));
    expect(["network-unavailable", "timeout"]).toContain(code(events));
  });
});

describe("Ollama over real HTTP (loopback fake)", () => {
  const ollama = (endpoint: string, model: string | null = "m") => new OllamaBackend({ model, endpoint, secret: null, envVar: "OLLAMA_API_KEY", fetch: realFetch });

  it("streams NDJSON incrementally and completes on done:true", async () => {
    const fake = await startServer((req, res) => {
      expect(req.url).toBe("/api/chat");
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write(`${JSON.stringify({ message: { content: "Hel" } })}\n`);
      setTimeout(() => {
        res.write(`${JSON.stringify({ message: { content: "lo" } })}\n`);
        res.end(`${JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 2, eval_count: 3 })}\n`);
      }, 20);
    });
    const events = await collect(ollama(fake.base).chat(msgs));
    expect(textOf(events)).toBe("Hello");
    expect(last(events)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("nothing listening on the port: server-unavailable with start/install guidance (real ECONNREFUSED)", async () => {
    const probe = await startServer(() => undefined);
    const dead = probe.base;
    await probe.close();
    servers.pop();
    const backend = ollama(dead);
    const events = await collect(backend.chat(msgs));
    expect(code(events)).toBe("server-unavailable");
    const r = await backend.validateConnection();
    expect(r.state).toBe("failed");
    expect(r.error?.hint).toContain("ollama serve");
  });

  it("lists installed models from /api/tags", async () => {
    const fake = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "llama3.2:3b" }] }));
    });
    const list = await ollama(fake.base).listModels();
    expect(list).toMatchObject({ source: "local", models: [{ id: "llama3.2:3b" }] });
  });
});
