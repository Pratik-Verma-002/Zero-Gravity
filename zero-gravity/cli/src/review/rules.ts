import type { Confidence, Severity } from "./types";

export interface Rule {
  id: string;
  title: string;
  severity: Severity;
  confidence: Confidence;
  languages: readonly string[] | "*";
  test: RegExp;
  /** Skip a match when this returns true (for example inside a test file). */
  skip?: (line: string, path: string) => boolean;
  explanation: string;
  suggestion: string;
}

const isTest = (_l: string, p: string): boolean => /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$/.test(p);
const JS = ["typescript", "javascript"];

/** A small, fixed, explainable rule set. These are patterns in text; each finding says how sure zg is. */
export const RULES: readonly Rule[] = [
  { id: "debugger", title: "debugger statement left in code", severity: "medium", confidence: "confirmed", languages: JS, test: /^\s*debugger;?\s*$/, explanation: "A `debugger` statement pauses execution when a debugger is attached.", suggestion: "Remove the statement." },
  { id: "eval", title: "Use of eval or new Function", severity: "high", confidence: "likely", languages: [...JS, "python"], test: /(?<![\w.$])(eval\s*\(|new\s+Function\s*\()/, skip: isTest, explanation: "Running text as code is dangerous when any part of that text can come from outside.", suggestion: "Use a parser or a lookup table instead of running text as code." },
  { id: "exec-shell", title: "Shell command built from text", severity: "high", confidence: "possible", languages: [...JS, "python"], test: /(child_process\.)?exec(Sync)?\(\s*[`"'].*(\$\{|\+\s*\w|%s|\{\})|shell\s*=\s*True|os\.system\(/, skip: isTest, explanation: "A command string that includes variables can be changed by input (command injection).", suggestion: "Pass the program and its arguments as a list (execFile / subprocess with a list) and no shell." },
  { id: "sql-concat", title: "SQL built by joining strings", severity: "high", confidence: "possible", languages: [...JS, "python", "java", "kotlin", "go"], test: /(SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*(\$\{|["']\s*\+\s*\w|%s|\.format\()/i, skip: isTest, explanation: "SQL that includes values by string joining can be changed by input (SQL injection).", suggestion: "Use parameterized queries." },
  { id: "hardcoded-secret", title: "Possible hard-coded secret", severity: "high", confidence: "possible", languages: "*", test: /\b(api[_-]?key|secret|passw(or)?d|token|private[_-]?key)\b\s*[:=]\s*["'][^"'\s]{8,}["']/i, skip: (l, p) => isTest(l, p) || /process\.env|os\.environ|getenv|<[A-Z_]+>|example|placeholder|changeme|your[_-]/i.test(l), explanation: "A value that looks like a credential is written in the source.", suggestion: "Move it to an environment variable or a secret store, and rotate it if it was ever real." },
  { id: "empty-catch", title: "Empty catch block hides errors", severity: "low", confidence: "likely", languages: [...JS, "java", "kotlin"], test: /catch\s*(\([^)]*\))?\s*\{\s*\}/, explanation: "The error is swallowed, so failures become silent.", suggestion: "Handle it, log it, or add a comment explaining why ignoring it is safe." },
  { id: "bare-except", title: "Bare except catches everything", severity: "low", confidence: "likely", languages: ["python"], test: /^\s*except\s*:\s*(#.*)?$/, explanation: "A bare `except:` also catches KeyboardInterrupt and SystemExit.", suggestion: "Catch a specific exception type (at least `except Exception:`)." },
  { id: "loose-equality", title: "Loose equality (==) used", severity: "low", confidence: "possible", languages: JS, test: /[^=!<>]==[^=]/, skip: (l) => /==\s*null\b|null\s*==/.test(l), explanation: "`==` converts types before comparing, which can hide mistakes.", suggestion: "Use === unless the conversion is intended." },
  { id: "any-type", title: "Explicit any type", severity: "info", confidence: "confirmed", languages: ["typescript"], test: /:\s*any\b|\bas\s+any\b|<any>/, skip: isTest, explanation: "`any` turns off type checking for that value.", suggestion: "Use a specific type or `unknown` with a check." },
  { id: "ts-ignore", title: "Type check suppressed", severity: "low", confidence: "confirmed", languages: ["typescript"], test: /@ts-(ignore|nocheck)|@ts-expect-error(?!\s+\S)/, explanation: "A compiler error is being hidden.", suggestion: "Fix the type problem, or use @ts-expect-error with a reason." },
  { id: "todo", title: "TODO/FIXME comment", severity: "info", confidence: "confirmed", languages: "*", test: /\b(TODO|FIXME|XXX|HACK)\b/, explanation: "Unfinished work is marked here.", suggestion: "Finish it or track it in an issue." },
  { id: "console-log", title: "console.log left in code", severity: "info", confidence: "likely", languages: JS, test: /\bconsole\.(log|debug)\(/, skip: (l, p) => isTest(l, p) || /(^|\/)(cli|scripts?|bin)\//.test(p), explanation: "Debug output may leak data or clutter logs.", suggestion: "Remove it or use the project's logger." },
  { id: "print-debug", title: "print left in code", severity: "info", confidence: "possible", languages: ["python"], test: /^\s*print\(/, skip: isTest, explanation: "Debug output may leak data or clutter logs.", suggestion: "Use logging, or remove it." },
  { id: "unsafe-deserialize", title: "Unsafe deserialization", severity: "high", confidence: "likely", languages: ["python"], test: /\bpickle\.loads?\(|\byaml\.load\((?![^)]*Loader\s*=\s*(yaml\.)?Safe)/, skip: isTest, explanation: "Loading data with pickle or an unsafe YAML loader can run code from the data.", suggestion: "Use json, or yaml.safe_load." },
  { id: "inner-html", title: "innerHTML assignment", severity: "medium", confidence: "possible", languages: [...JS, "html"], test: /\.innerHTML\s*=|dangerouslySetInnerHTML/, skip: isTest, explanation: "HTML built from text that includes input can run scripts (cross-site scripting).", suggestion: "Use textContent, or sanitize the HTML first." },
  { id: "weak-hash", title: "Weak hash algorithm", severity: "medium", confidence: "possible", languages: "*", test: /createHash\(\s*["'](md5|sha1)["']\)|hashlib\.(md5|sha1)\(|MessageDigest\.getInstance\(\s*"(MD5|SHA-?1)"/i, explanation: "MD5 and SHA-1 are broken for security purposes (fine for checksums).", suggestion: "Use SHA-256 or stronger if this protects anything." },
  { id: "tls-off", title: "Certificate checks turned off", severity: "high", confidence: "likely", languages: "*", test: /rejectUnauthorized\s*:\s*false|verify\s*=\s*False|InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0/, skip: isTest, explanation: "Connections can be intercepted when certificates are not verified.", suggestion: "Keep verification on; trust a specific CA if needed." },
  { id: "go-ignored-error", title: "Error value discarded", severity: "low", confidence: "possible", languages: ["go"], test: /^\s*_\s*(,\s*_\s*)?=\s*\w[\w.]*\(/, skip: isTest, explanation: "An error return is assigned to `_`, so a failure is ignored.", suggestion: "Check the error." },
  { id: "rust-unwrap", title: "unwrap() can panic", severity: "info", confidence: "possible", languages: ["rust"], test: /\.unwrap\(\)/, skip: isTest, explanation: "`unwrap()` panics on None/Err.", suggestion: "Handle the failure with match, `?` or expect with a message." },
  { id: "c-unsafe-fn", title: "Unbounded C string function", severity: "medium", confidence: "likely", languages: ["c", "cpp"], test: /\b(gets|strcpy|strcat|sprintf)\s*\(/, explanation: "These functions do not check buffer size (buffer overflow).", suggestion: "Use fgets, strncpy/strlcpy, snprintf." },
];
