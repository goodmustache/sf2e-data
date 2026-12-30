// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { rowText, sourcesOf } from "../../aon-check/rows.ts";
import type { TableRow } from "../../aon-check/types.ts";
import type { Block } from "../../extract/types.ts";

const block = (id: string, cells?: string[][]): Block => ({
  id,
  book: "Invented Book",
  headings: ["Gadgets"],
  entry: "invented/gadgets",
  kind: cells === undefined ? "rules" : "table",
  ...(cells === undefined ? { text: "T tech" } : { cells }),
  page: "1",
  pdfPage: 1,
  class: "orc",
  conf: 1,
  basis: "test",
  textSha: id,
  stage: "test",
});

const table = block("t1", [
  ["Item", "Level"],
  ["GlowboxT", "1*"],
  ["Hoverpan", "2"],
]);
const rowOf = (row: number, more: Partial<TableRow> = {}): TableRow => ({
  block: table,
  row,
  cell: "GlowboxT",
  name: "Glowbox",
  statistics: [{ label: "Level", value: "1", marks: ["*"] }],
  problems: [],
  ...more,
});

describe("sourcesOf", () => {
  it("[AON-012] names each table, note and improvement table once", () => {
    const note = block("n1");
    const better = block("i1", [["Grade", "Level"]]);
    const rows = [rowOf(1, { notes: [note, table] }), rowOf(2)];
    expect(
      sourcesOf({
        rows,
        improvements: { block: better, rows: [] },
        problems: [],
      }),
    ).toEqual([table, note, better]);
  });

  it("[AON-012] names nothing for an item without rows", () => {
    expect(sourcesOf(undefined)).toEqual([]);
  });
});

describe("rowText", () => {
  it("[AON-012] holds the row's cells with and without marks, and no other row", () => {
    expect(rowText(rowOf(1)).split("\n")).toEqual([
      "GlowboxT",
      "1*",
      "Glowbox",
      "1",
    ]);
  });
});
