/**
 * The program that runs INSIDE the plugin process. It is written to the zg data folder when needed and started with
 * `node [--permission ...] plugin-host.mjs <pluginDir> <main>`. It speaks newline-delimited JSON on stdin/stdout.
 * It is plain JavaScript on purpose: it must run on any supported Node.js without a build step.
 * (No template literals here: this text sits inside a template literal itself.)
 */
export const HOST_VERSION = 3;

export const PLUGIN_HOST_SOURCE = String.raw`// zg plugin host
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import path from "node:path";

const realStdoutWrite = process.stdout.write.bind(process.stdout);
const send = (m) => { realStdoutWrite(JSON.stringify(m) + "\n"); };
const toStderr = (...a) => { process.stderr.write(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ") + "\n"); };
// Anything the plugin prints must not be mistaken for protocol messages.
process.stdout.write = (chunk, enc, cb) => { process.stderr.write(chunk, enc, cb); return true; };
for (const k of ["log", "info", "warn", "error", "debug"]) console[k] = toStderr;

const [pluginDir, mainRel] = process.argv.slice(2);
const tools = new Map();
const commands = new Map();
const pending = new Map();
let nextReq = 1;
let deactivate = null;
let permissions = [];

function hostCall(method, params) {
  return new Promise((resolve, reject) => {
    const reqId = nextReq++;
    pending.set(reqId, { resolve, reject });
    send({ type: "host", reqId, method, params });
  });
}

function guardNetwork() {
  const blocked = () => { throw new Error("This plugin has not been granted the network permission."); };
  globalThis.fetch = async () => blocked();
  for (const k of ["WebSocket", "EventSource"]) { if (k in globalThis) globalThis[k] = function () { blocked(); }; }
  return Promise.all([import("node:net"), import("node:dns"), import("node:tls"), import("node:http2"), import("node:dgram")]).then(([net, dns, tls, http2, dgram]) => {
    net.default.Socket.prototype.connect = blocked;
    net.default.connect = blocked;
    net.default.createConnection = blocked;
    tls.default.connect = blocked;
    http2.default.connect = blocked;
    dgram.default.createSocket = blocked;
    for (const k of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) { if (typeof dns.default[k] === "function") dns.default[k] = blocked; }
  });
}

function makeApi(init) {
  const api = {
    apiVersion: "1",
    pluginId: init.pluginId,
    permissions: Object.freeze([...init.permissions]),
    config: Object.freeze({ ...init.config }),
    log: (level, message) => { send({ type: "host", reqId: 0, method: "log", params: { level: String(level).slice(0, 10), message: String(message).slice(0, 500) } }); },
    registerTool: (name, handler) => {
      if (!init.declaredTools.includes(name)) throw new Error("Tool " + name + " is not declared in the plugin manifest.");
      if (typeof handler !== "function") throw new Error("A tool handler must be a function.");
      tools.set(name, handler);
    },
    registerCommand: (name, handler) => {
      if (!init.declaredCommands.includes(name)) throw new Error("Command " + name + " is not declared in the plugin manifest.");
      if (typeof handler !== "function") throw new Error("A command handler must be a function.");
      commands.set(name, handler);
    },
    readProjectFile: (relativePath) => hostCall("readProjectFile", { path: String(relativePath) }),
  };
  return Object.freeze(api);
}

function asResult(v) {
  if (typeof v === "string") return { text: v };
  if (v && typeof v === "object" && typeof v.text === "string") return { text: v.text };
  throw new Error("A handler must return a string or { text: string }.");
}

async function init(msg) {
  permissions = msg.permissions;
  if (!permissions.includes("network")) await guardNetwork();
  const mod = await import(pathToFileURL(path.join(pluginDir, mainRel)).href);
  const d = mod.default;
  const activate = typeof mod.activate === "function" ? mod.activate : typeof d === "function" ? d : d && typeof d.activate === "function" ? d.activate : null;
  if (!activate) throw new Error("The plugin must export a function named activate (or a default function).");
  if (typeof mod.deactivate === "function") deactivate = mod.deactivate;
  else if (d && typeof d.deactivate === "function") deactivate = d.deactivate;
  await activate(makeApi(msg));
  return { tools: [...tools.keys()], commands: [...commands.keys()] };
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === "host-result") {
    const p = pending.get(msg.reqId);
    if (!p) return;
    pending.delete(msg.reqId);
    msg.ok ? p.resolve(msg.result) : p.reject(new Error(String(msg.error || "failed")));
    return;
  }
  if (msg.type === "shutdown") {
    try { if (deactivate) await Promise.race([Promise.resolve(deactivate()), new Promise((r) => setTimeout(r, 2000))]); } catch {}
    process.exit(0);
  }
  const reply = (ok, body) => send({ type: "result", id: msg.id, ok, ...body });
  try {
    if (msg.type === "init") reply(true, { result: await init(msg) });
    else if (msg.type === "call-tool") {
      const h = tools.get(msg.name);
      if (!h) throw new Error("Unknown tool " + msg.name);
      reply(true, { result: asResult(await h(msg.args ?? {})) });
    } else if (msg.type === "run-command") {
      const h = commands.get(msg.name);
      if (!h) throw new Error("Unknown command " + msg.name);
      reply(true, { result: asResult(await h(Array.isArray(msg.args) ? msg.args : [])) });
    }
  } catch (err) {
    reply(false, { error: String(err && err.message ? err.message : err).slice(0, 500) });
  }
});
process.on("uncaughtException", (err) => { toStderr("uncaught:", String(err && err.stack ? err.stack : err)); process.exit(1); });
process.on("unhandledRejection", (err) => { toStderr("unhandled rejection:", String(err && err.stack ? err.stack : err)); process.exit(1); });
`;
