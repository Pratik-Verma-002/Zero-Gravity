import type { CodeIntel } from "../intelligence/code-intel";
import { parseFailure } from "./parsers";
import type { Diagnostic, ParsedFailure, StackFrame } from "./types";

export interface Group {
  key: string;
  title: string;
  kind: Diagnostic["kind"];
  count: number;
  items: Diagnostic[];
  /** First thing worth reading, with how it was chosen. */
  startHere: { path: string; line: number; why: string } | null;
  /** Evidence-backed notes. Each says where it comes from. A note is a lead, never a verified cause. */
  leads: string[];
  snippets: { path: string; from: number; lines: string[] }[];
}

export interface DebugReport {
  parsed: ParsedFailure;
  groups: Group[];
  plan: string[];
  /** Honest summary line. */
  notice: string;
}

async function snippet(intel: CodeIntel, path: string, line: number, radius = 3): Promise<{ path: string; from: number; lines: string[] } | null> {
  const text = await intel.read(path);
  if (text === null) return null;
  const all = text.split(/\r?\n/);
  if (line < 1 || line > all.length) return null;
  const from = Math.max(1, line - radius);
  return { path, from, lines: all.slice(from - 1, Math.min(all.length, line + radius)) };
}

function leadsFor(d: Diagnostic): string[] {
  const m = d.message;
  const out: string[] = [];
  if (d.code === "TS2304" || /Cannot find name '(\w+)'/.test(m)) out.push("A name is used that is not declared or imported in this file (compiler message).");
  if (d.code === "TS2307" || /Cannot find module '([^']+)'/.test(m)) out.push(`A module could not be resolved: check the import path and whether the package is listed in package.json and installed (zg does not install it).`);
  if (d.code === "TS2322" || d.code === "TS2345") out.push("A value's type does not match what is expected here (compiler message); compare the types named in the message.");
  if (/is not a function/.test(m)) out.push("Something that is not a function is being called; the value may be undefined or a different type at runtime.");
  if (/Cannot read propert(y|ies) of (undefined|null)/.test(m)) out.push("A property is read from undefined/null; the value before the dot was not set at that point.");
  if (/ModuleNotFoundError|No module named/.test(m + (d.code ?? ""))) out.push("A Python module is missing from the environment in use (or a virtualenv is not active); zg does not install it.");
  if (/ERESOLVE|peer dep/i.test(m)) out.push("npm found conflicting dependency version requirements; the message lists which packages disagree.");
  if (/ECONNREFUSED|ENOTFOUND|EACCES|ENOENT/.test(m + (d.code ?? ""))) out.push(`System error code in the message (${(/E[A-Z]{3,}/.exec(m + (d.code ?? "")) ?? [""])[0]}): file, permission or network access failed.`);
  if (/undefined reference|unresolved external/.test(m)) out.push("The linker could not find a definition: a source file or library is missing from the build.");
  return out;
}

/** Turns raw failure text into grouped, located findings and a plan. Reads files only through CodeIntel (protected files stay protected). */
export async function analyzeFailure(intel: CodeIntel, text: string, o: { signal?: AbortSignal } = {}): Promise<DebugReport> {
  const parsed = parseFailure(text, intel.root);
  const groups = new Map<string, Group>();
  for (const d of parsed.diagnostics) {
    const key = `${d.kind}|${d.code ?? d.message.replace(/['"`][^'"`]*['"`]/g, "?").slice(0, 60)}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, title: d.code ? `${d.code}: ${d.message}` : d.message, kind: d.kind, count: 0, items: [], startHere: null, leads: [], snippets: [] }));
    g.count++;
    g.items.push(d);
  }
  const topFrame: StackFrame | undefined = parsed.stack.find((f) => f.inProject);
  for (const g of groups.values()) {
    if (o.signal?.aborted) break;
    const located = g.items.find((d) => d.path && d.line);
    if (located?.path && located.line) {
      g.startHere = { path: located.path, line: located.line, why: "location printed by the tool" };
    } else if (topFrame && (g.kind === "runtime" || g.kind === "test")) {
      g.startHere = { path: topFrame.path, line: topFrame.line, why: "first stack frame inside your project" };
    }
    g.leads = [...new Set(g.items.flatMap(leadsFor))];
    if (g.startHere) {
      const s = await snippet(intel, g.startHere.path, g.startHere.line);
      if (s) g.snippets.push(s);
    }
  }
  const list = [...groups.values()].sort((a, b) => (a.kind === "dependency" ? -1 : 0) - (b.kind === "dependency" ? -1 : 0) || b.count - a.count);
  const plan: string[] = [];
  if (list.length === 0) plan.push("zg could not find a recognizable error in this text. Paste the full output of the failing command, including the first error (later errors are often caused by the first).");
  else {
    if (list.some((g) => g.kind === "dependency")) plan.push("Fix dependency problems first: later errors may only be consequences. Review the manifest, then install or update yourself (zg will not).");
    const first = list.find((g) => g.startHere);
    if (first?.startHere) plan.push(`Read ${first.startHere.path}:${first.startHere.line} (${first.startHere.why}) and the lines around it.`);
    plan.push("Fix the first error, then re-run the same command: one root cause often produces many messages.");
    plan.push("Re-run through approved command execution (/exec) and check the new output; a fix is only confirmed when the command passes.");
  }
  return { parsed, groups: list, plan, notice: "These findings are read from the output you gave zg. They point at where to look; nothing here is a confirmed cause or a confirmed fix until the command is run again and passes." };
}
