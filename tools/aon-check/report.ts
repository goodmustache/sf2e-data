// SPDX-License-Identifier: Apache-2.0
// Stored results, `differences.md` and the terminal output (AON-003, AON-009).
import type { Store } from "./cache.ts";
import type { ItemResult } from "./types.ts";

export const CLOSING =
  "A match confirms wording only. The maintainer decides which part of each block is mechanics, class `orc` included.";

/** Writes `results/<book>.jsonl`: one line per item, the latest only. */
export function writeResults(
  store: Store,
  book: string,
  items: ItemResult[],
): void {
  throw new Error("not implemented", { cause: [store, book, items] });
}

/** The checked blocks whose `textSha` in the corpus is no longer the stored one. */
export function staleBlocks(
  store: Store,
  corpus: string,
  book: string,
): string[] {
  throw new Error("not implemented", { cause: [store, corpus, book] });
}

/** Writes `differences.md` from all stored results. */
export function writeDifferences(store: Store): void {
  throw new Error("not implemented", { cause: [store] });
}

/** Ids, counts and result names; no page text. */
export function summary(items: ItemResult[], stale: string[]): string[] {
  throw new Error("not implemented", { cause: [items, stale] });
}

/** The lines of `--show`, after "Read, never paste". */
export function details(items: ItemResult[]): string[] {
  throw new Error("not implemented", { cause: [items] });
}
