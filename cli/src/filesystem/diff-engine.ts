/** A small, dependency-free line diff (Myers, O(ND)) with unified-diff output. */

export type DiffOp = { t: "eq" | "add" | "del"; line: string };

export interface DiffStats {
  added: number;
  removed: number;
}

const MAX_D = 1_500;

function myers(a: readonly string[], b: readonly string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((line) => ({ t: "add", line }));
  if (m === 0) return a.map((line) => ({ t: "del", line }));
  const max = Math.min(n + m, MAX_D);
  const offset = max;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = -1;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[offset + k - 1] as number) < (v[offset + k + 1] as number))) x = v[offset + k + 1] as number;
      else x = (v[offset + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break outer;
      }
    }
  }
  if (found === -1) {
    // Too different to diff cheaply: report a full replacement (still correct, just not minimal).
    return [...a.map((line): DiffOp => ({ t: "del", line })), ...b.map((line): DiffOp => ({ t: "add", line }))];
  }
  const ops: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d] as Int32Array;
    const k = x - y;
    let pk: number;
    if (k === -d || (k !== d && (prev[offset + k - 1] as number) < (prev[offset + k + 1] as number))) pk = k + 1;
    else pk = k - 1;
    const px = prev[offset + pk] as number;
    const py = px - pk;
    while (x > px && y > py) {
      ops.push({ t: "eq", line: a[x - 1] as string });
      x--;
      y--;
    }
    if (x === px) ops.push({ t: "add", line: b[y - 1] as string });
    else ops.push({ t: "del", line: a[x - 1] as string });
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) {
    ops.push({ t: "eq", line: a[x - 1] as string });
    x--;
    y--;
  }
  return ops.reverse();
}

export function diffLines(oldLines: readonly string[], newLines: readonly string[]): DiffOp[] {
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld--;
    endNew--;
  }
  return [
    ...oldLines.slice(0, start).map((line): DiffOp => ({ t: "eq", line })),
    ...myers(oldLines.slice(start, endOld), newLines.slice(start, endNew)),
    ...oldLines.slice(endOld).map((line): DiffOp => ({ t: "eq", line })),
  ];
}

const NOEOL = "\u0000<no-eol>";

function toLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
    return lines;
  }
  // The last line has no newline: mark it so "x" and "x\n" differ, as they do on disk.
  lines[lines.length - 1] = `${lines[lines.length - 1]}${NOEOL}`;
  return lines;
}

const plain = (l: string): string => (l.endsWith(NOEOL) ? l.slice(0, -NOEOL.length) : l);
const marker = (l: string): string[] => (l.endsWith(NOEOL) ? ["\\ No newline at end of file"] : []);

export interface UnifiedOptions {
  oldLabel: string;
  newLabel: string;
  context?: number;
  /** Stop after this many output lines and say how many were left out. */
  maxLines?: number;
}

export interface UnifiedDiff extends DiffStats {
  text: string;
  changed: boolean;
}

/** Unified diff of two texts (LF line endings). Counts are derived from the diff itself. */
export function unifiedDiff(oldText: string, newText: string, opts: UnifiedOptions): UnifiedDiff {
  const ops = diffLines(toLines(oldText), toLines(newText));
  const added = ops.filter((o) => o.t === "add").length;
  const removed = ops.filter((o) => o.t === "del").length;
  if (added === 0 && removed === 0) return { text: "", added, removed, changed: false };

  const ctx = opts.context ?? 3;
  const out: string[] = [`--- ${opts.oldLabel}`, `+++ ${opts.newLabel}`];
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((o, i) => {
    if (o.t !== "eq") for (let j = Math.max(0, i - ctx); j <= Math.min(ops.length - 1, i + ctx); j++) keep[j] = true;
  });
  let oldNo = 1;
  let newNo = 1;
  let i = 0;
  while (i < ops.length) {
    if (!keep[i]) {
      const o = ops[i] as DiffOp;
      if (o.t !== "add") oldNo++;
      if (o.t !== "del") newNo++;
      i++;
      continue;
    }
    const hunkOldStart = oldNo;
    const hunkNewStart = newNo;
    const body: string[] = [];
    let oldLen = 0;
    let newLen = 0;
    while (i < ops.length && keep[i]) {
      const o = ops[i] as DiffOp;
      if (o.t === "eq") {
        body.push(` ${plain(o.line)}`, ...marker(o.line));
        oldNo++;
        newNo++;
        oldLen++;
        newLen++;
      } else if (o.t === "del") {
        body.push(`-${plain(o.line)}`, ...marker(o.line));
        oldNo++;
        oldLen++;
      } else {
        body.push(`+${plain(o.line)}`, ...marker(o.line));
        newNo++;
        newLen++;
      }
      i++;
    }
    out.push(`@@ -${oldLen === 0 ? hunkOldStart - 1 : hunkOldStart},${oldLen} +${newLen === 0 ? hunkNewStart - 1 : hunkNewStart},${newLen} @@`, ...body);
  }
  let lines = out;
  if (opts.maxLines && out.length > opts.maxLines) lines = [...out.slice(0, opts.maxLines), `... ${out.length - opts.maxLines} more diff lines not shown ...`];
  return { text: lines.join("\n"), added, removed, changed: true };
}
