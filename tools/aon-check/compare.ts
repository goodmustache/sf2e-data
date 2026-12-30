// SPDX-License-Identifier: Apache-2.0
// Matches an entry's blocks with a page's segments (AON-007, AON-009).
import type { RefContext } from "./crossref.ts";
import type { Located } from "./locate.ts";
import type { BookItem, ItemResult } from "./types.ts";

/** Tries each part in `located` and keeps the one with the most confirmed blocks. */
export function compareItem(
  item: BookItem,
  located: Located[],
  context: RefContext,
): ItemResult {
  throw new Error("not implemented", { cause: [item, located, context] });
}
