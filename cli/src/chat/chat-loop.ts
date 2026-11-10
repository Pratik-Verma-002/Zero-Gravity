import readline from "node:readline";
import type { TerminalInfo } from "../platform/detect";
import { renderStartup } from "../ui/banner";
import { renderAssistantMessage, renderBlock, renderGoodbye, renderNotice, renderPrompt, type RenderEnv } from "../ui/renderer";
import { Spinner } from "../ui/spinner";
import type { Style } from "../ui/style";
import { clearScreen, getTerminalWidth } from "../ui/terminal";
import { formatError } from "../utils/errors";
import { redactSecrets } from "../utils/redact";
import { sanitizeForDisplay } from "../utils/text";
import { BackendUnavailableError, isAbortError, type ChatBackend } from "./chat-backend";
import type { OutputBlock } from "./output";
import type { ChatSession } from "./session";
import { executeSlashCommand, parseSlashInput, type SlashContext } from "./slash-commands";

/** Why the loop ended. */
export type ChatExitReason = "command" | "eof" | "interrupt";

export interface ChatLoopOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** True only for a real terminal on both ends. Controls prompts, spinner, raw keys and screen clearing. */
  interactive: boolean;
  style: Style;
  backend: ChatBackend;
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
  const { output, session, backend, style, interactive } = options;
  const now = options.now ?? (() => new Date());
  const env = (): RenderEnv => ({ style, width: getTerminalWidth(output) });
  const println = (text: string): void => {
    output.write(`${text}\n`);
  };

  const rl = readline.createInterface({
    input: options.input,
    output,
    terminal: interactive,
    prompt: renderPrompt(style),
    historySize: interactive ? 200 : 0,
  });
  const spinner = new Spinner({ output, enabled: interactive, style });

  let inflight: AbortController | null = null;
  let exitReason = "eof" as ChatExitReason; // mutated from event handlers

  rl.on("SIGINT", () => {
    if (inflight) {
      inflight.abort(); // cancel the running request
    } else if (rl.line.length > 0) {
      rl.write(null, { ctrl: true, name: "u" }); // clear the typed text
    } else {
      exitReason = "interrupt";
      rl.close();
    }
  });
  rl.on("close", () => inflight?.abort());

  const slashContext = (): SlashContext => ({
    session,
    backend,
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

  const printStartup = (): void => {
    println(renderStartup(style, { version: options.version, sessionId: session.shortId, backend: backend.status(), width: getTerminalWidth(output) }));
  };
  const printBlocks = (blocks: readonly OutputBlock[]): void => {
    for (const block of blocks) println(`${renderBlock(env(), block)}\n`);
  };
  const notice = (level: "info" | "warn" | "error", text: string): void => println(`${renderNotice(env(), level, text)}\n`);

  async function requestReply(): Promise<void> {
    const controller = new AbortController();
    inflight = controller;
    if (backend.status().ready) spinner.start("Thinking" + (style.unicode ? "…" : "..."));
    try {
      let text = "";
      for await (const chunk of backend.send({ messages: session.messages, signal: controller.signal })) {
        if (controller.signal.aborted) break;
        // Phase 3 can render incrementally here; Phase 2 collects the full reply first.
        text += chunk.text;
      }
      spinner.stop();
      if (controller.signal.aborted) {
        notice("warn", "Request cancelled.");
      } else if (text.trim() === "") {
        notice("info", "The backend returned an empty reply.");
      } else {
        println(renderAssistantMessage(env(), session.add("assistant", text)));
      }
    } catch (err) {
      spinner.stop();
      if (err instanceof BackendUnavailableError) notice("info", err.message);
      else if (controller.signal.aborted || isAbortError(err)) notice("warn", "Request cancelled.");
      else notice("error", formatError(err).text.replace(/^(unexpected )?error: /, ""));
    } finally {
      spinner.stop();
      inflight = null;
    }
  }

  /** Returns true when the loop should end. */
  async function handleLine(raw: string): Promise<boolean> {
    const text = sanitizeForDisplay(raw).trim();
    if (text === "") return false;

    const parsed = parseSlashInput(text);
    if (parsed) {
      const outcome = executeSlashCommand(parsed, slashContext());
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

    session.add("user", text);
    await requestReply();
    return false;
  }

  printStartup();
  for (const text of options.notices ?? []) notice("warn", redactSecrets(text));

  const prompt = (): void => {
    if (interactive) rl.prompt();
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
  }

  if (interactive && exitReason !== "command") output.write("\n");
  println(renderGoodbye(env()));
  return exitReason;
}
