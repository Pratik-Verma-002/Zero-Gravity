import { openSecurity } from "../security/factory";
import type { ReportEnv } from "../security/report";
import readline from "node:readline";
import type { TerminalInfo } from "../platform/detect";
import { wrapText } from "../utils/text";
import { renderStartup } from "../ui/banner";
import { PLACEHOLDER, renderWelcome, welcomeIndent, welcomeTier } from "../ui/welcome";
import { Composer } from "../ui/composer/composer";
import { fromReadline, type LineSource } from "./line-source";
import { renderBlock, renderGoodbye, renderNotice, renderPrompt, type RenderEnv } from "../ui/renderer";
import { Spinner } from "../ui/spinner";
import type { Style } from "../ui/style";
import { clearScreen, getTerminalWidth } from "../ui/terminal";
import { formatError } from "../utils/errors";
import { redactSecrets } from "../utils/redact";
import { sanitizeForDisplay } from "../utils/text";
import type { ChatMessage } from "../providers/types";
import { formatUsageLine } from "../ui/renderer";
import { StreamRenderer } from "../ui/stream-renderer";
import { ContextManager } from "../context/context-manager";
import { ContextError } from "../context/context-errors";
import { policyFromSettings } from "../context/context-policy";
import { defaultConfig, type Config } from "../config/schema";
import { AgentController } from "../agent/agent-controller";
import { createProposer } from "../agent/execution/change-proposer";
import { FsToolGateway } from "../agent/execution/fs-gateway";
import { CommandToolGateway } from "../agent/execution/command-gateway";
import { createCommandProposer } from "../agent/execution/command-proposer";
import { CompositeToolGateway } from "../agent/execution/composite-gateway";
import { CommandEngine, type PlatformFacts } from "../execution/command-engine";
import type { ProcessManager } from "../execution/process-manager";
import { ExecController } from "./exec-session";
import { GitController } from "./git-session";
import { McpService } from "../mcp/service";
import { McpToolGateway } from "../agent/execution/mcp-gateway";
import { ExtensionService } from "../extensions/service";
import { allowedCapabilities, RestrictedGateway, toolAllowed } from "../extensions/agents/agent-permissions";
import { withGuidance } from "../extensions/guided-backend";
import type { ChatBackend } from "../providers/backend";
import { createMcpProposer } from "../agent/execution/mcp-proposer";
import type { McpSettings } from "../config/schema";
import { MemoryController } from "./memory-session";
import { MemoryManager } from "../memory/memory-manager";
import { SessionManager } from "../memory/session-manager";
import { Layout, MemoryStore, projectIdFor } from "../memory/memory-store";
import type { OsFamily } from "../platform/detect";
import { GitManager } from "../git/git-manager";
import { createAdvancedService } from "../workflows/factory";
import type { AdvancedService } from "../workflows/service";
import { GitRunner } from "../git/git-runner";
import { GitToolGateway } from "../agent/execution/git-gateway";
import { createCommitSuggester, createConflictExplainer, createGitProposer } from "../agent/execution/git-proposer";
import type { FilesystemManager } from "../filesystem/filesystem-manager";
import { openWorkspace, type Workspace, type WorkspaceInput } from "../filesystem/workspace";
import type { ToolGateway } from "../agent/execution/tool-gateway";
import { buildTaskSummary, summaryToText } from "../agent/reporting/task-summary";
import { renderAgentEvent } from "../ui/agent-renderer";
import { runTurn } from "./engine";
import type { OutputBlock } from "./output";
import type { ChatRuntime } from "./runtime";
import type { ChatSession } from "./session";
import { expandMentions } from "./mentions";
import { expandTemplate, loadCustomCommands, type CustomCommandSet } from "./custom-commands";
import { defaultCatalog, executeSlashCommand, formatProviderError, parseSlashInput, type SlashContext } from "./slash-commands";
import { symbolsFor } from "../ui/symbols";

export const NOT_CONNECTED =
  "No AI provider is connected for this session, so your message was not sent anywhere. Use /provider to choose one (or run `zg provider` outside chat).";

/** Why the loop ended. */
export type ChatExitReason = "command" | "eof" | "interrupt";

export interface ChatLoopOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** True only for a real terminal on both ends. Controls prompts, spinner, raw keys and screen clearing. */
  interactive: boolean;
  style: Style;
  /** Provider/model selected for this session. */
  chat: ChatRuntime;
  /** The `streaming` setting. False asks providers for one complete response instead of a stream. */
  streaming?: boolean;
  /** Context, network and system-prompt settings. Defaults are used for anything omitted. */
  config?: Pick<Config, "context" | "network" | "systemPrompt" | "approvalMode" | "agent"> & Partial<Pick<Config, "filesystem" | "execution" | "git" | "memory" | "sessions" | "mcp" | "extensions" | "advanced" | "security">>;
  /** Where zg was started. Without it, file access is off (used by tests and embedding). */
  workspace?: WorkspaceInput;
  /** Command execution facts. Defaults to the real host; tests inject their own. */
  /** Memory and saved sessions (Phase 9). Without it nothing is saved and /memory and /session say so. */
  memory?: { dataDir: string; os: OsFamily; /** Overrides the project folder found by the workspace. */ projectRoot?: string; saveSetting?: (key: string, value: boolean) => Promise<void>; /** Session id (or prefix) to resume at start. */ resume?: string | null };
  /** MCP servers and integrations (Phase 10). Without it /mcp and /integrations say MCP is not set up. */
  /** Advanced coding features (Phase 12): where zg keeps its index, and the environment language servers inherit from. */
  advanced?: { dataDir: string; os: OsFamily; env: Readonly<Record<string, string | undefined>> };
  /** Security (Phase 13): where the audit log and saved approvals live. Without it they are kept in memory for this session only. */
  security?: { dataDir: string; os: OsFamily; env: Readonly<Record<string, string | undefined>> };
  mcp?: { dataDir: string; os: OsFamily; isTermux?: boolean; env: Readonly<Record<string, string | undefined>>; projectRoot?: string | null; /** Persists new MCP settings to the config file. */ save?: (next: McpSettings) => Promise<void> };
  /** Skills, plugins and custom agents (Phase 11). Without it /skills, /plugins and /agents say they are not set up. */
  extensions?: { dataDir: string; os: OsFamily; termux?: boolean; env: Readonly<Record<string, string | undefined>>; projectRoot?: string | null; /** Builds a backend for an agent that names its own provider (null when it is not ready). */ backendFor?: (provider: string, model: string | null) => Promise<ChatBackend | null>; /** Overrides the Node.js flag check (tests). */ permissionFlag?: () => string | null };
  exec?: { platform?: PlatformFacts; env?: Readonly<Record<string, string | undefined>>; processes?: ProcessManager; customEnvVar?: string | null };
  /** Tool gateway for agent steps. Phase 5 has none (steps that need tools are reported as blocked). */
  gateway?: ToolGateway;
  /** Markdown prompt commands. `globalDir` is the folder for all projects; the project folder is `.zg/commands` in the project. */
  customCommands?: { globalDir: string | null };
  session: ChatSession;
  version: string;
  terminal: TerminalInfo;
  runtime: { node: string; platform: string };
  /** Warnings to show under the startup screen (for example, an unreadable config file). */
  notices?: readonly string[];
  now?: () => Date;
}

/**
 * The interactive chat loop. Uses plain readline line input (no full-screen
 * mode, no alternate screen), so it behaves the same over SSH and in Termux.
 *
 * Keys (interactive mode):
 * - Enter: send the line.
 * - Ctrl+C: cancel the running request; otherwise clear typed text; otherwise exit.
 * - Ctrl+D on an empty line: exit.
 */
export async function runChat(options: ChatLoopOptions): Promise<ChatExitReason> {
  const { output, session, chat: runtime, style, interactive } = options;
  const streamingSetting = options.streaming !== false;
  const now = options.now ?? (() => new Date());
  const settings = {
    context: options.config?.context ?? defaultConfig().context,
    network: options.config?.network ?? defaultConfig().network,
    approvalMode: defaultConfig().approvalMode,
    agent: defaultConfig().agent,
    filesystem: defaultConfig().filesystem,
    execution: defaultConfig().execution,
    git: defaultConfig().git,
    memory: defaultConfig().memory,
    sessions: defaultConfig().sessions,
    mcp: defaultConfig().mcp,
    extensions: defaultConfig().extensions,
    advanced: defaultConfig().advanced,
    security: defaultConfig().security,
  };
  const systemPrompt = options.config?.systemPrompt ?? null;
  settings.approvalMode = options.config?.approvalMode ?? defaultConfig().approvalMode;
  settings.agent = options.config?.agent ?? defaultConfig().agent;
  settings.filesystem = options.config?.filesystem ?? defaultConfig().filesystem;
  settings.execution = options.config?.execution ?? defaultConfig().execution;
  settings.git = options.config?.git ?? defaultConfig().git;
  settings.memory = options.config?.memory ?? defaultConfig().memory;
  settings.sessions = options.config?.sessions ?? defaultConfig().sessions;
  settings.mcp = options.config?.mcp ?? defaultConfig().mcp;
  settings.advanced = options.config?.advanced ?? defaultConfig().advanced;
  settings.security = options.config?.security ?? defaultConfig().security;
  settings.extensions = options.config?.extensions ?? defaultConfig().extensions;
  const workspace: Workspace | null = options.workspace ? await openWorkspace(options.workspace, () => settings.filesystem, () => settings.approvalMode, options.now) : null;
  // Custom prompt commands (Markdown files). Built-in names are reserved.
  const builtinNames = new Set<string>([...defaultCatalog().flatMap((c) => [c.name, ...c.aliases]), "commands"]);
  let custom: CustomCommandSet = { commands: [], problems: [] };
  const reloadCustom = async (): Promise<void> => {
    if (!options.customCommands) return;
    const root = workspace?.manager?.root ?? null;
    custom = await loadCustomCommands({ globalDir: options.customCommands.globalDir, projectDir: root ? `${root}/.zg/commands` : null, reserved: builtinNames });
  };
  await reloadCustom();
  // The central security engine: every guarded layer below gets it, so nothing sensitive bypasses it.
  const secOpened = await openSecurity({ configDir: options.security?.dataDir ?? "", projectRoot: workspace?.manager?.root ?? null, settings: () => settings.security, persist: options.security !== undefined, now });
  const secEngine = secOpened.engine;
  const secReport: ReportEnv = { engine: secEngine, projectRoot: workspace?.manager?.root ?? null, projectPolicyProblem: secOpened.projectPolicyProblem, projectPolicyFile: secOpened.projectPolicyFile, platform: options.security?.os ?? "linux", configDir: options.security?.dataDir ?? "", env: options.security?.env ?? {} };
  workspace?.manager?.setSecurity(secEngine);
  const contextManager = new ContextManager(session, () => policyFromSettings(settings.context));
  const fsGateway = (manager: FilesystemManager): ToolGateway =>
    new FsToolGateway({
      fs: manager,
      settings: () => settings.filesystem,
      approvalMode: () => settings.approvalMode,
      repairs: 1,
      proposer: createProposer({
        backend: () => runtime.backend,
        network: () => settings.network,
        policy: () => policyFromSettings(settings.context),
        repairs: () => settings.agent.maxPlanRepairs,
        onUsage: (usage) => session.recordRequest(usage),
      }),
    });
  const platformFacts: PlatformFacts = options.exec?.platform ?? hostPlatform();
  const cmdProposer = createCommandProposer({
    backend: () => runtime.backend,
    network: () => settings.network,
    policy: () => policyFromSettings(settings.context),
    repairs: () => settings.agent.maxPlanRepairs,
    onUsage: (usage) => session.recordRequest(usage),
  });
  let exec: ExecController | null = null;
  let commandGateway: ToolGateway | null = null;
  let git: GitController | null = null;
  let gitMgr: GitManager | null = null;
  let adv: AdvancedService | null = null;
  let gitGateway: ToolGateway | null = null;
  if (workspace?.manager) {
    const engine = new CommandEngine({
      validator: workspace.manager.validator,
      settings: () => settings.execution,
      approvalMode: () => settings.approvalMode,
      platform: platformFacts,
      env: options.exec?.env ?? process.env,
      customEnvVar: () => options.exec?.customEnvVar ?? null,
      ...(options.exec?.processes ? { processes: options.exec.processes } : {}),
      now,
    });
    engine.setSecurity(secEngine);
    const parts = { fs: workspace.manager, proposer: cmdProposer, settings: () => settings.execution, platform: platformFacts, repairs: 1 };
    exec = new ExecController(engine, parts);
    commandGateway = new CommandToolGateway({ engine, ...parts });
    const fsm = workspace.manager;
    const gitAi = {
      backend: () => runtime.backend,
      network: () => settings.network,
      policy: () => policyFromSettings(settings.context),
      repairs: () => settings.agent.maxPlanRepairs,
      onUsage: (usage: Parameters<typeof session.recordRequest>[0]) => session.recordRequest(usage),
    };
    const gitManager = new GitManager({
      runner: new GitRunner({ engine, settings: () => settings.git, windows: platformFacts.os === "windows" }),
      settings: () => settings.git,
      approvalMode: () => settings.approvalMode,
      projectRoot: fsm.root,
      readFile: async (p) => (await fsm.readForModel(p)).content,
      fileHash: async (p) => {
        try {
          return (await fsm.readForModel(p)).hash;
        } catch {
          return null;
        }
      },
      suggester: createCommitSuggester(gitAi),
    });
    gitManager.setSecurity(secEngine);
    fsm.setApplyHooks(gitManager.hooks());
    gitMgr = gitManager;
    git = new GitController(gitManager, createConflictExplainer(gitAi));
    gitGateway = new GitToolGateway({ git: gitManager, proposer: createGitProposer(gitAi), settings: () => settings.git, repairs: 1 });
  }
  if (workspace?.manager && options.advanced) {
    const ao = options.advanced;
    adv = await createAdvancedService({ fs: workspace.manager, dataDir: ao.dataDir, os: ao.os, env: ao.env, config: () => ({ advanced: settings.advanced, filesystem: settings.filesystem, network: settings.network, context: settings.context }), backend: () => runtime.backend, git: () => gitMgr, width: () => (output as { columns?: number }).columns ?? 80 });
  }
  let mcpService: McpService | null = null;
  let mcpGateway: ToolGateway | null = null;
  let ext: ExtensionService | null = null;
  let mainGateway: ToolGateway | null = null;
  const mcpProposer = createMcpProposer({
    backend: () => runtime.backend,
    network: () => settings.network,
    policy: () => policyFromSettings(settings.context),
    repairs: () => settings.agent.maxPlanRepairs,
    onUsage: (usage) => session.recordRequest(usage),
  });
  if (options.extensions) {
    const xo = options.extensions;
    const fsm = workspace?.manager ?? null;
    ext = new ExtensionService({
      dataDir: xo.dataDir,
      os: xo.os,
      termux: xo.termux ?? xo.os === "android",
      env: xo.env,
      projectRoot: xo.projectRoot ?? fsm?.root ?? null,
      zgVersion: options.version,
      settings: () => settings.extensions,
      config: () => ({ ...settings, streaming: streamingSetting }),
      currentBackend: () => runtime.backend,
      ...(xo.backendFor ? { backendFor: xo.backendFor } : {}),
      gatewayFor: (def) =>
        new RestrictedGateway(
          new CompositeToolGateway({ files: fsm ? fsGateway(fsm) : null, commands: commandGateway, git: gitGateway, mcp: new McpToolGateway({ ...(mcpService ? { mcp: mcpService.manager } : {}), sources: [ext!.pluginTools], approvalMode: () => settings.approvalMode, repairs: 1, proposer: mcpProposer, security: secEngine, toolFilter: () => (id) => toolAllowed(def, id) }) }),
          () => allowedCapabilities(def),
        ),
      available: () => mainGateway?.available(),
      ...(fsm ? { readProjectFile: async (p: string) => (await fsm.readForModel(p)).content } : {}),
      ...(xo.permissionFlag ? { permissionFlag: xo.permissionFlag } : {}),
    });
  }
  if (options.mcp) {
    const mo = options.mcp;
    mcpService = new McpService({
      settings: () => settings.mcp,
      update: async (next) => {
        if (mo.save) await mo.save(next);
        settings.mcp = next; // the live session sees the change at once
      },
      configDir: mo.dataDir,
      env: mo.env,
      windows: mo.os === "windows",
      termux: mo.isTermux ?? mo.os === "android",
      projectRoot: () => mo.projectRoot ?? workspace?.manager?.root ?? null,
      now,
    });
  }
  if (options.mcp || ext) {
    mcpGateway = new McpToolGateway({
      ...(mcpService ? { mcp: mcpService.manager } : {}),
      ...(ext ? { sources: [ext.pluginTools] } : {}),
      approvalMode: () => settings.approvalMode,
      repairs: 1,
      proposer: mcpProposer,
      security: secEngine,
      toolFilter: () => ext?.agents.toolFilter() ?? null,
    });
  }
  let memoryCtl: MemoryController | null = null;
  const background: string[] = [];
  if (options.memory) {
    const mo = options.memory;
    const root = mo.projectRoot ?? workspace?.manager?.root ?? null;
    const project = root ? await projectIdFor(root, mo.os) : null;
    const store = new MemoryStore(new Layout(mo.dataDir, mo.os), now);
    memoryCtl = new MemoryController({
      memory: new MemoryManager({ store, settings: () => settings.memory, project, now }),
      sessions: new SessionManager({ store, settings: () => settings.sessions, project, os: mo.os, now }),
      session,
      runtime,
      memorySettings: () => settings.memory,
      sessionSettings: () => settings.sessions,
      timeoutMs: () => settings.network.requestTimeoutSeconds * 1000,
      ...(mo.saveSetting ? { saveSetting: mo.saveSetting } : {}),
      dataDir: mo.dataDir,
      onProblem: (t) => background.push(t),
    });
  }
  let effectiveSystem: string | null = systemPrompt;
  if (!options.gateway && (workspace?.manager || mcpGateway)) {
    const composite = new CompositeToolGateway({ files: workspace?.manager ? fsGateway(workspace.manager) : null, commands: commandGateway, git: gitGateway, mcp: mcpGateway });
    mainGateway = ext ? new RestrictedGateway(composite, () => ext?.agents.allowedCaps() ?? null) : composite;
  }
  if (ext) {
    await ext.refresh().catch(() => undefined);
  }
  const guided = (): ChatBackend | null => {
    const b = runtime.backend;
    return b && ext ? withGuidance(b, () => ext?.guidance() ?? "") : b;
  };
  const agent = new AgentController({
    backend: guided,
    config: () => ({ ...settings, streaming: streamingSetting }),
    ...(options.gateway ? { gateway: options.gateway } : mainGateway ? { gateway: mainGateway } : {}),
    now,
    onUsage: (usage) => session.recordRequest(usage),
  });
  const env = (): RenderEnv => ({ style, width: getTerminalWidth(output) });
  const println = (text: string): void => {
    output.write(`${text}\n`);
  };

  const termRows = (): number | null => (output as { rows?: number }).rows ?? null;
  const indent = (): number => welcomeIndent(welcomeTier(getTerminalWidth(output), termRows()));
  const spinner = new Spinner({ output, enabled: interactive, style });
  // On a terminal the composer reads keys itself; piped input stays on plain readline.
  const composer = interactive
    ? new Composer({
        input: options.input as ConstructorParameters<typeof Composer>[0]["input"],
        output: output as ConstructorParameters<typeof Composer>[0]["output"],
        style,
        commands: () => [
          ...defaultCatalog(),
          ...(options.customCommands ? [{ name: "commands", aliases: [], summary: "List your custom prompt commands (/commands reload to re-read the files)" }] : []),
          ...custom.commands.map((c) => ({ name: c.name, aliases: [] as string[], summary: c.description })),
        ],
        right: () => {
          const v = runtime.view;
          return v.providerId === null ? "no provider" : `${v.providerName}${v.model ? ` ${style.unicode ? "·" : "-"} ${v.model}` : ""}`;
        },
        placeholder: PLACEHOLDER,
        indent,
        historySize: 200,
      })
    : null;
  const rl: LineSource =
    composer ?? fromReadline(readline.createInterface({ input: options.input, output, terminal: false, prompt: renderPrompt(style), historySize: 0 }));

  let inflight: AbortController | null = null;
  let exitReason = "eof" as ChatExitReason; // mutated from event handlers

  rl.on("SIGINT", () => {
    if (inflight) {
      inflight.abort(); // cancel the running request
    } else if (rl.line.length > 0) {
      rl.clearLine(); // clear the typed text
    } else {
      exitReason = "interrupt";
      rl.close();
    }
  });
  // Closing an interactive terminal (Ctrl+D) abandons any running request. For piped input, EOF just means
  // "no more lines": a request already running must still be allowed to finish and print.
  let rlClosed = false;
  rl.on("close", () => {
    rlClosed = true;
    if (interactive || exitReason !== "eof") inflight?.abort();
  });

  const slashContext = (signal: AbortSignal): SlashContext => ({
    session,
    chat: runtime,
    signal,
    streaming: streamingSetting,
    agent,
    context: contextManager,
    workspace,
    exec,
    git,
    memory: memoryCtl,
    mcp: mcpService,
    ext,
    adv,
    sec: secReport,
    live: { write: (t) => println(t), style, width: () => getTerminalWidth(output) },
    settings,
    systemPrompt: effectiveSystem,
    version: options.version,
    terminal: {
      interactive,
      colorLevel: options.terminal.colorLevel,
      unicode: style.unicode,
      columns: getTerminalWidth(output),
    },
    runtime: options.runtime,
    now,
  });

  const printStartup = (dockable = false): void => {
    if (interactive) {
      const w = renderWelcome(style, { version: options.version, sessionId: session.shortId, view: runtime.view, width: getTerminalWidth(output), rows: (output as { rows?: number }).rows ?? null });
      if (w.tier !== "compact") {
        if (dockable && composer) {
          println(w.top.join("\n"));
          composer.setFooter(w.below.slice(1)); // buttons and status sit under the composer until the first message
        } else {
          println([...w.top, ...w.below.slice(1)].join("\n"));
        }
        return;
      }
    }
    println(renderStartup(style, { version: options.version, sessionId: session.shortId, view: runtime.view, streaming: streamingSetting, width: getTerminalWidth(output) }));
  };
  const printBlocks = (blocks: readonly OutputBlock[]): void => {
    for (const block of blocks) println(`${renderBlock(env(), block)}\n`);
  };
  const notice = (level: "info" | "warn" | "error", text: string): void => println(`${renderNotice(env(), level, text)}\n`);

  // Live task progress. Agent events are rendered here; the controller never touches the terminal.
  let stepWriter: StreamRenderer | null = null;
  agent.bus.subscribe((e) => {
    const agentEnv = { style, width: getTerminalWidth(output) };
    const title = (id: string): string | null => agent.stepTitle(e.taskId, id);
    if (e.type === "task_created") spinner.start(`Understanding the task${symbolsFor(style.unicode).ellipsis}`);
    else if (e.type === "task_analyzed") {
      spinner.stop();
      if (!e.needsClarification) spinner.start(`Planning${symbolsFor(style.unicode).ellipsis}`);
    } else if (e.type === "plan_validated" && !e.valid) {
      spinner.stop();
      spinner.start(`Asking the model to correct the plan${symbolsFor(style.unicode).ellipsis}`);
    } else if (e.type === "step_progress") {
      stepWriter?.push(e.text);
    } else {
      stepWriter?.finish();
      stepWriter = null;
      const line = renderAgentEvent(agentEnv, e, title);
      if (line !== null) {
        spinner.stop();
        println(line);
      }
      if (e.type === "step_started") stepWriter = new StreamRenderer({ write: (t) => void output.write(t), width: () => getTerminalWidth(output), indent: "      " });
      if (e.type === "task_finished" && (e.status === "completed" || e.status === "incomplete")) {
        const view = agent.list().find((t) => t.id === e.taskId);
        if (view) {
          session.add("user", `[Agent task ${view.id}] ${view.request}`);
          session.add("assistant", summaryToText(buildTaskSummary(view)));
        }
      }
    }
  });

  async function requestReply(text: string): Promise<void> {
    const backend = runtime.backend;
    if (backend === null) {
      notice("info", NOT_CONNECTED);
      return;
    }
    const sym = symbolsFor(style.unicode);
    const controller = new AbortController();
    inflight = controller;
    const view = runtime.view;
    // The new message is sent with the history but only becomes part of the history if the turn completes.
    let prepared;
    try {
      prepared = contextManager.prepare({ text, provider: view.providerId ?? backend.id, model: view.model, systemPrompt: effectiveSystem });
    } catch (err) {
      inflight = null;
      if (!(err instanceof ContextError)) throw err;
      notice("error", err.hint ? `${err.message} ${err.hint}` : err.message);
      println(`  ${style.dim("Your message was not added to the conversation. Press the up arrow to edit and resend it.")}\n`);
      return;
    }
    if (prepared.warn) {
      contextManager.markWarned(prepared.warn);
      const pct = Math.round(prepared.budget.percent);
      notice(
        "warn",
        prepared.warn === "compact"
          ? `The conversation is about ${pct}% of the usable context window (estimated). Use /context for details and /compact to free space. Nothing is removed unless you ask.`
          : `The conversation is about ${pct}% of the usable context window (estimated). Use /context for details.`,
      );
    }
    const history: ChatMessage[] = prepared.messages;
    const useStream = streamingSetting && backend.supportsStreaming;
    const writer = new StreamRenderer({ write: (t) => void output.write(t), width: () => getTerminalWidth(output), indent: "    " });
    let headerShown = false;
    const showHeader = (): void => {
      if (headerShown) return;
      headerShown = true;
      spinner.stop();
      println(`\n  ${style.accent(sym.assistant)} ${style.brand("ZERO GRAVITY")}  ${style.dim(`${view.providerName}${view.model ? `${style.unicode ? " · " : " - "}${view.model}` : ""}`)}`);
    };
    spinner.start((useStream ? "Waiting for response" : "Generating response") + sym.ellipsis);
    try {
      const result = await runTurn(backend, history, {
        signal: controller.signal,
        stream: useStream,
        idleTimeoutMs: settings.network.requestTimeoutSeconds * 1000,
        retry: { maxAttempts: settings.network.retry.maxAttempts, baseDelayMs: settings.network.retry.baseDelayMs, maxDelayMs: 30_000 },
        onText: (chunk) => {
          showHeader();
          writer.push(chunk);
        },
        onEvent: (event) => {
          if (event.type !== "stream_retry") return;
          spinner.stop();
          notice("warn", `${event.error.message} Retrying in ${Math.max(1, Math.round(event.delayMs / 1000))}s (attempt ${event.attempt} of ${event.maxAttempts}). Press Ctrl+C to cancel.`);
          spinner.start(`Retrying${sym.ellipsis}`);
        },
      });
      spinner.stop();
      if (result.status === "complete") {
        if (result.text.trim() === "") {
          notice("warn", "The provider finished but returned an empty reply. Nothing was added to the conversation.");
          return;
        }
        writer.finish();
        session.add("user", text);
        session.add("assistant", result.text);
        session.recordRequest(result.usage, contextManager.lastEstimate());
        contextManager.recordReported(result.usage);
        runtime.markReplySucceeded();
        const finish = result.finishReason === "length" ? style.gold(style.unicode ? " · stopped at the length limit" : " - stopped at the length limit") : "";
        println(`\n  ${style.ok(sym.ok)} ${style.ok("Response complete")} ${style.dim(`${style.unicode ? "·" : "-"} ${formatUsageLine(result.usage, style.unicode)}`)}${finish}\n`);
      } else if (result.status === "cancelled") {
        contextManager.recordReported(undefined);
        writer.finish();
        notice("warn", `Request cancelled.${writer.wrote ? " The partial response above was not saved." : ""} Nothing from this turn was added to the conversation.`);
      } else {
        contextManager.recordReported(undefined);
        writer.finish();
        runtime.markReplyFailed(result.error);
        if (writer.wrote) notice("warn", "The response was cut off and is incomplete. The partial text above was not saved.");
        notice("error", formatProviderError(result.error));
        if (result.error.code === "context-length-exceeded") notice("info", "Use /context to see the budget and /compact to free space. If your model supports more, raise context.windowSize.");
        println(`  ${style.dim("Your message was not added to the conversation. Press the up arrow to edit and resend it.")}\n`);
      }
    } finally {
      spinner.stop();
      inflight = null;
    }
  }

  /** Returns true when the loop should end. */
  async function handleLine(raw: string): Promise<boolean> {
    if (memoryCtl || ext) {
      const base = memoryCtl ? await memoryCtl.systemPrompt(systemPrompt) : systemPrompt;
      const g = ext?.guidance() ?? "";
      effectiveSystem = g === "" ? base : `${base ?? ""}${base ? "\n\n" : ""}${g}`;
    }
    for (const b of background.splice(0)) notice("warn", b);
    const text = sanitizeForDisplay(raw).trim();
    if (text === "") return false;

    const parsed = parseSlashInput(text);
    if (parsed && options.customCommands && parsed.name === "commands") {
      if (parsed.args.trim() === "reload") await reloadCustom();
      if (custom.commands.length === 0) {
        notice("info", "No custom commands yet. Put a Markdown file in .zg/commands/ in your project (or in the commands folder of zg's config folder); its text becomes the prompt for /<file name>. Use $ARGUMENTS or $1, $2 for what you type after the name.");
      } else {
        println(`${custom.commands.map((c) => `  /${c.name}  ${style.dim(`${c.scope} - ${c.description}`)}`).join("\n")}\n`);
      }
      for (const p of custom.problems) notice("warn", p);
      return false;
    }
    const customHit = parsed ? custom.commands.find((c) => c.name === parsed.name) : undefined;
    if (parsed && customHit) {
      notice("info", `Sending /${customHit.name} (${customHit.scope} command) as your message.`);
      await requestReply(await withMentions(expandTemplate(customHit.template, parsed.args)));
      return false;
    }
    if (parsed) {
      const controller = new AbortController();
      inflight = controller;
      let outcome;
      try {
        outcome = await executeSlashCommand(parsed, slashContext(controller.signal));
      } finally {
        inflight = null;
        spinner.stop();
        stepWriter?.finish();
        stepWriter = null;
      }
      if (outcome.effect === "exit") {
        exitReason = "command";
        return true;
      }
      if (outcome.effect === "clear-screen" && interactive) {
        clearScreen(output);
        printStartup();
      }
      printBlocks(outcome.blocks);
      return false;
    }

    await requestReply(await withMentions(text));
    return false;
  }

  /** Attach files named with @path (project files only, through the normal file rules). */
  async function withMentions(text: string): Promise<string> {
    const fsm = workspace?.manager;
    if (!fsm || !text.includes("@")) return text;
    const r = await expandMentions(text, async (p, range) => (range ? fsm.read(p, { range }) : fsm.readForModel(p)));
    if (r.attached.length > 0) notice("info", `Attached: ${r.attached.join(", ")}`);
    for (const p of r.problems) notice("warn", p);
    return r.text;
  }

  printStartup(true);
  for (const text of options.notices ?? []) notice("warn", redactSecrets(text));

  if (memoryCtl) {
    const mc = memoryCtl;
    const sep = style.unicode ? "·" : "-";
    const sessionLine = `Session ${session.shortId} ${sep} ${mc.saving ? `saved on this computer for ${settings.sessions.retentionDays === 0 ? "as long as you keep it" : `${settings.sessions.retentionDays} days`}` : "not saved"} ${sep} memory ${settings.memory.enabled ? "on" : "off"}`;
    println(`${wrapText(sessionLine, Math.max(16, getTerminalWidth(output) - 4)).map((l) => `  ${style.dim(l)}`).join("\n")}\n`);
    if (options.memory?.resume) {
      rl.pause(); // piped lines must wait: the loop below is not reading yet
      const outcome = await executeSlashCommand({ name: "session", args: `resume ${options.memory.resume}` }, slashContext(new AbortController().signal));
      printBlocks(outcome.blocks);
      rl.resume();
    }
  }

  const prompt = (): void => {
    // Ctrl+D can close the terminal while a response is still streaming; prompting a closed interface throws.
    if (interactive && !rlClosed) {
      rl.prompt();
    }
  };

  try {
    prompt();
    for await (const line of rl) {
      let done = false;
      try {
        done = await handleLine(line);
      } catch (err) {
        // A bug in one command must never take the whole session down.
        spinner.stop();
        notice("error", formatError(err).text.replace(/^(unexpected )?error: /, ""));
      }
      if (done) break;
      prompt();
    }
  } finally {
    spinner.stop();
    rl.close();
    // Servers zg started are stopped when the chat ends (only the ones it started itself).
    await mcpService?.manager.shutdown();
    await ext?.shutdown();
    await adv?.lsp.stopAll();
    // Make sure nothing keeps the process alive: a TTY stdin left flowing (for example after Ctrl+D
    // arrives while a response is streaming) would otherwise stop Node from exiting.
    options.input.pause?.();
  }

  if (interactive && exitReason !== "command") output.write("\n");
  let saved: string | null = null;
  if (memoryCtl) {
    const mc = memoryCtl;
    const wait = mc.hasSaved && settings.sessions.autoSummarize && runtime.backend !== null;
    if (wait) spinner.start(`Saving the session summary${symbolsFor(style.unicode).ellipsis}`);
    const fin = await mc.finalize(AbortSignal.timeout(Math.max(5, settings.network.requestTimeoutSeconds) * 1000));
    spinner.stop();
    for (const b of background.splice(0)) notice("warn", b);
    if (fin.note) notice("warn", fin.note);
    if (mc.hasSaved) saved = `Session ${session.shortId} was saved on this computer${fin.summary ? ` with a ${fin.summary === "ai" ? "summary" : "plain summary"}` : ""}${fin.remembered ? " and added to project memory" : ""}. Continue it later with: zg sessions resume ${session.shortId}`;
    else saved = settings.sessions.autoSave ? "Nothing was saved (the session had no messages, or there is no project folder)." : "Session saving is off (sessions.autoSave), so nothing was saved.";
  }
  println(renderGoodbye(env(), saved));
  return exitReason;
}

/** What the host looks like to the command engine (Termux is detected separately from other Linux). */
function hostPlatform(): PlatformFacts {
  const termux = Boolean(process.env["TERMUX_VERSION"]) || (process.env["PREFIX"]?.includes("com.termux") ?? false);
  const raw = process.platform as string;
  const os = termux || raw === "android" ? "android" : raw === "linux" ? "linux" : raw === "darwin" ? "macos" : raw === "win32" ? "windows" : "other";
  return { os, isTermux: termux };
}
