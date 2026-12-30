// SPDX-License-Identifier: Apache-2.0
// Compares a book table with a page's table rows (AON-007).
import { normalizeCell, normalizeLabel } from "./normalize.ts";
import type { Segment } from "./types.ts";

const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((cell, i) => cell === b[i]);

/** A title or band row, `["Name"]` or `["Name", "", ""]`, as its one cell; any other row as it is. */
const withoutPadding = (row: string[]) =>
  row[0] !== "" && row.slice(1).every((cell) => cell === "")
    ? row.slice(0, 1)
    : row;

/** The corpus doesn't mark header rows: the header is the first row with more than one filled cell. */
export function sameTable(cells: string[][], rows: Segment[]): boolean {
  const headerAt = cells.findIndex(
    (row) => row.filter((cell) => cell.trim() !== "").length > 1,
  );
  const header = cells[headerAt]?.map(normalizeLabel);
  if (header === undefined || rows.length === 0) return false;
  const book = cells
    .filter((_, i) => i !== headerAt)
    .map((row) => withoutPadding(row.map(normalizeCell)));
  return (
    book.length === rows.length &&
    rows.every(({ kind, row }, i) => {
      if (kind !== "table-row" || row === undefined) return false;
      const page = withoutPadding(row.cells.map(normalizeCell));
      return (
        same(header, row.columns.map(normalizeLabel)) &&
        (page.length === 1 || page.length === header.length) &&
        same(book[i] ?? [], page)
      );
    })
  );
}
