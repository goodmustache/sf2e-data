// SPDX-License-Identifier: Apache-2.0
import type { OutlineNode } from "./types.ts";

export type Outlined = Omit<OutlineNode, "children"> & {
  mark?: "sidebar" | "map" | "handout" | "chart";
  chapter?: boolean;
  children: Outlined[];
};

const MARKS = {
  sidebar: "sidebar",
  map: "map",
  handout: "handout",
  chart: "chart",
} as const;

/** Strips "Chapter N:" / "Appendix N:" and "Sidebar:" / "Map:" / "Handout:" / "Chart:" prefixes, recording the mark. */
export function normalizeOutline(nodes: OutlineNode[]): Outlined[] {
  return nodes.map((node) => {
    const raw = node.title.trim();
    let title = raw.replace(/^(Chapter|Appendix)\s+\d+:\s*/, "");
    const chapter = title !== raw;
    const m = /^(Sidebar|Map|Handout|Chart):\s*/.exec(title);
    let mark: Outlined["mark"];
    if (m?.[1] !== undefined) {
      mark = MARKS[m[1].toLowerCase() as keyof typeof MARKS];
      title = title.slice(m[0].length);
    }
    const out: Outlined = {
      ...node,
      title,
      children: normalizeOutline(node.children),
    };
    if (mark !== undefined) out.mark = mark;
    if (chapter) out.chapter = true;
    return out;
  });
}

const SKIPPED = new Set(["contents", "table of contents", "index"]);

/**
 * PDF pages of Contents / Table of Contents / Index nodes, through the page before the next node
 * (in outline order) outside the node's subtree. The last such node runs to `lastPage`, else its own page.
 */
export function skipPages(
  nodes: OutlineNode[],
  lastPage?: number,
): Set<number> {
  const flat: { node: OutlineNode; end: number }[] = [];
  const walk = (list: OutlineNode[]): void => {
    for (const node of list) {
      flat.push({ node, end: flat.length });
      const at = flat.length - 1;
      walk(node.children);
      (flat[at] as { end: number }).end = flat.length;
    }
  };
  walk(nodes);
  const pages = new Set<number>();
  flat.forEach((f) => {
    if (
      f.node.pdfPage === undefined ||
      !SKIPPED.has(f.node.title.trim().toLowerCase())
    )
      return;
    const start = f.node.pdfPage;
    let end = lastPage ?? start;
    for (let j = f.end; j < flat.length; j++) {
      const next = flat[j]?.node.pdfPage;
      if (next !== undefined) {
        end = next - 1;
        break;
      }
    }
    for (let p = start; p <= Math.max(start, end); p++) pages.add(p);
  });
  return pages;
}
