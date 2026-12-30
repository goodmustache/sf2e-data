// SPDX-License-Identifier: Apache-2.0
// Checks each listed entry against its pages (AON-005, AON-007, AON-009).
import type { ReservedTerm } from "../reserved.ts";
import type { RefContext } from "./crossref.ts";
import type { ItemResult, PageResult, Pair } from "./types.ts";

export interface CheckDeps {
  /** The corpus folder. */
  corpus: string;
  context: RefContext;
  terms: ReservedTerm[];
}

/** `pages` holds the result of each address by its `key`. */
export function checkPairs(
  pairs: Pair[],
  pages: Map<string, PageResult>,
  deps: CheckDeps,
): Promise<ItemResult[]> {
  throw new Error("not implemented", { cause: [pairs, pages, deps] });
}
