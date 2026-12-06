import type { CodeIntel } from "../intelligence/code-intel";
import type { FileOperation } from "../filesystem/operations";
import { askModel, type AiDeps } from "../intelligence/ai-assist";
import { fenceUntrusted } from "../extensions/fence";
import { detectFrameworks } from "./detect";

export interface EdgeCase {
  symbol: string;
  line: number;
  cases: string[];
}

/** Edge cases suggested from the parameter list and name alone (no model, no guessing about behaviour). */
export async function suggestEdgeCases(intel: CodeIntel, rel: string): Promise<EdgeCase[]> {
  const f = await intel.file(rel);
  if (!f) return [];
  const out: EdgeCase[] = [];
  for (const s of f.symbols) {
    if (s.kind !== "function" && s.kind !== "method") continue;
    const sig = s.signature;
    const cases: string[] = [];
    if (/\b(string|str)\b|:\s*String\b/.test(sig)) cases.push("empty string", "very long string", "unicode / special characters");
    if (/\b(number|int|float|double|i32|i64|u32|usize|long)\b/.test(sig)) cases.push("zero", "negative number", "very large number");
    if (/\[\]|Array<|\blist\b|List<|Vec<|\bslice\b/i.test(sig)) cases.push("empty collection", "one element", "duplicates");
    if (/\?\s*:|\| (null|undefined)|Optional|\*\w+|Option</.test(sig)) cases.push("missing / null value");
    if (/\b(path|file|dir)\b/i.test(sig)) cases.push("path that does not exist", "path with spaces");
    if (/async|Promise|await|Future|suspend/.test(sig)) cases.push("rejected / failing call", "cancellation or timeout");
    if (/\b(parse|decode|read|load|open)/i.test(s.name)) cases.push("malformed input");
    if (cases.length) out.push({ symbol: s.name, line: s.line, cases: [...new Set(cases)] });
  }
  return out;
}

/** Where a new test for `rel` would go, following the project's own convention when one exists. */
export async function suggestTestPath(intel: CodeIntel, rel: string): Promise<string> {
  const data = await intel.data();
  const ext = rel.slice(rel.lastIndexOf("."));
  const base = rel.slice(rel.lastIndexOf("/") + 1, rel.lastIndexOf("."));
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  const lang = data.files[rel]?.language;
  if (lang === "go") return `${dir ? `${dir}/` : ""}${base}_test.go`;
  if (lang === "python") return `${Object.keys(data.files).some((p) => p.startsWith("tests/")) ? "tests/" : ""}test_${base}.py`;
  if (lang === "rust" || lang === "java" || lang === "kotlin") return rel; // conventions differ; the caller must pick a location
  const topTests = Object.keys(data.files).find((p) => /^(tests?|__tests__)\//.test(p));
  const style = Object.keys(data.files).find((p) => /\.(test|spec)\.[a-z]+$/.test(p));
  const suffix = style && /\.spec\./.test(style) ? "spec" : "test";
  if (topTests && !style) return `${topTests.split("/")[0]}/${base}.${suffix}${ext}`;
  if (topTests && /^tests?\//.test(topTests)) return `${topTests.split("/")[0]}/${base}.${suffix}${ext}`;
  return `${dir ? `${dir}/` : ""}${base}.${suffix}${ext}`;
}

export interface GeneratedTest {
  path: string;
  content: string;
  operations: FileOperation[];
  framework: string | null;
  notes: string[];
}

const FENCE = /```[a-zA-Z0-9_+-]*\n([\s\S]*?)```/;

/**
 * Asks the configured provider for a test file. The result is only a draft: it becomes a `create` operation that is previewed and
 * needs approval, is never run by zg, and is never reported as passing.
 */
export async function generateTest(deps: AiDeps, intel: CodeIntel, rel: string, signal: AbortSignal): Promise<{ ok: true; test: GeneratedTest } | { ok: false; error: string }> {
  const text = await intel.read(rel);
  if (text === null) return { ok: false, error: `${rel} cannot be read (protected, binary, too large or missing).` };
  const target = await suggestTestPath(intel, rel);
  if (target === rel) return { ok: false, error: `zg does not know where tests for ${rel} should live in this language's layout. Create the test file name yourself and ask again with --out <path>.` };
  if (await intel.read(target)) return { ok: false, error: `${target} already exists; zg will not overwrite it. Ask for tests for specific functions in a new file instead.` };
  const fw = (await detectFrameworks(intel))[0] ?? null;
  const edge = await suggestEdgeCases(intel, rel);
  const f = await intel.file(rel);
  const sys = [`You write one unit-test file for the source file below.`, fw ? `Use ${fw.name}.` : `No test framework was detected; use the language's standard testing facility and say which in a first-line comment.`, `The test file will be saved as ${target}; import the code under test with a correct relative path.`, `Cover normal use, the listed edge cases where they apply, and error paths. Do not invent behavior the code does not show. Output exactly one code block with the full file and nothing else.`].join("\n");
  const user = `${fenceUntrusted(`${rel}`, text.slice(0, 40_000))}\n\nSymbols: ${(f?.symbols ?? []).map((s) => s.signature).slice(0, 60).join("\n")}\nEdge cases to consider:\n${edge.map((e) => `- ${e.symbol}: ${e.cases.join(", ")}`).join("\n") || "(none suggested)"}`;
  const r = await askModel(deps, sys, user, signal);
  if (!r.ok) return { ok: false, error: r.error };
  const code = FENCE.exec(r.text)?.[1];
  if (!code || code.trim().length < 20) return { ok: false, error: "The model did not return a test file in a single code block. Nothing was created; try again." };
  return { ok: true, test: { path: target, content: code.endsWith("\n") ? code : `${code}\n`, operations: [{ op: "create", path: target, content: code.endsWith("\n") ? code : `${code}\n`, createParents: true }], framework: fw?.name ?? null, notes: ["This is a draft written by the model. zg has not run it. Review it, apply it, then run your tests through approved command execution (/exec); it is only 'passing' when that run says so."] } };
}
