// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../extract/config.ts";
import { cellMcids, dropGeometry, unionBbox } from "../../extract/geometry.ts";
import type {
  ProfileSettings,
  RawPage,
  StructNode,
  TextItem,
} from "../../extract/types.ts";

const settings: ProfileSettings = {
  bands: {
    sideTabX: 0.89,
    headerY: 0.95785,
    chapterTabY: 0.94508,
    footerY: 0.05109,
  },
  footerFont: "Footer",
  glyphMap: {},
};
const item = (
  str: string,
  x: number,
  y: number,
  extra: Partial<TextItem> = {},
): TextItem => ({
  str,
  x,
  y,
  w: 10,
  h: 10,
  font: "Body",
  size: 10,
  hasEOL: false,
  ...extra,
});
const page = (width: number, height: number, items: TextItem[]): RawPage => ({
  pdfPage: 1,
  width,
  height,
  items,
});

describe("overprints", () => {
  const kept = (items: TextItem[]): string[] =>
    dropGeometry(page(603, 783, items), settings, { map: false }).kept.map(
      (i) => i.str,
    );
  const title = { font: "Title", size: 40 };

  it("[EXTRACT-013] a string printed twice on one spot is kept once", () => {
    expect(
      kept([
        item("LAMP TOWN", 100, 400, title),
        item("LAMP TOWN", 100.5, 399.5, title),
        item("body", 100, 300),
      ]),
    ).toEqual(["LAMP TOWN", "body"]);
  });
  it("[EXTRACT-013] a blank between the two printings does not hide the overprint", () => {
    expect(
      kept([
        item("LAMP TOWN", 100, 400, title),
        item(" ", 180, 400, title),
        item("LAMP TOWN", 100, 400, title),
      ]),
    ).toEqual(["LAMP TOWN", " "]);
  });
  it.each([
    ["further right", item("lamp", 100.6, 400)],
    ["further down", item("lamp", 100, 399.4)],
    ["another size", item("lamp", 100, 400, { size: 11 })],
    ["another font", item("lamp", 100, 400, { font: "Bold" })],
    ["another string", item("lamps", 100, 400)],
  ])("[EXTRACT-013] %s is no overprint", (_, again) => {
    expect(kept([item("lamp", 100, 400), again])).toEqual(["lamp", again.str]);
  });
  it("[EXTRACT-013] a repeated space is kept", () => {
    expect(kept([item(" ", 100, 400), item(" ", 100, 400)])).toEqual([
      " ",
      " ",
    ]);
  });
});

describe("geometry bands", () => {
  it("[EXTRACT-013] side tab, header, chapter tab and footer are dropped on core geometry", () => {
    const p = page(603, 783, [
      item("tab", 560, 400),
      item("hdr", 100, 755),
      item("chap", 100, 744),
      item("2", 300, 19, { font: "Footer" }),
      item("body", 100, 400),
    ]);
    expect(
      dropGeometry(p, settings, { map: false }).kept.map((i) => i.str),
    ).toEqual(["body"]);
  });
  it("[EXTRACT-013] the tagged side-tab band starts at x 536.7 on a 603-pt page: a tab at x 539 goes, body ending a line at 536.1 stays", () => {
    const tagged = loadConfig().profiles.tagged;
    const p = page(603, 783, [
      item("tab", 539, 400, { size: 8 }),
      item(".", 536.1, 400, { w: 1.9 }),
      item("body", 100, 400),
    ]);
    expect(
      dropGeometry(p, tagged, { map: false }).kept.map((i) => i.str),
    ).toEqual([".", "body"]);
  });
  it("[EXTRACT-013] bands scale with page size", () => {
    const p = page(752, 970, [
      item("tab", 700, 400),
      item("hdr", 100, 940),
      item("foot", 300, 40),
      item("body", 100, 400),
      item("edge", 668, 400),
    ]);
    expect(
      dropGeometry(p, settings, { map: false }).kept.map((i) => i.str),
    ).toEqual(["body", "edge"]);
  });
  it("[EXTRACT-013] map pages keep everything but artifacts", () => {
    const p = page(603, 783, [
      item("tab", 560, 400),
      item("art", 100, 400, { artifact: true }),
      item("3", 300, 19, { font: "Footer" }),
    ]);
    const r = dropGeometry(p, settings, { map: true });
    expect(r.kept.map((i) => i.str)).toEqual(["tab", "3"]);
    expect(r.footer).toBe("3");
  });
  it("[EXTRACT-013] footer number is read before it is dropped", () => {
    const p = page(603, 783, [
      item("Page ", 280, 19, { font: "Footer" }),
      item("12", 300, 19, { font: "Footer" }),
      item("9", 100, 19),
      item("body", 100, 400),
    ]);
    const r = dropGeometry(p, settings, { map: false });
    expect(r.footer).toBe("12");
    expect(r.kept.map((i) => i.str)).toEqual(["body"]);
  });
  it("[EXTRACT-013] footer is the last digit run in reading order", () => {
    const p = page(603, 783, [
      item("2", 500, 19, { font: "Footer" }),
      item("#1-01 Title", 100, 19, { font: "Footer" }),
    ]);
    expect(dropGeometry(p, settings, { map: false }).footer).toBe("2");
  });
  it("[EXTRACT-013] an all-digit footer item wins over digits in other text", () => {
    const p = page(603, 783, [
      item("Chapter 1", 300, 19.5, { font: "Footer" }),
      item("2", 40, 19, { font: "Footer" }),
    ]);
    expect(dropGeometry(p, settings, { map: false }).footer).toBe("2");
  });
  it("[EXTRACT-013] a year inside a long legal line in the footer band is not a page number", () => {
    const p = page(603, 783, [
      item("Lamp Press fixture text 2026 all rights", 100, 19),
    ]);
    expect(
      dropGeometry(p, { ...settings, footerFont: undefined }, { map: false })
        .footer,
    ).toBeUndefined();
  });
  it("[EXTRACT-013] any font is read when footerFont is unset, and no digits gives no footer", () => {
    const s = { ...settings, footerFont: undefined };
    expect(
      dropGeometry(page(603, 783, [item("7", 300, 19)]), s, { map: false })
        .footer,
    ).toBe("7");
    expect(
      dropGeometry(page(603, 783, [item("x", 300, 19)]), s, { map: false })
        .footer,
    ).toBeUndefined();
  });
});

describe("table cells in the footer band", () => {
  const node = (
    role: string,
    mcids: number[],
    children: StructNode[] = [],
  ): StructNode => ({ role, mcids, children });
  const struct = node(
    "Document",
    [],
    [
      node(
        "Table",
        [1],
        [
          node(
            "TR",
            [],
            [
              node("TH", [2]),
              node("TD", [3], [node("P", [4], [node("Span", [5])])]),
            ],
          ),
        ],
      ),
      node("P", [6]),
    ],
  );
  const tagged = (items: TextItem[]): RawPage => ({
    ...page(603, 783, items),
    struct,
  });

  it("[EXTRACT-013] cellMcids holds every MCID below a TD or TH, nested nodes included", () => {
    expect(cellMcids(struct)).toEqual(new Set([2, 3, 4, 5]));
    expect(cellMcids(undefined).size).toBe(0);
  });
  it("[EXTRACT-013] footer-band text of a table cell is kept, text of a P or with no MCID is dropped", () => {
    const p = tagged([
      item("head", 100, 35, { mcid: 2 }),
      item("cell", 200, 35, { mcid: 5 }),
      item("para", 300, 35, { mcid: 6 }),
      item("loose", 400, 35),
      item("tab", 560, 35, { mcid: 3 }),
    ]);
    expect(
      dropGeometry(p, settings, { map: false }).kept.map((i) => i.str),
    ).toEqual(["head", "cell"]);
  });
  it("[EXTRACT-013] the page number is read as the footer beside a kept cell, and inside one", () => {
    const beside = dropGeometry(
      tagged([
        item("cell", 100, 35, { mcid: 4 }),
        item("12", 300, 19, { font: "Footer" }),
      ]),
      settings,
      { map: false },
    );
    expect(beside.footer).toBe("12");
    expect(beside.kept.map((i) => i.str)).toEqual(["cell"]);
    expect(
      dropGeometry(
        tagged([item("12", 300, 19, { font: "Footer", mcid: 4 })]),
        settings,
        { map: false },
      ).footer,
    ).toBe("12");
  });
});

describe("unionBbox", () => {
  it("[EXTRACT-013] covers every item's extent, and is all zeros for no items", () => {
    expect(unionBbox([])).toEqual([0, 0, 0, 0]);
    const a = item("a", 10, 20, { w: 5, h: 4 });
    const b = item("b", 30, 5, { w: 10, h: 6 });
    expect(unionBbox([a, b])).toEqual([10, 5, 40, 24]);
  });
});
