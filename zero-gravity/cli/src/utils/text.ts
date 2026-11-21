/**
 * Make untrusted text safe to print: normalises newlines, expands tabs and
 * removes control characters (including ESC) so pasted or model-generated
 * text cannot inject terminal escape sequences.
 */
export function sanitizeForDisplay(text: string): string {
  let out = "";
  for (const ch of text.replace(/\r\n?/g, "\n")) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\n") out += ch;
    else if (ch === "\t") out += "  ";
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    else out += ch;
  }
  return out;
}

/** Greedy word wrap. Preserves existing line breaks and hard-breaks over-long words. Counts UTF-16 units. */
export function wrapText(text: string, width: number): string[] {
  const limit = Math.max(8, Math.floor(width));
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph.trim() === "") {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (w.length > limit) {
        if (current) {
          lines.push(current);
          current = "";
        }
        lines.push(w.slice(0, limit));
        w = w.slice(limit);
      }
      if (current === "") current = w;
      else if (current.length + 1 + w.length <= limit) current += ` ${w}`;
      else {
        lines.push(current);
        current = w;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

/** Collapse to one line and cut to `max` characters, adding an ellipsis when cut. */
export function truncate(text: string, max: number, ellipsis = "…"): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - ellipsis.length))}${ellipsis}`;
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Local time as HH:MM. */
export function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Local date and time as YYYY-MM-DD HH:MM:SS. */
export function formatDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${formatClock(date)}:${pad2(date.getSeconds())}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}
