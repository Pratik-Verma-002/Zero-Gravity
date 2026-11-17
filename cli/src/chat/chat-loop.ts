import readline from "node:readline";
import type { TerminalInfo } from "../platform/detect";
import { renderStartup } from "../ui/banner";
import { renderBlock, renderGoodbye, renderNotice, renderPrompt, type RenderEnv } from "../ui/renderer";
import { Spinner } from "../ui/spinner";
import type { Style } from "../ui/style";
import { clearScreen, getTerminalWidth } from "../ui/terminal";
import { formatError } from "../utils/errors";
import { redactSecrets } from "../utils/redact";
import { sanitizeForDisplay } from "../utils/text";
import type { ChatMessage } from "../providers/types";
import { formatUsageLine } from "../ui/renderer";
import { runTurn } from "./engine";
import type { OutputBlock } from "./output";
import type { ChatRuntime } from "./runtime";
import type { ChatSession } from "./session";
import { executeSlashCommand, formatProviderError, parseSlashInput, type SlashContext } from "./slash-commands";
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
  // Closing an interactive terminal (Ctrl+D) abandons any running request. For piped input, EOF just means
  // "no more lines": a request already running must still be allowed to finish and print.
  rl.on("close", () => {
    if (interactive || exitReason !== "eof") inflight?.abort();
  });

  const slashContext = (signal: AbortSignal): SlashContext => ({
    session,
    chat: runtime,
    signal,
    streaming: streamingSetting,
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
    println(renderStartup(style, { version: options.version, sessionId: session.shortId, view: runtime.view, streaming: streamingSetting, width: getTerminalWidth(output) }));
  };
  const printBlocks = (blocks: readonly OutputBlock[]): void => {
    for (const block of blocks) println(`${renderBlock(env(), block)}\n`);
  };
  const notice = (level: "info" | "warn" | "error", text: string): void => println(`${renderNotice(env(), level, text)}\n`);

  /** Writes streamed text with the chat indent, tracking line starts so wrapped output stays tidy. */
  const makeStreamWriter = (): { write(text: string): void; finish(): void; wrote: boolean } => {
    let atLineStart = true;
    const state = {
      wrote: false,
      write(text: string): void {
        const clean = sanitizeForDisplay(text);
        if (clean === "") return;
        state.wrote = true;
        let out = "";
        for (const ch of clean) {
          if (atLineStart && ch !== "\n") out += BODY;
          out += ch;
          atLineStart = ch === "\n";
        }
        output.write(out);
      },
      finish(): void {
        if (state.wrote && !atLineStart) output.write("\n");
        atLineStart = true;
      },
    };
    return state;
  };
  const BODY = "    ";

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
    const history: ChatMessage[] = [...session.messages.map((m) => ({ role: m.role, content: m.content })), { role: "user", content: text }];
    const useStream = streamingSetting && backend.supportsStreaming;
    const writer = makeStreamWriter();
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
        onText: (chunk) => {
          showHeader();
          writer.write(chunk);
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
        session.recordRequest(result.usage);
        runtime.markReplySucceeded();
        const finish = result.finishReason === "length" ? style.gold(style.unicode ? " · stopped at the length limit" : " - stopped at the length limit") : "";
        println(`\n  ${style.ok(sym.ok)} ${style.ok("Response complete")} ${style.dim(`${style.unicode ? "·" : "-"} ${formatUsageLine(result.usage, style.unicode)}`)}${finish}\n`);
      } else if (result.status === "cancelled") {
        writer.finish();
        notice("warn", `Request cancelled.${writer.wrote ? " The partial response above was not saved." : ""} Nothing from this turn was added to the conversation.`);
      } else {
        writer.finish();
        runtime.markReplyFailed(result.error);
        if (writer.wrote) notice("warn", "The response was cut off and is incomplete. The partial text above was not saved.");
        notice("error", formatProviderError(result.error));
        println(`  ${style.dim("Your message was not added to the conversation. Press the up arrow to edit and resend it.")}\n`);
      }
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
      const controller = new AbortController();
      inflight = controller;
      let outcome;
      try {
        outcome = await executeSlashCommand(parsed, slashContext(controller.signal));
      } finally {
        inflight = null;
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

    await requestReply(text);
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
    // Make sure nothing keeps the process alive: a TTY stdin left flowing (for example after Ctrl+D
    // arrives while a response is streaming) would otherwise stop Node from exiting.
    options.input.pause?.();
  }

  if (interactive && exitReason !== "command") output.write("\n");
  println(renderGoodbye(env()));
  return exitReason;
}
