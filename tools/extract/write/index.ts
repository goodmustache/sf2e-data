// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BookEntry, BookResult } from "../types.ts";
import { writeJsonl } from "./jsonl.ts";
import { writeMarkdown, type Placement } from "./markdown.ts";
import { writeToc } from "./toc.ts";

export { buildCorpusDb } from "./sqlite.ts";

/** Writes `blocks.jsonl`, section Markdown, `toc.md` and `lines.json` (block id to file and line, paths relative to `dir`). */
export const writeBook: (
  dir: string,
  result: BookResult,
  entry: BookEntry,
) => Promise<void> = async (dir, result) => {
  const placement: Placement = {};
  writeJsonl(dir, result.blocks);
  writeMarkdown(dir, result.blocks, placement);
  writeToc(dir, result.blocks, placement);
  writeFileSync(join(dir, "lines.json"), JSON.stringify(placement));
};
