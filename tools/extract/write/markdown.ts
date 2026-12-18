// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { slug } from "../config.ts";
import type { Block } from "../types.ts";

export const MAX_FILE_CHARS = 32000;
/** Written in front of a `|` inside a table cell. */
const PIPE_ESCAPE = "\\|";
const SECTION_FALLBACK = "front";

/** Where a block landed: file name, and the 1-based line of its first line. */
export type Placement = Record<string, [file: string, line: number]>;

export function entryName(block: Block): string {
  return block.headings[block.headings.length - 1] ?? block.entry;
}

function escapeCell(cell: string): string {
  return cell.split("|").join(PIPE_ESCAPE).split("\n").join(" ");
}

/** Rows are padded to the widest row, so a one-cell banner row keeps its label in the first column. */
function tableLines(cells: string[][]): string[] {
  const width = Math.max(1, ...cells.map((r) => r.length));
  const row = (r: string[]): string =>
    `| ${Array.from({ length: width }, (_, i) => escapeCell(r[i] ?? "")).join(" | ")} |`;
  const lines: string[] = [];
  cells.forEach((r, i) => {
    lines.push(row(r));
    if (i === 0)
      lines.push(
        `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
      );
  });
  return lines;
}

export function blockLines(block: Block): string[] {
  if (block.cells !== undefined) return tableLines(block.cells);
  return (block.text ?? "").split("\n");
}

function commentLine(block: Block): string {
  const parts = [
    `id=${block.entry}`,
    `p=${block.page ?? ""}`,
    `pdf=${block.pdfPage}`,
  ];
  if (block.entryType !== undefined)
    parts.push(
      `type=${block.entryType}`,
      `traits=${(block.traits ?? []).join(",")}`,
    );
  parts.push(`class=${block.class}`);
  return `<!-- ${parts.join(" ")} -->`;
}

/** Consecutive blocks that share the key. */
function runsBy(blocks: Block[], key: (b: Block) => string): Block[][] {
  const runs: Block[][] = [];
  let last: string | undefined;
  for (const b of blocks) {
    const k = key(b);
    if (k !== last) runs.push([]);
    runs[runs.length - 1]?.push(b);
    last = k;
  }
  return runs;
}

/** Every heading level is written once, when the path changes; a new group always repeats its own deepest heading; each block group (entry or section) gets its comment after its own deepest heading. */
function render(blocks: Block[], file: string, placement: Placement): string {
  const lines: string[] = [];
  let path: string[] = [];
  let entry: string | undefined;
  for (const b of blocks) {
    if (b.entry !== entry) {
      entry = b.entry;
      let same = 0;
      while (
        same < path.length &&
        same < b.headings.length - 1 &&
        path[same] === b.headings[same]
      )
        same++;
      for (let i = same; i < b.headings.length; i++)
        lines.push(`${"#".repeat(Math.min(i + 1, 6))} ${b.headings[i]}`);
      if (b.headings.length === 0) lines.push(`# ${b.entry}`);
      lines.push(commentLine(b), "");
      path = b.headings;
    }
    const text = blockLines(b);
    placement[b.id] = [file, lines.length + 1];
    lines.push(...text, "");
  }
  return lines.join("\n");
}

/** Reading view: one file per top path level, split at the second level when over the size limit. */
export function writeMarkdown(
  dir: string,
  blocks: Block[],
  placement: Placement,
): void {
  const files: { name: string; blocks: Block[] }[] = [];
  for (const run of runsBy(blocks, (b) => b.headings[0] ?? "")) {
    const top = slug(run[0]?.headings[0] ?? "") || SECTION_FALLBACK;
    const whole = render(run, "", {});
    if (whole.length <= MAX_FILE_CHARS) {
      files.push({ name: top, blocks: run });
      continue;
    }
    for (const sub of runsBy(run, (b) => b.headings[1] ?? "")) {
      const second = slug(sub[0]?.headings[1] ?? "");
      files.push({
        name: second === "" ? top : `${top}-${second}`,
        blocks: sub,
      });
    }
  }
  files.forEach((f, i) => {
    const file = `${String(i + 1).padStart(2, "0")}-${f.name}.md`;
    writeFileSync(join(dir, file), render(f.blocks, file, placement));
    f.name = file;
  });
}
