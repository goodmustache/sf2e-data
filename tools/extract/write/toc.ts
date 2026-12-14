// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Block } from "../types.ts";
import type { Placement } from "./markdown.ts";

/** Indented heading tree: each path level once, with the id and page of that level's own block group when it has one. */
export function writeToc(dir: string, blocks: Block[], placement: Placement): void {
  const own = new Map<string, Block>();
  for (const b of blocks) {
    const key = JSON.stringify(b.headings);
    if (!own.has(key)) own.set(key, b);
  }
  const lines: string[] = [];
  let path: string[] = [];
  for (const b of blocks) {
    let same = 0;
    while (same < path.length && same < b.headings.length && path[same] === b.headings[same]) same++;
    for (let i = same; i < b.headings.length; i++) {
      const at = own.get(JSON.stringify(b.headings.slice(0, i + 1))) ?? b;
      const page = at.page === null ? "-" : at.page;
      lines.push(`${"  ".repeat(i)}- ${b.headings[i]} — p${page} (pdf ${at.pdfPage}) ${at.entry} ${placement[at.id]?.[0] ?? placement[b.id]?.[0] ?? ""}`);
    }
    path = b.headings;
  }
  writeFileSync(join(dir, "toc.md"), `${lines.join("\n")}\n`);
}
