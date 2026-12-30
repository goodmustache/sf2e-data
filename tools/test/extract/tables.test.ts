// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { joinPage } from "../../extract/join.ts";
import { readPdf } from "../../extract/pdf/reader.ts";
import { mergeTables, pageTables, spliceTables } from "../../extract/tables.ts";
import type {
  ProfileSettings,
  RawDoc,
  RawPage,
  StructNode,
  TextItem,
  Unit,
} from "../../extract/types.ts";
import { cleanupFixtures, taggedBook, writeFixture } from "../pdf-fixture.ts";

afterEach(cleanupFixtures);

const settings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.9, chapterTabY: 0.9, footerY: 0.05 },
  glyphFont: "Type3",
};

async function load(): Promise<RawDoc> {
  return readPdf(writeFixture(taggedBook()));
}
const keptOf = (doc: RawDoc, n: number) =>
  (doc.pages[n - 1]?.items ?? []).filter((i) => !i.artifact);
const tablesOf = (doc: RawDoc, n: number): Unit[] =>
  pageTables(doc.pages[n - 1]!, keptOf(doc, n), settings);

describe("tables", () => {
  it("[EXTRACT-014] cells from TR/TH/TD", async () => {
    const doc = await load();
    const [t] = tablesOf(doc, 4);
    expect(t?.role).toBe("Table");
    expect(t?.headerRows).toBe(1);
    expect(t?.cells?.[0]).toEqual(["Lamp", "Brightness", "Cost"]);
    expect(t?.cells?.[2]).toEqual(["Candle", "dim", "1 cr"]);
    expect(t?.cells).toHaveLength(5);
  });

  it("[EXTRACT-014] ghost rows from the previous page are dropped", async () => {
    const doc = await load();
    const [t] = tablesOf(doc, 5);
    expect(t?.cells).toEqual([
      ["Beacon", "blazing", "40 cr"],
      ["Glow rod", "dim", "2 cr"],
    ]);
  });

  it("[EXTRACT-014] banner row kept as group label", async () => {
    const doc = await load();
    const [t] = tablesOf(doc, 4);
    expect(t?.bannerRows).toEqual([1]);
    expect(t?.cells?.[1]).toEqual(["Small Lamps"]);
  });

  it("[EXTRACT-014] split table merges across pages with pageEnd", async () => {
    const doc = await load();
    const merged = mergeTables([...tablesOf(doc, 4), ...tablesOf(doc, 5)]);
    expect(merged).toHaveLength(1);
    const t = merged[0]!;
    expect(t.pdfPage).toBe(4);
    expect(t.pageEnd).toBe(5);
    expect(t.cells).toHaveLength(7);
    expect(t.cells?.[6]).toEqual(["Glow rod", "dim", "2 cr"]);
    expect(t.bannerRows).toEqual([1]);
    expect(t.headerRows).toBe(1);
  });

  it("[EXTRACT-014] trait line nested in a P is split out", async () => {
    const doc = await load();
    const [t] = tablesOf(doc, 3);
    expect(t?.role).toBe("TraitLine");
    expect(t?.text).toBe("UNCOMMON LIGHT TOOL");
    expect(t?.cells).toEqual([["UNCOMMON", "LIGHT", "TOOL"]]);
    const page = doc.pages[2]!;
    const joined = joinPage(page, keptOf(doc, 3), settings);
    expect(joined.some((u) => u.role === "P" && u.text === "TOOL")).toBe(true);
    const spliced = spliceTables(joined, tablesOf(doc, 3));
    expect(
      spliced.filter((u) => u.role === "TraitLine").map((u) => u.text),
    ).toEqual(["UNCOMMON LIGHT TOOL"]);
    expect(spliced.some((u) => u.text === "TOOL")).toBe(false);
    expect(spliced.some((u) => u.role === "Table")).toBe(false);
  });

  it("[EXTRACT-014] splice replaces placeholders in order", async () => {
    const doc = await load();
    const joined = joinPage(doc.pages[3]!, keptOf(doc, 4), settings);
    const spliced = spliceTables(joined, tablesOf(doc, 4));
    expect(spliced.filter((u) => u.role === "Table")).toHaveLength(1);
    expect(spliced.find((u) => u.role === "Table")?.cells).toHaveLength(5);
  });

  it("[EXTRACT-014] different column counts never merge", async () => {
    const doc = await load();
    const [a] = tablesOf(doc, 4);
    const [b] = tablesOf(doc, 5);
    const wide = { ...b!, cells: b!.cells!.map((r) => [...r, "x"]) };
    expect(mergeTables([a!, wide])).toHaveLength(2);
  });

  it("[EXTRACT-014] a non-matching repeated header blocks the merge", async () => {
    const doc = await load();
    const [a] = tablesOf(doc, 4);
    const [b] = tablesOf(doc, 5);
    const other = {
      ...b!,
      headerRows: 1,
      cells: [["Lamp", "Glow", "Cost"], ...b!.cells!],
    };
    expect(mergeTables([a!, other])).toHaveLength(2);
    const same = { ...b!, headerRows: 1, cells: [a!.cells![0]!, ...b!.cells!] };
    const merged = mergeTables([a!, same]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.cells).toHaveLength(7);
  });

  it("[EXTRACT-014] noMcid units between page-final and next-page tables do not block the merge", async () => {
    const doc = await load();
    const [a] = tablesOf(doc, 4);
    const [b] = tablesOf(doc, 5);
    const loose: Unit = {
      pdfPage: 4,
      role: "P",
      structPath: [],
      text: "x",
      font: "",
      size: 1,
      bbox: [0, 0, 1, 1],
      noMcid: true,
    };
    const out = mergeTables([a!, loose, b!]);
    expect(out.map((u) => u.role)).toEqual(["Table", "P"]);
    expect(out[0]?.pageEnd).toBe(5);
    expect(out[0]?.cells).toHaveLength(7);
  });
});

function item(str: string, mcid: number, y: number): TextItem {
  return {
    str,
    x: 10,
    y,
    w: 40,
    h: 10,
    font: "Body",
    size: 10,
    hasEOL: false,
    mcid,
  };
}
const node = (
  role: string,
  mcids: number[],
  children: StructNode[] = [],
): StructNode => ({ role, mcids, children });
const tbl = (...cells: [string, number][]): StructNode =>
  node(
    "Table",
    [],
    [
      node(
        "TR",
        [],
        cells.map(([, m]) => node("TD", [m])),
      ),
    ],
  );
const pageOf = (struct: StructNode): RawPage => ({
  pdfPage: 1,
  width: 600,
  height: 800,
  items: [],
  struct,
});

describe("trait lines and discovery", () => {
  it.each([
    ["prose", "the lamp hums"],
    ["a trait word before prose", "LIGHT lamp"],
    ["a trait word before a number", "LIGHT 2"],
  ])(
    "[EXTRACT-014] sibling text that is %s is not absorbed into a nested trait line",
    (_, text) => {
      const kept = [item("UNCOMMON", 0, 700), item(text, 1, 690)];
      const page = pageOf(
        node(
          "Document",
          [],
          [node("P", [], [tbl(["UNCOMMON", 0]), node("Span", [1])])],
        ),
      );
      const tables = pageTables(page, kept, settings);
      expect(tables.map((t) => t.text)).toEqual(["UNCOMMON"]);
      const spliced = spliceTables(joinPage(page, kept, settings), tables);
      expect(spliced.map((u) => [u.role, u.text])).toEqual([
        ["TraitLine", "UNCOMMON"],
        ["P", text],
      ]);
    },
  );

  it("[EXTRACT-014] the text a trait line absorbed is not printed again, on either side of the table", () => {
    const kept = [
      item("UNCOMMON", 0, 700),
      item("LIGHT", 1, 700),
      item("TOOL", 2, 690),
    ];
    const uncommon = tbl(["UNCOMMON", 0]);
    const light = node("Span", [1]);
    const spliced = (...inside: StructNode[]): string[] => {
      const page = pageOf(
        node("Document", [], [node("P", [], inside), node("P", [2])]),
      );
      return spliceTables(
        joinPage(page, kept, settings),
        pageTables(page, kept, settings),
      ).map((u) => u.text);
    };
    expect(spliced(uncommon, light)).toEqual(["UNCOMMON LIGHT", "TOOL"]);
    expect(spliced(light, uncommon)).toEqual(["UNCOMMON LIGHT", "TOOL"]);
    expect(spliced(uncommon, tbl(["TOOL", 2]), light)).toEqual([
      "UNCOMMON LIGHT",
      "TOOL",
      "TOOL",
    ]);
  });

  it("[EXTRACT-014] a paragraph beside a nested trait line stays unless the line absorbed it", () => {
    const kept = [
      item("UNCOMMON", 0, 700),
      item("LIGHT", 1, 700),
      item("LIGHT", 2, 740),
      item("LIGHT", 3, 660),
    ];
    const spliced = (...paras: StructNode[]): [string, number][] => {
      const page = pageOf(node("Document", [], paras));
      return spliceTables(
        joinPage(page, kept, settings),
        pageTables(page, kept, settings),
      ).map((u) => [u.text, u.bbox[1]]);
    };
    const above = node("P", [2]);
    const below = node("P", [3]);
    const oneCell = tbl(["UNCOMMON", 0]);
    const twoCells = tbl(["UNCOMMON", 0], ["LIGHT", 1]);
    const rest = node("Span", [1]);
    const all = [
      ["LIGHT", 740],
      ["UNCOMMON LIGHT", 700],
      ["LIGHT", 660],
    ];
    // The table's own last cell reads like its neighbors.
    expect(spliced(above, node("P", [], [twoCells]), below)).toEqual(all);
    // The absorbed text reads like its neighbors, which are not it.
    expect(spliced(above, node("P", [], [oneCell, rest]), below)).toEqual(all);
    expect(spliced(above, node("P", [], [rest, oneCell]), below)).toEqual(all);
    // A line that absorbed nothing leaves the next paragraph alone.
    expect(
      spliced(above, node("P", [], [oneCell]), node("P", [1]), below),
    ).toEqual([
      ["LIGHT", 740],
      ["UNCOMMON", 700],
      ["LIGHT", 700],
      ["LIGHT", 660],
    ]);
  });

  it("[EXTRACT-014] text under P > Div is never absorbed or doubled", () => {
    const kept = [item("UNCOMMON", 0, 700), item("WIDE", 1, 690)];
    const page = pageOf(
      node(
        "Document",
        [],
        [node("P", [], [tbl(["UNCOMMON", 0]), node("Div", [1])])],
      ),
    );
    const tables = pageTables(page, kept, settings);
    expect(tables.map((t) => t.text)).toEqual(["UNCOMMON"]);
    const spliced = spliceTables(joinPage(page, kept, settings), tables);
    expect(spliced.filter((u) => u.text.includes("WIDE"))).toHaveLength(1);
  });

  it("[EXTRACT-014] a Table under P > Span is not a table; later tables still pair", () => {
    const kept = [
      item("HIDDEN", 0, 700),
      item("Zed", 1, 650),
      item("1 cr", 2, 650),
    ];
    const page = pageOf(
      node(
        "Document",
        [],
        [
          node("P", [], [node("Span", [], [tbl(["HIDDEN", 0])])]),
          tbl(["Zed", 1], ["1 cr", 2]),
        ],
      ),
    );
    const tables = pageTables(page, kept, settings);
    expect(tables).toHaveLength(1);
    const joined = joinPage(page, kept, settings);
    expect(joined.filter((u) => u.role === "Table")).toHaveLength(1);
    const spliced = spliceTables(joined, tables);
    expect(spliced.find((u) => u.role === "P")?.text).toContain("HIDDEN");
    expect(spliced.find((u) => u.role === "Table")?.cells).toEqual([
      ["Zed", "1 cr"],
    ]);
  });

  it("[EXTRACT-014] an unnested one-row all-caps table is a trait line, mixed case is not", () => {
    const caps = pageOf(
      node("Document", [], [tbl(["RARE", 0], ["MAGICAL ITEM", 1])]),
    );
    const t = pageTables(
      caps,
      [item("RARE", 0, 700), item("MAGICAL ITEM", 1, 700)],
      settings,
    );
    expect([t[0]?.role, t[0]?.text]).toEqual([
      "TraitLine",
      "RARE MAGICAL ITEM",
    ]);
    const mixed = pageOf(
      node("Document", [], [tbl(["Rare", 0], ["Magical item", 1])]),
    );
    const m = pageTables(
      mixed,
      [item("Rare", 0, 700), item("Magical item", 1, 700)],
      settings,
    );
    expect(m[0]?.role).toBe("Table");
  });

  /** A table of `rows`, each cell's MCID counted from 0 in reading order, with the items of its filled cells. */
  const grid = (rows: string[][]): { page: RawPage; kept: TextItem[] } => {
    let mcid = 0;
    const kept: TextItem[] = [];
    const trs = rows.map((r, i) =>
      node(
        "TR",
        [],
        r.map((str) => {
          if (str !== "") kept.push(item(str, mcid, 700 - 12 * i));
          return node("TD", [mcid++]);
        }),
      ),
    );
    return {
      page: pageOf(node("Document", [], [node("Table", [], trs)])),
      kept,
    };
  };

  it("[EXTRACT-014] a table of several rows whose filled cells are all traits is a trait line, read row by row", () => {
    const { page, kept } = grid([
      ["RARE", "LAMP LIGHT"],
      ["", "TIER 2"],
      ["GLOW", ""],
    ]);
    const units = pageTables(page, kept, settings);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({
      role: "TraitLine",
      text: "RARE LAMP LIGHT TIER 2 GLOW",
      cells: [["RARE", "LAMP LIGHT", "TIER 2", "GLOW"]],
      bbox: [10, 676, 50, 710],
    });
  });

  it.each([
    ["a word in small letters", "Lamp"],
    ["no capital", "12"],
    ["four words", "A LAMP THAT GLOWS"],
  ])(
    "[EXTRACT-014] a table of several rows stays a table when a cell has %s",
    (_, cell) => {
      const { page, kept } = grid([
        ["RARE", "GLOW"],
        ["LIGHT", cell],
      ]);
      expect(pageTables(page, kept, settings)[0]).toMatchObject({
        role: "Table",
        cells: [
          ["RARE", "GLOW"],
          ["LIGHT", cell],
        ],
      });
    },
  );

  it("[EXTRACT-014] a table of several rows with only blank cells stays a table", () => {
    const { page } = grid([
      ["", ""],
      ["", ""],
    ]);
    const blank = [0, 2].map((m) => item(" ", m, 700));
    expect(pageTables(page, blank, settings)[0]?.role).toBe("Table");
  });

  it("[EXTRACT-014] every kept item with an MCID on taggedBook p3 lands in at least one unit", async () => {
    const doc = await load();
    const kept = keptOf(doc, 3);
    const spliced = spliceTables(
      joinPage(doc.pages[2]!, kept, settings),
      tablesOf(doc, 3),
    );
    const texts = spliced.flatMap((u) => [
      u.text,
      ...(u.role === "TraitLine" ? [] : (u.cells ?? []).flat()),
    ]);
    for (const i of kept) {
      if (i.mcid === undefined || i.str.trim() === "") continue;
      const needle = i.str.trim();
      expect(
        texts.filter((t) => t.includes(needle)).length,
        needle,
      ).toBeGreaterThanOrEqual(1);
    }
    expect(texts.filter((t) => t.includes("UNCOMMON"))).toHaveLength(1);
    expect(texts.filter((t) => t.includes("TOOL"))).toHaveLength(1);
  });

  it("[EXTRACT-014] every kept item with an MCID on taggedBook p4 and p5 lands in at least one unit or cell", async () => {
    const doc = await load();
    for (const n of [4, 5]) {
      const kept = keptOf(doc, n);
      const spliced = spliceTables(
        joinPage(doc.pages[n - 1]!, kept, settings),
        tablesOf(doc, n),
      );
      const texts = spliced.flatMap((u) => [u.text, ...(u.cells ?? []).flat()]);
      for (const i of kept) {
        const needle = i.str.trim();
        if (i.mcid === undefined || needle === "") continue;
        expect(
          texts.filter((t) => t.includes(needle)).length,
          `p${n} ${needle}`,
        ).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("[EXTRACT-014] Table > Caption and orphan MCIDs become Caption units around the table", () => {
    const kept = [
      item("Lamp costs", 0, 720),
      item("a", 1, 700),
      item("b", 2, 700),
      item("stray ", 3, 690),
      item("note", 4, 650),
    ];
    const table = node(
      "Table",
      [],
      [
        node("Caption", [0]),
        node("TR", [], [node("TD", [1]), node("TD", [2]), node("Span", [3])]),
        node("TFoot", [4]),
      ],
    );
    const page = pageOf(node("Document", [], [table]));
    const out = pageTables(page, kept, settings);
    expect(out.map((u) => [u.role, u.text])).toEqual([
      ["Caption", "Lamp costs"],
      ["Table", ""],
      ["Caption", "stray note"],
    ]);
    expect(out[1]?.cells).toEqual([["a", "b"]]);
    const spliced = spliceTables(joinPage(page, kept, settings), out);
    expect(spliced.map((u) => u.role)).toEqual(["Caption", "Table", "Caption"]);
  });

  it("[EXTRACT-014] a Table's own MCID after its rows is an after-caption, and a caption keeps /K order around an inline child", () => {
    const kept = [
      item("see ", 0, 720),
      item("page 4", 1, 720),
      item(" now", 2, 720),
      item("a", 3, 700),
      item("tail", 4, 650),
    ];
    const table: StructNode = {
      role: "Table",
      mcids: [4],
      mcidAt: [2],
      children: [
        {
          role: "Caption",
          mcids: [0, 2],
          mcidAt: [0, 1],
          children: [node("Link", [1])],
        },
        node("TR", [], [node("TD", [3])]),
      ],
    };
    const out = pageTables(
      pageOf(node("Document", [], [table])),
      kept,
      settings,
    );
    expect(out.map((u) => [u.role, u.text])).toEqual([
      ["Caption", "see page 4 now"],
      ["Table", ""],
      ["Caption", "tail"],
    ]);
  });

  it("[EXTRACT-014] captions between split-table fragments do not block the merge", async () => {
    const doc = await load();
    const [a] = tablesOf(doc, 4);
    const [b] = tablesOf(doc, 5);
    const cap = (where: string, pdfPage: number): Unit => ({
      pdfPage,
      role: "Caption",
      structPath: ["Table", where],
      text: "c",
      font: "",
      size: 1,
      bbox: [0, 0, 1, 1],
    });
    const out = mergeTables([a!, cap("after", 4), cap("before", 5), b!]);
    expect(out.map((u) => u.role)).toEqual(["Table", "Caption", "Caption"]);
    expect(out[0]?.cells).toHaveLength(7);
  });

  it("[EXTRACT-014] consecutive inline children of a non-leaf node become one P unit", () => {
    const kept = [item("one ", 0, 700), item("two", 1, 700)];
    const page = pageOf(
      node(
        "Document",
        [],
        [node("Div", [], [node("Span", [0]), node("Em", [1])])],
      ),
    );
    const units = joinPage(page, kept, settings);
    expect(units.map((u) => [u.role, u.text])).toEqual([["P", "one two"]]);
  });

  it("[EXTRACT-014] a Table under Div > Span is inline text; the real table still pairs", () => {
    const kept = [
      item("Inner", 0, 700),
      item("x", 1, 700),
      item("Zed", 2, 650),
      item("1 cr", 3, 650),
    ];
    const page = pageOf(
      node(
        "Document",
        [],
        [
          node("Div", [], [node("Span", [], [tbl(["Inner", 0], ["x", 1])])]),
          tbl(["Zed", 2], ["1 cr", 3]),
        ],
      ),
    );
    const spliced = spliceTables(
      joinPage(page, kept, settings),
      pageTables(page, kept, settings),
    );
    expect(
      spliced.filter((u) => u.role === "Table").map((u) => u.cells),
    ).toEqual([[["Zed", "1 cr"]]]);
    const texts = spliced.flatMap((u) => [u.text, ...(u.cells ?? []).flat()]);
    expect(texts.filter((t) => t.includes("Inner"))).toHaveLength(1);
  });

  it("[EXTRACT-014] a figure Caption between split-table fragments blocks the merge", async () => {
    const doc = await load();
    const [a] = tablesOf(doc, 4);
    const [b] = tablesOf(doc, 5);
    const fig: Unit = {
      pdfPage: 5,
      role: "Caption",
      structPath: ["Document", "Figure"],
      text: "fig",
      font: "",
      size: 1,
      bbox: [0, 0, 1, 1],
    };
    const out = mergeTables([a!, fig, b!]);
    expect(out.map((u) => u.role)).toEqual(["Table", "Caption", "Table"]);
  });
});

describe("repeated header rows", () => {
  const row = (role: "TH" | "TD", ...m: number[]): StructNode =>
    node(
      "TR",
      [],
      m.map((x) => node(role, [x])),
    );
  const cellsKept = (...texts: string[]): TextItem[] =>
    texts.map((t, i) => item(t, i, 700 - i));

  it("[EXTRACT-014] a header row reprinted at a column break inside a table is dropped", () => {
    const kept = cellsKept(
      "Lamp",
      "Cost",
      "Glow",
      "1",
      "Lamp",
      "Cost",
      "Dim",
      "2",
    );
    const table = node(
      "Table",
      [],
      [row("TH", 0, 1), row("TD", 2, 3), row("TH", 4, 5), row("TD", 6, 7)],
    );
    const [t] = pageTables(
      pageOf(node("Document", [], [table])),
      kept,
      settings,
    );
    expect(t?.cells).toEqual([
      ["Lamp", "Cost"],
      ["Glow", "1"],
      ["Dim", "2"],
    ]);
    expect(t?.headerRows).toBe(1);
  });

  it("[EXTRACT-014] banner rows after a dropped repeated header keep pointing at their row", () => {
    const kept = cellsKept(
      "Lamp",
      "Cost",
      "Glow",
      "1",
      "Lamp",
      "Cost",
      "Small",
      "Dim",
      "2",
    );
    const table = node(
      "Table",
      [],
      [
        row("TH", 0, 1),
        row("TD", 2, 3),
        row("TH", 4, 5),
        row("TD", 6),
        row("TD", 7, 8),
      ],
    );
    const [t] = pageTables(
      pageOf(node("Document", [], [table])),
      kept,
      settings,
    );
    expect(t?.cells).toEqual([
      ["Lamp", "Cost"],
      ["Glow", "1"],
      ["Small"],
      ["Dim", "2"],
    ]);
    expect(t?.bannerRows).toEqual([2]);
  });

  it("[EXTRACT-014] a continuation fragment whose first row repeats the header as TD cells loses that row", () => {
    const base = {
      role: "Table",
      structPath: ["Document"],
      text: "",
      font: "",
      size: 1,
      bbox: [0, 0, 1, 1] as [number, number, number, number],
    };
    const a: Unit = {
      ...base,
      pdfPage: 4,
      cells: [
        ["Lamp", "Cost"],
        ["Glow", "1"],
      ],
      headerRows: 1,
      bannerRows: [],
    };
    const b: Unit = {
      ...base,
      pdfPage: 5,
      cells: [
        ["Lamp", "Cost"],
        ["Dim", "2"],
      ],
      headerRows: 0,
      bannerRows: [],
    };
    const out = mergeTables([a, b]);
    expect(out).toHaveLength(1);
    expect(out[0]?.cells).toEqual([
      ["Lamp", "Cost"],
      ["Glow", "1"],
      ["Dim", "2"],
    ]);
  });
});
