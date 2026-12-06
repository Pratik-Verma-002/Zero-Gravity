import { sanitizeForDisplay, truncate } from "../utils/text";
import type { Style } from "./style";

export interface FsRenderEnv {
  style: Style;
  width: number;
}

const INDENT = "  ";
const BODY = "    ";

function banner(env: FsRenderEnv, title: string): string {
  const dash = env.style.unicode ? "—" : "-";
  return `${INDENT}${env.style.brand(`ZERO GRAVITY ${dash} ${title}`)}`;
}

/** Colour one line of a unified diff or a preview heading. Meaning never depends on colour alone: +/- stay in the text. */
function paintDiffLine(style: Style, line: string): string {
  if (line.startsWith("File:")) return style.gold(line);
  if (line.startsWith("+++") || line.startsWith("---")) return style.bold(line);
  if (line.startsWith("@@")) return style.cyan(line);
  if (line.startsWith("+")) return style.ok(line);
  if (line.startsWith("-")) return style.fail(line);
  if (line.startsWith("\\") || line.startsWith("...")) return style.dim(line);
  if (line.startsWith("Changes:")) return style.bold(line);
  return line;
}

const cut = (text: string, width: number): string => {
  const clean = sanitizeForDisplay(text);
  return clean.length > width ? truncate(clean, width) : clean;
};

/** The approval screen: exactly what will change, taken from the computed change set. */
export function renderChangePreview(env: FsRenderEnv, preview: string, needsConfirm: boolean, stepLabel?: string): string {
  const { style } = env;
  const lines = [banner(env, "CHANGE PREVIEW") + (stepLabel ? `  ${style.dim(stepLabel)}` : ""), ""];
  for (const l of preview.split("\n")) lines.push(`${BODY}${paintDiffLine(style, cut(l, env.width - BODY.length - 1))}`);
  lines.push("", `${INDENT}${style.bold("Nothing has been changed yet.")}`);
  lines.push(`${INDENT}${style.ok("/task approve-step")}${needsConfirm ? style.fail(" confirm") : ""} ${style.dim("to apply these changes")}   ${style.fail("/task skip-step")} ${style.dim("to reject them")}`);
  return lines.join("\n");
}

/** Generic framed text for /project, /tree, /read, /search, /backups, /restore. */
export function renderFsView(env: FsRenderEnv, title: string, content: readonly string[], opts: { diff: boolean; footer?: string }): string {
  const { style } = env;
  const lines = [banner(env, title), ""];
  for (const l of content) lines.push(`${BODY}${opts.diff ? paintDiffLine(style, cut(l, env.width - 6)) : cut(l, env.width - 6)}`);
  if (opts.footer) lines.push("", `${INDENT}${style.dim(cut(opts.footer, env.width - 4))}`);
  return lines.join("\n");
}
