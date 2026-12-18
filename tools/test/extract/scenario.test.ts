// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { readPdf } from "../../extract/pdf/reader.ts";
import {
  chroniclePages,
  chronicleUnits,
} from "../../extract/profiles/scenario.ts";
import type { RawDoc, RawPage, TextItem, Unit } from "../../extract/types.ts";
import { cleanupFixtures, scenarioDoc, writeFixture } from "../pdf-fixture.ts";

afterEach(cleanupFixtures);

function unit(pdfPage: number, text: string, o: Partial<Unit> = {}): Unit {
  return {
    pdfPage,
    role: "P",
    structPath: [],
    text,
    font: "Body",
    size: 10,
    bbox: [0, 0, 1, 1],
    ...o,
  };
}
const item = (str: string, o: Partial<TextItem> = {}): TextItem => ({
  str,
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  font: "Body",
  size: 10,
  hasEOL: false,
  ...o,
});
const page = (pdfPage: number, items: TextItem[]): RawPage => ({
  pdfPage,
  width: 612,
  height: 792,
  items,
});
const docOf = (pages: RawPage[]): RawDoc => ({
  file: "x.pdf",
  sha256: "0".repeat(64),
  pdfPages: pages.length,
  pages,
  outline: [],
});

describe("chroniclePages", () => {
  it("[EXTRACT-017] the page whose text says Chronicle Code is kept; an artifact saying so is not", async () => {
    expect([
      ...chroniclePages(await readPdf(writeFixture(scenarioDoc()))),
    ]).toEqual([2]);
    expect([
      ...chroniclePages(
        await readPdf(writeFixture(scenarioDoc({ chronicle: false }))),
      ),
    ]).toEqual([]);
  });
  it("[EXTRACT-017] the match ignores case and whitespace across items and line ends", () => {
    const doc = docOf([
      page(1, [
        item("CHRONICLE", { hasEOL: true }),
        item("CODE: QZ", { mcid: 3 }),
      ]),
      page(2, [item("Chronicle \n  code")]),
      page(3, [item("Chron"), item("icleCode")]),
      page(4, [item("Chronicle Code", { artifact: true })]),
      page(5, [item("Chronicle Sheet")]),
    ]);
    expect([...chroniclePages(doc)]).toEqual([1, 2, 3]);
  });
});

describe("chronicleUnits", () => {
  it("[EXTRACT-017] [EXTRACT-010] every unit is a form under the scenario outline's Chronicle Sheet node, tables flatten to rows", () => {
    const pages = [
      page(4, [item("Chronicle Code")]),
      page(5, [
        item("CHRONICLE SHEET", { hasEOL: true }),
        item("Chronicle Code"),
      ]),
      page(6, [item("Chronicle Code")]),
    ];
    const doc: RawDoc = {
      ...docOf(pages),
      outline: [
        {
          title: "Lantern Run",
          pdfPage: 1,
          children: [{ title: "Chronicle  sheet", pdfPage: 4, children: [] }],
        },
      ],
    };
    const table = unit(4, "", {
      role: "Table",
      cells: [
        ["Name", "Lamp"],
        ["Gold", "5"],
      ],
      headerRows: 1,
    });
    const out = chronicleUnits(
      [
        unit(4, "Rewards"),
        table,
        unit(5, "CHRONICLE SHEET", { role: "H1" }),
        unit(6, "Rewards"),
      ],
      doc,
    );
    expect(out.map((u) => [u.role, u.headings])).toEqual([
      ["Form", ["Chronicle Sheet"]],
      ["Form", ["Chronicle Sheet"]],
      ["Form", []],
      ["Form", []],
    ]);
    expect(out[1]?.cells).toBeUndefined();
    expect(out[1]?.headerRows).toBeUndefined();
    expect(out[1]?.text).toBe("Name Lamp\nGold 5");
  });
});
