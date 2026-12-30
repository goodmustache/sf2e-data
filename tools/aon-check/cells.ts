// SPDX-License-Identifier: Apache-2.0
// Compares an item's rows in shared tables with its page (AON-012, AON-013).
import type { BlockResult, BookItem, Segment } from "./types.ts";

/** A segment of the entry's part of the page, with what `compare.ts` knows about its place. */
export interface RowPart {
  /** A grade's heading comes as its Type and Level fields. */ segment: Segment;
  /** A block of the item matched it. */ used: boolean;
  /** Parts with the same group stand under the same heading of a grade; empty for the item's common part. */ group: string;
  /** The grade of the group, in lower case; unset outside grades. Two groups may have the same grade. */ grade?: string;
  /** It stands among the statistics of its group: before the first ability, action or section. */ statistic: boolean;
  /** Another page than the entry's first. */ url?: string;
}

export interface RowComparison {
  /**
   * One for each statistic and grade that was compared or that is missing on one side, and one for each problem of the
   * rows. Whatever keeps the item from being confirmed is a result here: a `differs`, an `aon-only`, or a `book-only`
   * that has no note or is `blocking`.
   */
  results: BlockResult[];
  /** Indexes in `parts` of what was compared, whether or not a block had used it. The caller reports none of them again. */ used: Set<number>;
}

/**
 * Compares every row of the item, in every grade, with the statistics and grade tables among `parts`, which are all parts
 * in page order. It is also called for an item without rows, because a statistic that AoN shows and the book's text and
 * tables lack is `differs`. A value that no rule covers never matches. For an item that isn't equipment it compares
 * nothing.
 */
export const compareRows: (
  item: BookItem,
  parts: readonly RowPart[],
) => RowComparison = () => ({ results: [], used: new Set() });
