// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import type { Block } from "./types.ts";

/** Reads a `blocks.jsonl`; `[]` when the file is missing. */
export function readBlocksFile(path: string): Block[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Block);
}
