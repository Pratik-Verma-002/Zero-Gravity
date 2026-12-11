/** What the suggestion panel needs to know about a slash command. */
export interface CommandEntry {
  name: string;
  aliases: readonly string[];
  summary: string;
}

export interface Suggestion {
  name: string;
  /** The alias that matched, when the typed text matched an alias instead of the name. */
  alias: string | null;
  summary: string;
  /** Characters of the shown text (name or alias, without the slash) that matched what was typed. */
  matched: number;
}

/**
 * The command-name part of the input, or null when the panel should not be shown:
 * the text must be one line, start with "/", and have no space yet (after a space the user is typing arguments).
 */
export function slashQuery(text: string): string | null {
  if (!text.startsWith("/") || /\s/.test(text)) return null;
  return text.slice(1).toLowerCase();
}

/**
 * Commands whose name (or alias) starts with the query. Only when nothing starts with it,
 * commands that merely contain it are offered, so "/d" lists the commands beginning with d.
 */
export function filterCommands(entries: readonly CommandEntry[], query: string): Suggestion[] {
  const prefix: Suggestion[] = [];
  const inside: Suggestion[] = [];
  for (const e of entries) {
    if (e.name.startsWith(query)) {
      prefix.push({ name: e.name, alias: null, summary: e.summary, matched: query.length });
      continue;
    }
    const alias = e.aliases.find((a) => a.startsWith(query));
    if (alias !== undefined) {
      prefix.push({ name: e.name, alias, summary: e.summary, matched: query.length });
      continue;
    }
    if (query.length > 0 && e.name.includes(query)) inside.push({ name: e.name, alias: null, summary: e.summary, matched: query.length });
  }
  const byName = (a: Suggestion, b: Suggestion): number => a.name.localeCompare(b.name);
  return (prefix.length > 0 ? prefix : inside).sort(byName);
}

/** Selection and scrolling state for the panel. */
export class SuggestionList {
  items: Suggestion[] = [];
  selected = 0;
  offset = 0;
  /** Esc closes the panel until the text changes. */
  dismissed = false;
  private lastQuery: string | null = null;

  constructor(private pageSize = 6) {}

  /** Recompute from the current text. Keeps the selection on the same command when it is still listed. */
  update(entries: readonly CommandEntry[], text: string): void {
    const query = slashQuery(text);
    if (query !== this.lastQuery) this.dismissed = false;
    this.lastQuery = query;
    if (query === null) {
      this.items = [];
      this.selected = 0;
      this.offset = 0;
      return;
    }
    const keep = this.items[this.selected]?.name;
    this.items = filterCommands(entries, query);
    const at = keep === undefined ? -1 : this.items.findIndex((s) => s.name === keep);
    this.selected = at >= 0 ? at : 0;
    this.scrollIntoView();
  }

  /** Whether the panel is showing (including its "no matching commands" message). */
  get open(): boolean {
    return this.lastQuery !== null && !this.dismissed;
  }

  get current(): Suggestion | null {
    return this.open ? (this.items[this.selected] ?? null) : null;
  }

  move(delta: number): void {
    if (this.items.length === 0) return;
    this.selected = (this.selected + delta + this.items.length) % this.items.length;
    this.scrollIntoView();
  }

  dismiss(): void {
    this.dismissed = true;
  }

  get visible(): Suggestion[] {
    return this.items.slice(this.offset, this.offset + this.pageSize);
  }

  setPageSize(n: number): void {
    this.pageSize = Math.max(1, n);
    this.scrollIntoView();
  }

  private scrollIntoView(): void {
    if (this.selected < this.offset) this.offset = this.selected;
    if (this.selected >= this.offset + this.pageSize) this.offset = this.selected - this.pageSize + 1;
    this.offset = Math.max(0, Math.min(this.offset, Math.max(0, this.items.length - this.pageSize)));
  }
}
