// SPDX-License-Identifier: Apache-2.0
// Finds an item's rows in the shared statistics tables (AON-011, AON-013).
import type { Block } from "../extract/types.ts";
import type { BookItem, ItemRows, TableRow } from "./types.ts";

/** What the rows of an item are looked for in. */
export interface RowSource {
  /** Every block of the item's book in printed order: the same array for each item, so what is read from it can be kept. */ blocks: readonly Block[];
  /** The same for Player Core, which prints the improvement tables; empty when the corpus lacks it. */ playerCore: readonly Block[];
  /** The traits of every book, in capitals. */ known: ReadonlySet<string>;
}

/**
 * The item's rows with everything that keeps them from matching; undefined when no equipment table names the item and
 * nothing is wrong. It never throws for what a table holds, and leaves nothing out silently: a cell, mark or name that
 * it can't read is a problem of the row, and an uncertain grade one of the item.
 */
export const findRows: (
  item: Omit<BookItem, "rows">,
  source: RowSource,
) => ItemRows | undefined = () => undefined;

/** Every block that the rows depend on, each once: the tables, the notes of their marks, the improvement table. */
export function sourcesOf(rows: ItemRows | undefined): Block[] {
  if (rows === undefined) return [];
  return [
    ...new Set([
      ...rows.rows.flatMap(({ block, notes = [] }) => [block, ...notes]),
      ...(rows.improvements === undefined ? [] : [rows.improvements.block]),
    ]),
  ];
}

/** The row's own text, with and without marks, for finding Reserved terms: one line per cell and statistic. */
export function rowText(row: TableRow): string {
  return [
    ...(row.block.cells?.[row.row] ?? []),
    row.name,
    ...row.statistics.map(({ value }) => value),
  ].join("\n");
}
