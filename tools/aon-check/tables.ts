// SPDX-License-Identifier: Apache-2.0
// Compares a book table with a page's table rows (AON-007).
import type { Segment } from "./types.ts";

export function sameTable(cells: string[][], rows: Segment[]): boolean {
  throw new Error("not implemented", { cause: [cells, rows] });
}
