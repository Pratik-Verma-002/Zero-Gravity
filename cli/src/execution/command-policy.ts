import { promises as fsp } from "node:fs";
import path from "node:path";
import type { ExecutionSettings } from "../config/schema";
import { isInside } from "../filesystem/path-validator";
import { sensitiveReason } from "../filesystem/sensitive-files";
import { analyzeShellLine, type ShellFlavor } from "./command-parser";
import { maxRisk, type CommandRisk, type CommandSpec } from "./command-types";

export interface Assessment {
  risk: CommandRisk;
  /** Why the command got this rating (shown to the user). */
  reasons: string[];
  /** Things the user should know before approving. */
  warnings: string[];
  /** The stronger confirmation is required (high risk, shell mode, or medium with confirmMedium). */
  needsConfirm: boolean;
  usesShell: boolean;
  /** The programs involved, for display. */
  programs: string[];
}

export interface PolicyInput {
  spec: CommandSpec;
  /** Real, absolute working directory (already validated to be inside `root`). */
  cwdAbs: string;
  root: string;
  flavor: ShellFlavor;
  settings: ExecutionSettings;
  /** Warnings produced while parsing (shown, never lower the risk). */
  warnings?: readonly string[];
  /** Reasons the parser could not read the line safely. */
  parserBlocked?: readonly string[];
}

/** Programs that are refused outright. The list is code: configuration can only add to it. */
const BLOCKED: Readonly<Record<string, string>> = {
  sudo: "elevates privileges", su: "elevates privileges", doas: "elevates privileges", pkexec: "elevates privileges", runas: "elevates privileges",
  mkfs: "formats storage", fdisk: "changes disk partitions", parted: "changes disk partitions", format: "formats storage", diskpart: "changes disk partitions", dd: "writes raw data to devices",
  shutdown: "shuts the system down", reboot: "restarts the system", halt: "shuts the system down", poweroff: "shuts the system down", init: "changes the system state",
  mount: "changes mounted storage", umount: "changes mounted storage", iptables: "changes firewall rules", ufw: "changes firewall rules", netsh: "changes network settings",
  passwd: "changes accounts", useradd: "changes accounts", userdel: "changes accounts", usermod: "changes accounts", net: "changes accounts or network shares",
  systemctl: "controls system services", service: "controls system services", launchctl: "controls system services", sc: "controls system services", schtasks: "creates scheduled tasks", crontab: "changes scheduled tasks", at: "creates scheduled tasks",
  reg: "edits the Windows registry", regedit: "edits the Windows registry", bcdedit: "changes boot settings", vssadmin: "deletes system backups", cipher: "can wipe free space", takeown: "changes ownership", setenforce: "disables security controls", csrutil: "disables security controls", spctl: "changes security settings",
  ssh: "opens remote sessions", scp: "copies to or from remote machines", sftp: "opens remote sessions", ftp: "opens remote sessions", telnet: "opens remote sessions", nc: "opens raw network connections", ncat: "opens raw network connections", netcat: "opens raw network connections", socat: "opens raw network connections",
  docker: "can reach outside the project (volumes, privileged containers)", podman: "can reach outside the project (volumes, privileged containers)", kubectl: "changes remote clusters", chroot: "changes the root directory",
  eval: "runs text as code", exec: "replaces the process with another program", source: "runs another script in the shell", ln: "creates links that can point outside the project",
  env: "can run other programs and print the environment", printenv: "prints environment variables, which may hold secrets", export: "changes environment variables", set: "prints or changes shell variables",
  xargs: "runs other programs", nohup: "runs other programs", nice: "runs other programs", time: "runs other programs", timeout: "runs other programs", command: "runs other programs", busybox: "runs other programs", stdbuf: "runs other programs", watch: "runs other programs repeatedly", script: "records and runs other programs", start: "launches other programs", wsl: "runs Linux commands outside this check",
  powershell: "is a shell: run the program directly instead", pwsh: "is a shell: run the program directly instead", cmd: "is a shell: run the program directly instead", bash: "is a shell: run the program directly instead", sh: "is a shell: run the program directly instead", zsh: "is a shell: run the program directly instead", fish: "is a shell: run the program directly instead", dash: "is a shell: run the program directly instead", ksh: "is a shell: run the program directly instead", csh: "is a shell: run the program directly instead", tcsh: "is a shell: run the program directly instead",
  vim: "is interactive (zg has no terminal input for commands)", vi: "is interactive (zg has no terminal input for commands)", nano: "is interactive (zg has no terminal input for commands)", emacs: "is interactive (zg has no terminal input for commands)", less: "is interactive (zg has no terminal input for commands)", more: "is interactive (zg has no terminal input for commands)", top: "is interactive (zg has no terminal input for commands)", htop: "is interactive (zg has no terminal input for commands)", man: "is interactive (zg has no terminal input for commands)",
  mshta: "runs downloaded scripts", rundll32: "runs arbitrary code", regsvr32: "runs arbitrary code", certutil: "downloads and decodes files", bitsadmin: "downloads files", wscript: "runs scripts", cscript: "runs scripts",
};

const REMOVERS = new Set(["rm", "rmdir", "del", "erase", "rd", "unlink", "shred"]);
const PERMISSION = new Set(["chmod", "chown", "chgrp", "icacls", "attrib", "setfacl"]);
const WRITERS = new Set(["cp", "copy", "xcopy", "robocopy", "mv", "move", "ren", "rename", "mkdir", "md", "touch", "tee", "truncate", "install"]);
const ARCHIVERS = new Set(["tar", "unzip", "zip", "7z", "gzip", "gunzip", "bzip2", "xz", "unrar"]);
const NETWORK = new Set(["curl", "wget", "iwr", "invoke-webrequest", "aria2c"]);
const REMOTE_OPS = new Set(["aws", "gcloud", "az", "terraform", "helm", "heroku", "vercel", "netlify", "firebase", "fly", "flyctl", "gh", "pulumi", "ansible", "ansible-playbook"]);
const READ_ONLY = new Set(["ls", "dir", "pwd", "echo", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "tree", "which", "where", "whoami", "date", "uname", "hostname", "type", "stat", "file", "sort", "uniq", "diff", "cmp", "du", "df", "basename", "dirname", "realpath", "readlink", "true", "false", "cut", "tr", "nl", "id", "uptime", "findstr", "fc", "sha256sum", "md5sum", "shasum", "ver", "vol", "hostid", "locale", "arch", "nproc", "free"]);
const TOOLING = new Set(["tsc", "eslint", "prettier", "vitest", "jest", "mocha", "ava", "tsx", "ts-node", "esbuild", "tsup", "vite", "webpack", "rollup", "parcel", "next", "nuxt", "astro", "svelte-kit", "playwright", "cypress", "pytest", "tox", "nox", "ruff", "mypy", "black", "flake8", "pylint", "isort", "pyright", "cargo", "rustc", "rustfmt", "go", "gofmt", "make", "cmake", "ninja", "gradle", "gradlew", "mvn", "mvnw", "javac", "java", "dotnet", "swift", "swiftc", "gcc", "g++", "clang", "clang++", "cc", "c++", "deno", "bun", "composer", "php", "phpunit", "ruby", "bundle", "rake", "rspec", "mix", "elixir", "dart", "flutter", "kotlinc", "scalac", "sbt", "zig", "nvcc", "pip", "pip3", "pipenv", "poetry", "uv"]);
const NODE_PM = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUNNERS = new Set(["npx", "bunx", "pnpx"]);
const INTERPRETERS = new Set(["node", "python", "python3", "py", "nodejs"]);
const VERSION_ONLY = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help", "-version"]);

function baseOf(program: string): string {
  const name = program.split(/[\\/]/).pop() ?? program;
  return name.toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, "");
}

interface Part {
  risk: CommandRisk;
  reasons: string[];
  warnings: string[];
}

const part = (risk: CommandRisk, reason?: string, warning?: string): Part => ({ risk, reasons: reason ? [reason] : [], warnings: warning ? [warning] : [] });

function flagSet(args: readonly string[]): { has: (...names: string[]) => boolean; chars: (...c: string[]) => boolean } {
  const longs = new Set(args.filter((a) => a.startsWith("--")).map((a) => a.split("=")[0] as string));
  const lower = new Set(args.map((a) => a.toLowerCase()));
  const shorts = new Set(args.filter((a) => /^-[A-Za-z]+$/.test(a)).flatMap((a) => a.slice(1).split("")));
  return { has: (...n) => n.some((x) => longs.has(x) || lower.has(x.toLowerCase())), chars: (...c) => c.some((x) => shorts.has(x)) };
}

function classifyProgram(program: string, args: readonly string[], extraBlocked: ReadonlySet<string>): Part {
  const base = baseOf(program);
  if (/[\\/]/.test(program)) {
    if (["gradlew", "mvnw"].includes(base)) return part("medium", `runs the project's ${base} build wrapper`, "Build wrappers run whatever the project's build files say; they are not inspected.");
    return part("high", `runs a program from inside the project (${program})`, "The program file is not inspected. Only approve programs you trust.");
  }
  if (extraBlocked.has(base)) return part("blocked", `"${base}" is on your blocked-programs list`);
  const blockedReason = BLOCKED[base];
  if (blockedReason) return part("blocked", `${base} ${blockedReason}`);
  const f = flagSet(args);
  const onlyVersion = args.length === 1 && VERSION_ONLY.has(args[0] as string);

  if (REMOVERS.has(base)) {
    if (f.chars("r", "R", "f") || f.has("--recursive", "--force", "/s", "/q", "/f") || args.some((a) => a === "*" || a === "." || a === ".." || a === "/")) return part("blocked", `${base} with recursive, force or wildcard options can delete many files at once`);
    return part("high", `${base} deletes files`, "Deleted files are not backed up. File changes made through zg's edit flow show a diff and keep backups; commands do not.");
  }
  if (PERMISSION.has(base)) return part("high", `${base} changes file permissions or ownership`);
  if (WRITERS.has(base)) return part(base === "mkdir" || base === "md" || base === "touch" ? "medium" : "high", `${base} creates, copies or overwrites files`, "File changes made by commands are not shown as a diff and are not backed up.");
  if (ARCHIVERS.has(base)) return part("high", `${base} can create or extract many files`, "Archives can contain paths that overwrite other files.");
  if (NETWORK.has(base)) return part("high", `${base} downloads from the network`, "Nothing downloaded is executed by zg, but the files may be unsafe.");
  if (REMOTE_OPS.has(base)) return part("high", `${base} acts on remote systems or accounts`);
  if (base === "find") {
    if (f.has("-exec", "-execdir", "-ok", "-okdir")) return part("blocked", "find -exec runs other programs");
    if (f.has("-delete")) return part("high", "find -delete removes files");
    return part("low", "lists files");
  }
  if (base === "sed" || base === "perl" || base === "awk") {
    if (f.has("-i", "--in-place") || args.some((a) => /^-i/.test(a))) return part("high", `${base} -i rewrites files in place`, "In-place edits are not backed up.");
    if (base === "perl" && f.has("-e", "-E")) return part("high", "perl -e runs code from the command line");
    return part("medium", `${base} transforms text`);
  }
  if (base === "git") return classifyGit(args);
  if (NODE_PM.has(base)) return classifyNodePm(base, args);
  if (RUNNERS.has(base)) return part("high", `${base} downloads and runs a package`, "This executes code from the network. Prefer installing and running a project dependency.");
  if (INTERPRETERS.has(base)) return classifyInterpreter(base, args);
  if (READ_ONLY.has(base)) return part("low", "read-only inspection");
  if (TOOLING.has(base)) return classifyTooling(base, args, onlyVersion);
  return part("high", `"${base}" is not a program zg recognises`, "Unknown programs are treated as high risk. Check what it does before approving.");
}

function classifyGit(args: readonly string[]): Part {
  let i = 0;
  while (i < args.length && (args[i] as string).startsWith("-")) {
    const a = args[i] as string;
    if (a === "--no-pager" || a === "--no-optional-locks") i++;
    else if (a === "--version" || a === "-v" || a === "--help") return part("low", "prints git information");
    else return part("high", `git option ${a.split("=")[0]} changes how git runs`, "Options such as -c or --exec-path can make git run other programs.");
  }
  const sub = (args[i] ?? "").toLowerCase();
  const rest = args.slice(i + 1);
  const f = flagSet(rest);
  if (sub === "") return part("low", "prints git help");
  if (["status", "log", "diff", "show", "rev-parse", "ls-files", "describe", "blame", "shortlog", "grep", "rev-list", "ls-tree", "cat-file", "whatchanged", "reflog", "version", "help", "count-objects", "check-ignore", "diff-tree", "name-rev", "merge-base"].includes(sub)) {
    if (f.has("--output", "--ext-diff", "--textconv")) return part("high", `git ${sub} with ${rest.find((a) => /^--(output|ext-diff|textconv)/.test(a)) ?? "an option"} can write files or run helpers`);
    return part("low", `git ${sub} only reads repository data`);
  }
  if (["branch", "tag", "remote", "stash", "config", "worktree", "notes"].includes(sub)) {
    if (sub === "config") return f.has("--get", "--list", "-l", "--get-all") ? part("low", "reads git configuration") : part("high", "git config changes settings that can run programs");
    if (sub === "remote") return rest.length === 0 || (rest.length === 1 && ["-v", "show", "--verbose"].includes(rest[0] as string)) ? part("low", "lists remotes") : part("high", "git remote changes where code is sent");
    if (rest.length === 0 || f.has("--list", "-l", "-a", "--all", "-r", "-v", "-vv", "list")) return part("low", `git ${sub} lists entries`);
    if (f.chars("d", "D") || f.has("--delete", "-d", "-D", "drop", "clear", "prune", "remove")) return part("high", `git ${sub} deletes data`);
    return part("medium", `git ${sub} changes repository data`);
  }
  if (["add", "commit", "checkout", "switch", "restore", "merge", "cherry-pick", "revert", "mv", "init", "apply", "am", "fetch", "pull", "submodule"].includes(sub)) {
    if (sub === "checkout" && rest.includes("--")) return part("high", "git checkout -- discards local changes");
    if (sub === "restore" && !f.has("--staged")) return part("high", "git restore discards local changes");
    if (["fetch", "pull", "submodule"].includes(sub)) return part("high", `git ${sub} uses the network and can change many files`);
    return part("medium", `git ${sub} changes the repository`);
  }
  if (["push", "reset", "clean", "rebase", "clone", "gc", "filter-branch", "update-ref", "rm", "prune", "replace"].includes(sub)) return part("high", `git ${sub} can discard work or change remotes`, "Check the exact arguments carefully.");
  return part("high", `git ${sub} is not a subcommand zg recognises`);
}

function classifyNodePm(pm: string, args: readonly string[]): Part {
  const f = flagSet(args);
  const sub = (args.find((a) => !a.startsWith("-")) ?? "").toLowerCase();
  if (f.has("-g", "--global", "--location=global")) return part("high", `${pm} would change global (system-wide) packages`);
  if (args.length === 0 || (args.length === 1 && VERSION_ONLY.has(args[0] as string))) return part("low", `${pm} prints its version or help`);
  if (["ls", "list", "outdated", "view", "info", "why", "explain", "help", "root", "bin", "prefix", "doctor", "whoami"].includes(sub)) return part("low", `${pm} ${sub} only reads package information`, undefined);
  if (["login", "adduser", "token", "access", "owner", "team", "logout", "profile", "hook", "set-script"].includes(sub)) return part("blocked", `${pm} ${sub} deals with account credentials`);
  if (["publish", "unpublish", "deprecate", "dist-tag"].includes(sub)) return part("high", `${pm} ${sub} changes a public registry`);
  if (["uninstall", "remove", "rm", "un", "prune", "unlink", "cache", "dedupe", "link", "config", "set", "exec", "x", "dlx", "create", "init", "patch", "patch-commit", "rebuild"].includes(sub)) return part("high", `${pm} ${sub} removes or reconfigures packages or runs downloaded code`);
  if (["install", "i", "ci", "add", "update", "up", "upgrade", "audit", "fund", "pack", "clean-install", "install-test", "it"].includes(sub)) {
    const url = args.some((a) => /^(https?:|git\+|github:|file:|git:|ssh:)/i.test(a));
    return url ? part("high", `${pm} ${sub} would install from a URL or repository`) : part("medium", `${pm} ${sub} downloads packages and may run their install scripts`, "Install scripts of dependencies run on your machine.");
  }
  if (["test", "t", "tst", "run", "run-script", "rum", "urn", "start", "stop", "restart", "build", "dev", "lint", "typecheck", "format", "check", "watch", "serve", "preview"].includes(sub)) {
    return part("medium", `${pm} ${sub} runs a script defined in package.json`, "The script's contents are not inspected here; open package.json to see what it does.");
  }
  if (sub === "") return part("medium", `${pm} runs with options only`);
  return part("high", `${pm} ${sub} is not a subcommand zg recognises`);
}

function classifyInterpreter(base: string, args: readonly string[]): Part {
  const f = flagSet(args);
  if (args.length === 0) return part("blocked", `${base} with no arguments opens an interactive prompt, which zg cannot drive`);
  if (args.length === 1 && VERSION_ONLY.has(args[0] as string)) return part("low", `${base} prints its version`);
  if (base === "node" || base === "nodejs") {
    if (f.has("-e", "--eval", "-p", "--print", "-r", "--require", "--import", "--loader", "--experimental-loader", "-i", "--interactive", "--inspect", "--inspect-brk")) return part("high", `${base} would run code from the command line or preload other code`, "Code passed on the command line is not inspected.");
  } else {
    if (f.has("-c") || f.chars("c")) return part("high", `${base} -c runs code from the command line`, "Code passed on the command line is not inspected.");
    const m = args.indexOf("-m");
    if (m >= 0) {
      const mod = (args[m + 1] ?? "").toLowerCase();
      if (["pytest", "unittest", "compileall", "mypy", "ruff", "black", "flake8", "pylint", "isort", "build"].includes(mod)) return part("medium", `${base} -m ${mod} runs a Python tool`, "Test and build tools run project code.");
      if (mod === "pip") return classifyTooling("pip", args.slice(m + 2), false);
      if (mod === "venv" || mod === "ensurepip") return part("medium", `${base} -m ${mod} creates files in the project`);
      return part("high", `${base} -m ${mod || "(module)"} runs a module zg does not recognise`);
    }
    if (f.has("-i") || f.chars("i")) return part("high", `${base} -i would keep an interactive prompt open`);
  }
  const script = args.find((a) => !a.startsWith("-"));
  return part("medium", `${base} runs ${script ?? "a script"}`, "The script's code is not inspected. It can read and change anything your user account can.");
}

function classifyTooling(base: string, args: readonly string[], onlyVersion: boolean): Part {
  if (onlyVersion) return part("low", `${base} prints its version`);
  const sub = (args.find((a) => !a.startsWith("-")) ?? "").toLowerCase();
  const f = flagSet(args);
  if (["pip", "pip3", "pipenv", "poetry", "uv"].includes(base)) {
    if (["list", "show", "freeze", "check", "search", "--version", "help", "debug", "config"].includes(sub) && sub !== "config") return part("low", `${base} ${sub} reads package information`);
    if (["uninstall", "remove", "cache", "purge", "publish", "lock"].includes(sub)) return part("high", `${base} ${sub} removes packages or publishes`);
    if (f.has("--user", "--break-system-packages", "--target") || args.some((a) => /^(https?:|git\+|file:)/i.test(a))) return part("high", `${base} would install outside the project or from a URL`);
    return part("medium", `${base} ${sub || "runs"} installs packages and may run their setup code`, "Package setup code runs on your machine.");
  }
  if (base === "cargo") {
    if (["install", "publish", "login", "owner", "yank", "uninstall", "cache"].includes(sub)) return part(sub === "login" ? "blocked" : "high", `cargo ${sub} installs globally, publishes or handles credentials`);
    return part("medium", `cargo ${sub || "runs"} builds or tests the project`, "Build scripts and tests run project code.");
  }
  if (base === "go") {
    if (["get", "install", "clean", "mod"].includes(sub)) return part("high", `go ${sub} downloads code or changes caches and modules`);
    return part("medium", `go ${sub || "runs"} builds or tests the project`, "Tests and generators run project code.");
  }
  if (base === "composer" || base === "bundle" || base === "dotnet" || base === "mix" || base === "poetry") {
    if (["require", "install", "update", "add", "restore", "remove", "publish", "global"].includes(sub)) return part("high", `${base} ${sub} downloads or removes dependencies`);
  }
  if (["make", "cmake", "ninja", "gradle", "gradlew", "mvn", "mvnw", "sbt", "rake"].includes(base)) return part("medium", `${base} runs the project's build rules`, "Build files can run any command; they are not inspected.");
  return part("medium", `${base} ${sub} runs a development tool on the project`, "Development tools run project code and may write files (caches, build output).");
}

const PATHLIKE = /^(\/|\\|~|\.{1,2}([\\/]|$)|[A-Za-z]:[\\/]|file:)/;
const DOTDOT = /(^|[\\/])\.\.([\\/]|$)/;

/** Looks at every argument that names a place on disk. Returns blocking reasons. */
async function checkPathArgs(args: readonly string[], cwdAbs: string, root: string, flavor: ShellFlavor): Promise<string[]> {
  const reasons: string[] = [];
  for (const raw of args) {
    let value = raw;
    if (value.startsWith("-")) {
      const eq = value.indexOf("=");
      if (eq < 0) continue;
      value = value.slice(eq + 1);
    }
    if (value === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) continue;
    if (flavor === "windows" && /^\/[A-Za-z?]$/.test(value)) continue;
    const looksPath = PATHLIKE.test(value) || DOTDOT.test(value);
    const fileish = looksPath || /[\\/]/.test(value) || /^\.[^./\\]/.test(value) || /\.[A-Za-z0-9]{1,8}$/.test(value);
    if (!fileish) {
      // A plain word can still be the name of a symbolic link that leads out of the project.
      try {
        const real = await fsp.realpath(path.resolve(cwdAbs, value));
        if (!isInside(root, real)) reasons.push(`${shorten(value)} leads outside the project folder through a symbolic link`);
      } catch {
        /* not a path on disk: an ordinary word */
      }
      continue;
    }
    if (value.startsWith("~")) {
      reasons.push(`${shorten(value)} is in your home folder, outside the project`);
      continue;
    }
    const abs = path.resolve(cwdAbs, value);
    if (!isInside(root, abs)) {
      if (looksPath) reasons.push(`${shorten(value)} is outside the project folder`);
      continue;
    }
    let real = abs;
    try {
      real = await fsp.realpath(abs);
    } catch {
      /* does not exist (yet): the lexical check above is all there is to do */
    }
    if (!isInside(root, real)) {
      reasons.push(`${shorten(value)} leads outside the project folder through a symbolic link`);
      continue;
    }
    for (const candidate of new Set([abs, real])) {
      const sens = sensitiveReason(path.relative(root, candidate).split(path.sep).join("/"));
      if (sens) {
        reasons.push(`${shorten(value)} is ${sens}`);
        break;
      }
    }
  }
  return reasons;
}

function shorten(s: string): string {
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

/**
 * Layered risk assessment: (1) the line must be readable, (2) every program in it is classified from
 * structured knowledge about the program and its subcommand/flags, (3) every path-like argument and
 * redirection target is checked against the workspace and the protected-file rules, (4) the overall
 * rating is the highest of all parts. Nothing the AI says about its own command is an input here.
 */
export async function assessCommand(input: PolicyInput): Promise<Assessment> {
  const extra = new Set(input.settings.extraBlockedPrograms.map((p) => p.toLowerCase()));
  const parts: Part[] = [];
  const programs: string[] = [];
  const blockedReasons: string[] = [...(input.parserBlocked ?? [])];
  let usesShell = false;
  const warnings: string[] = [...(input.warnings ?? [])];

  const segments: { tokens: string[]; redirects: { op: string; target: string }[] }[] = [];
  if (input.spec.kind === "direct") {
    segments.push({ tokens: [input.spec.program, ...input.spec.args], redirects: [] });
  } else {
    usesShell = true;
    const a = analyzeShellLine(input.spec.line, input.flavor);
    blockedReasons.push(...a.blocked.filter((b) => !blockedReasons.includes(b)));
    warnings.push(...a.warnings);
    segments.push(...a.segments);
    if (a.segments.length > 1) warnings.push(`Runs ${a.segments.length} commands in one go (${a.operators.filter((o) => o !== "newline").join(" ") || "newline"}): ${a.segments.map((s) => s.tokens[0] ?? "?").join(", ")}.`);
  }

  for (const seg of segments) {
    const program = seg.tokens[0];
    if (program === undefined) {
      blockedReasons.push("a command in the line has no program");
      continue;
    }
    programs.push(baseOf(program));
    parts.push(classifyProgram(program, seg.tokens.slice(1), extra));
    blockedReasons.push(...(await checkPathArgs(seg.tokens.slice(1), input.cwdAbs, input.root, input.flavor)));
    if (/[\\/]/.test(program)) blockedReasons.push(...(await checkPathArgs([program], input.cwdAbs, input.root, input.flavor)));
    for (const r of seg.redirects) {
      if (r.op === "dup") continue;
      if (r.op.startsWith(">")) parts.push(part("high", `redirects output into ${shorten(r.target)}, overwriting or extending a file`, "Redirected writes are not shown as a diff and are not backed up."));
      blockedReasons.push(...(await checkPathArgs([r.target.startsWith("-") ? `./${r.target}` : r.target.includes("/") || r.target.includes("\\") || PATHLIKE.test(r.target) ? r.target : `./${r.target}`], input.cwdAbs, input.root, input.flavor)));
    }
  }
  if (input.spec.kind === "shell") {
    // A pipeline whose last stage is a shell or interpreter would run whatever the earlier stage produced.
    const a = analyzeShellLine(input.spec.line, input.flavor);
    for (const [i, seg] of segments.entries()) {
      if (i === 0 || a.operators[i - 1] !== "|") continue;
      const b = baseOf(seg.tokens[0] ?? "");
      if (["sh", "bash", "zsh", "dash", "ksh", "fish", "powershell", "pwsh", "cmd", "python", "python3", "node", "perl", "ruby", "php"].includes(b)) blockedReasons.push(`output is piped into ${b}, which would run it as code`);
    }
    parts.push(part("high", "uses shell syntax (pipes, chains or redirects) that is interpreted by a shell", "Shell mode is the riskiest way to run a command: a shell reads the whole line."));
  }

  let risk: CommandRisk = "low";
  const reasons: string[] = [];
  for (const p of parts) {
    risk = maxRisk(risk, p.risk);
    reasons.push(...p.reasons);
    warnings.push(...p.warnings);
  }
  if (blockedReasons.length > 0) {
    risk = "blocked";
    reasons.unshift(...blockedReasons);
  }
  const uniq = (xs: string[]): string[] => [...new Set(xs)];
  const needsConfirm = risk !== "blocked" && (risk === "high" || usesShell || (risk === "medium" && input.settings.confirmMedium));
  return { risk, reasons: uniq(reasons), warnings: uniq(warnings), needsConfirm, usesShell, programs: uniq(programs) };
}
