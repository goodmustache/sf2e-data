// SPDX-License-Identifier: Apache-2.0
import type { OutlineCorrection, OutlineNode, OutlineRef } from "./types.ts";

export type Outlined = Omit<OutlineNode, "children"> & {
  mark?: "sidebar" | "map" | "handout" | "chart";
  chapter?: boolean;
  children: Outlined[];
};

/** Match key: case, spacing and parentheses ignored, so a printed level suffix "19TH" matches the outline's "(19th)"; "&" reads as "and", the word either may spell out. */
export const key = (s: string): string =>
  s
    .replace(/&/g, "and")
    .replace(/[\s()]+/g, "")
    .toLowerCase();

/** Every node of the outline, in reading order, parents before their children. */
const flatten = (nodes: OutlineNode[]): OutlineNode[] =>
  nodes.flatMap((n) => [n, ...flatten(n.children)]);

/**
 * The outline with a book's corrections applied. Every correction names its nodes as the PDF does, whatever an
 * earlier one changed. Throws when a name matches no node or several, or when a parent lies inside the moved node.
 */
export function correctOutline(
  nodes: OutlineNode[],
  corrections: OutlineCorrection[],
): OutlineNode[] {
  const root: OutlineNode = { title: "", children: structuredClone(nodes) };
  const all = flatten(root.children);
  const find = (ref: OutlineRef): OutlineNode => {
    const found = all.filter(
      (n) => n.pdfPage === ref.pdfPage && key(n.title) === key(ref.title),
    );
    if (found.length !== 1)
      throw new Error(
        `outline correction: "${ref.title}" on PDF page ${ref.pdfPage} matches ${found.length} nodes, not one`,
      );
    return found[0] as OutlineNode;
  };
  const named = corrections.map((c) => ({
    ...c,
    node: find(c),
    parent: c.under && find(c.under),
  }));
  for (const { node, parent, title, pdfPage, under } of named) {
    if (parent === undefined) continue;
    if (flatten([node]).includes(parent))
      throw new Error(
        `outline correction: "${under?.title}" lies inside "${title}", which can't move under it`,
      );
    const from = [root, ...all].find((n) => n.children.includes(node));
    from?.children.splice(from.children.indexOf(node), 1);
    const next = parent.children.findIndex((n) => (n.pdfPage ?? 0) > pdfPage);
    parent.children.splice(
      next === -1 ? parent.children.length : next,
      0,
      node,
    );
  }
  for (const { node, as } of named) if (as !== undefined) node.title = as;
  return root.children;
}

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
