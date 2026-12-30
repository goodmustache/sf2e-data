// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { sameTable } from "../../aon-check/tables.ts";
import type { Segment } from "../../aon-check/types.ts";

const COLUMNS = ["Depth", "Pearls", "Crabs"];
const page = (cells: string[][], columns = COLUMNS): Segment[] =>
  cells.map((row) => ({
    kind: "table-row",
    text: row.join(" "),
    row: { columns, cells: row },
  }));
const BODY = [
  ["Shallow", "1–2", "—"],
  ["Deep", "1,200", "4"],
];
const BOOK = [["DEPTH", "PEARLS", "CRABS"], ...BODY];

describe("sameTable", () => {
  it("[AON-007] accepts equal rows under the page's column headings", () => {
    expect(
      sameTable(
        BOOK,
        page([
          ["Shallow", "1-2", "–"],
          ["Deep", "1200", "4"],
        ]),
      ),
    ).toBe(true);
  });

  it("[AON-007] accepts a one-cell band row that the page has", () => {
    const rows = page([["Cold Seas", "", ""], ...BODY]);
    expect(
      sameTable([["Depth", "Pearls", "Crabs"], ["Cold Seas"], ...BODY], rows),
    ).toBe(true);
    expect(sameTable([["Cold Seas", "", ""], ...BOOK], rows)).toBe(true);
    expect(sameTable([...BOOK.slice(0, 1), ["Warm Seas"], ...BODY], rows)).toBe(
      false,
    );
  });

  it.each<[string, string[][], Segment[]]>([
    ["swapped headings", [["Depth", "Crabs", "Pearls"], ...BODY], page(BODY)],
    [
      "a changed cell",
      BOOK,
      page([
        ["Shallow", "1–3", "—"],
        ["Deep", "1,200", "4"],
      ]),
    ],
    [
      "a capital in a cell",
      BOOK,
      page([
        ["shallow", "1–2", "—"],
        ["Deep", "1,200", "4"],
      ]),
    ],
    [
      "a dash against an empty cell",
      BOOK,
      page([
        ["Shallow", "1–2", ""],
        ["Deep", "1,200", "4"],
      ]),
    ],
    ["swapped rows", BOOK, page([...BODY].reverse())],
    ["a row the page lacks", BOOK, page(BODY.slice(0, 1))],
    ["a row the book lacks", BOOK.slice(0, 2), page(BODY)],
    ["no row equal to the headings", BODY, page(BODY)],
    ["a title row that the page lacks", [["Sea Table"], ...BOOK], page(BODY)],
    [
      "a band row whose text is in another column",
      [["", "Cold", ""], ...BOOK],
      page([["Cold", "", ""], ...BODY]),
    ],
    [
      "headings that change between the page's rows",
      BOOK,
      [
        ...page(BODY.slice(0, 1)),
        ...page(BODY.slice(1), ["Depth", "Crabs", "Pearls"]),
      ],
    ],
    ["a page without column headings", BOOK, page(BODY, [])],
    [
      "a row shorter than the headings",
      [COLUMNS, ["Deep", "4"]],
      page([["Deep", "4"]]),
    ],
    [
      "a segment that is no row",
      BOOK.slice(0, 2),
      [{ kind: "paragraph", text: "Shallow" }],
    ],
    [
      "a segment of another kind with an equal row",
      BOOK.slice(0, 2),
      page(BODY.slice(0, 1)).map((row) => ({ ...row, kind: "paragraph" })),
    ],
    ["no rows", [COLUMNS], []],
  ])("[AON-007] refuses %s", (_name, cells, rows) => {
    expect(sameTable(cells, rows)).toBe(false);
  });
});
