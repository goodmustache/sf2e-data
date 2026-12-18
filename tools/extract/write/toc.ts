// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Block } from "../types.ts";
import type { Placement } from "./markdown.ts";

interface TocNode {
  name: string;
  at: Block;
  first: Block;
  children: Map<string, TocNode>;
}

/**
 * Indented heading tree: each path level once, with the id and page of that level's own block group when it has one. A level
 * whose section resumes after a box is not listed again: the levels read under it later are listed under its first line.
 */
export function writeToc(
  dir: string,
  blocks: Block[],
  placement: Placement,
): void {
  const own = new Map<string, Block>();
  for (const b of blocks) {
    const key = JSON.stringify(b.headings);
    if (!own.has(key)) own.set(key, b);
  }
  const root = new Map<string, TocNode>();
  for (const b of blocks) {
    let level = root;
    b.headings.forEach((name, i) => {
      let node = level.get(name);
      if (node === undefined) {
        node = {
          name,
          at: own.get(JSON.stringify(b.headings.slice(0, i + 1))) ?? b,
          first: b,
          children: new Map(),
        };
        level.set(name, node);
      }
      level = node.children;
    });
  }
  const lines: string[] = [];
  const list = (level: Map<string, TocNode>, depth: number): void => {
    for (const { name, at, first, children } of level.values()) {
      const page = at.page === null ? "-" : at.page;
      lines.push(
        `${"  ".repeat(depth)}- ${name} — p${page} (pdf ${at.pdfPage}) ${at.entry} ${placement[at.id]?.[0] ?? placement[first.id]?.[0] ?? ""}`,
      );
      list(children, depth + 1);
    }
  };
  list(root, 0);
  writeFileSync(join(dir, "toc.md"), `${lines.join("\n")}\n`);
}
