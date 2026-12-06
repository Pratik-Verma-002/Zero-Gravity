import type { ScanEntry } from "./project-scanner";

export interface TreeStyle {
  unicode: boolean;
}

interface Node {
  name: string;
  entry: ScanEntry | null;
  children: Map<string, Node>;
}

/** Render scan entries as an indented tree. Pure: the same entries always give the same text. */
export function renderTree(entries: readonly ScanEntry[], rootName: string, style: TreeStyle): string[] {
  const root: Node = { name: rootName, entry: null, children: new Map() };
  for (const e of entries) {
    let node = root;
    const parts = e.rel.split("/");
    parts.forEach((part, i) => {
      let child = node.children.get(part);
      if (!child) {
        child = { name: part, entry: null, children: new Map() };
        node.children.set(part, child);
      }
      if (i === parts.length - 1) child.entry = e;
      node = child;
    });
  }
  const tee = style.unicode ? "├── " : "|-- ";
  const last = style.unicode ? "└── " : "`-- ";
  const bar = style.unicode ? "│   " : "|   ";
  const lines: string[] = [`${rootName}/`];
  const draw = (node: Node, prefix: string): void => {
    const kids = [...node.children.values()].sort((a, b) => {
      const ad = a.children.size > 0 || a.entry?.kind === "dir" ? 0 : 1;
      const bd = b.children.size > 0 || b.entry?.kind === "dir" ? 0 : 1;
      return ad - bd || (a.name < b.name ? -1 : 1);
    });
    kids.forEach((k, i) => {
      const isLast = i === kids.length - 1;
      const dir = k.children.size > 0 || k.entry?.kind === "dir";
      const label = `${k.name}${dir ? "/" : ""}${k.entry?.kind === "symlink" ? " (link, not followed)" : ""}${k.entry?.protected ? " (protected)" : ""}`;
      lines.push(`${prefix}${isLast ? last : tee}${label}`);
      draw(k, prefix + (isLast ? "    " : bar));
    });
  };
  draw(root, "");
  return lines;
}
