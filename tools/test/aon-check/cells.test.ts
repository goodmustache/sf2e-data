// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { compareRows } from "../../aon-check/cells.ts";
import type { RowComparison, RowPart } from "../../aon-check/cells.ts";
import type {
  BlockResult,
  BookItem,
  Improvements,
  ItemRows,
  Segment,
  Statistic,
  TableRow,
} from "../../aon-check/types.ts";
import type { Block } from "../../extract/types.ts";

const block = (id: string): Block => ({
  id,
  book: "zq",
  headings: [],
  entry: "Zap",
  kind: "table",
  page: "9",
  pdfPage: 9,
  class: "orc",
  conf: 1,
  basis: "test",
  textSha: `sha-${id}`,
  stage: "test",
});
type Values = Record<string, string>;
const without = (values: Values, name: string): Values =>
  Object.fromEntries(Object.entries(values).filter(([key]) => key !== name));
const statistics = (values: Values): Statistic[] =>
  Object.entries(values).map(([label, value]) => ({ label, value }));

const row = (values: Values, more: Partial<TableRow> = {}): TableRow => ({
  block: block("zq#table-1"),
  row: 3,
  cell: more.name ?? "Zap",
  name: "Zap",
  statistics: statistics(values),
  problems: [],
  ...more,
});
const itemOf = (rows?: ItemRows, more: Partial<BookItem> = {}): BookItem => ({
  id: "zq#zap",
  book: "zq",
  bookTitle: "Zq",
  name: "Zap",
  entryType: "ITEM",
  actions: "",
  blocks: [],
  children: [],
  byBlock: false,
  ...(rows !== undefined && { rows }),
  ...more,
});

const part = (segment: Segment, more: Partial<RowPart> = {}): RowPart => ({
  segment,
  used: false,
  group: "",
  statistic: true,
  ...more,
});
const field = (label: string, value: string): Segment => ({
  kind: "field",
  text: `${label} ${value}`,
  field: { label, value },
});
const heading = (level?: string, name = "Zap"): RowPart =>
  part({
    kind: "heading",
    text: name,
    heading: {
      name,
      actions: "",
      depth: 1,
      ...(level !== undefined && { level }),
    },
  });
const traits = (...names: string[]): Segment => ({
  kind: "traits",
  text: names.join(", "),
  traits: names,
});
const fields = (values: Values): RowPart[] =>
  Object.entries(values).map(([label, value]) => part(field(label, value)));
/** A grade's heading and fields. */
const under = (grade: string, level: string, values: Values): RowPart[] =>
  Object.entries({ Type: grade, Level: level, ...values }).map(
    ([label, value]) =>
      part(field(label, value), { group: `grade ${grade} ${level}`, grade }),
  );
const gradeTable = (columns: string[], cells: string[][]): RowPart[] =>
  cells.map((c) =>
    part(
      {
        kind: "table-row",
        text: c.join(" "),
        row: { columns, cells: c },
      },
      { statistic: false },
    ),
  );

/** The rule of AON-009 for a result. */
const confirms = ({ result, note, blocking }: BlockResult): boolean =>
  blocking !== true &&
  (result === "match" || (result === "book-only" && note !== undefined));
const confirmed = ({ results }: RowComparison): boolean =>
  results.length > 0 && results.every(confirms);
/** What keeps the item from being confirmed, as "result column grade". */
const faults = ({ results }: RowComparison): string[] =>
  results
    .filter((r) => !confirms(r))
    .map((r) =>
      [r.result, r.cell?.column, r.cell?.grade].filter(Boolean).join(" "),
    );

// ---------------------------------------------------------------------------

const GEAR: Values = { Level: "1", Price: "1,200", Bulk: "L", Hands: "1" };
const gear = (values: Values = GEAR, more: Partial<TableRow> = {}): BookItem =>
  itemOf({ family: "gear", rows: [row(values, more)], problems: [] });
const GEAR_PAGE: Values = { Price: "1200 credits", Bulk: "L", Hands: "1" };
const gearPage = (values: Values = GEAR_PAGE): RowPart[] => [
  heading("1"),
  ...fields(values),
];

describe("[AON-012] a row and the page's statistics", () => {
  it("matches each cell with the field of the same meaning", () => {
    const parts = gearPage();
    const found = compareRows(gear(), parts);
    expect(confirmed(found)).toBe(true);
    expect(found.results).toHaveLength(4);
    expect(found.results[1]).toEqual({
      item: "zq#zap",
      block: "zq#table-1",
      textSha: "sha-zq#table-1",
      class: "orc",
      result: "match",
      book: "1,200",
      aon: "1200 credits",
      cell: { row: 3, name: "Zap", column: "Price" },
    });
    expect(found.used).toEqual(new Set([1, 2, 3]));
  });

  it("gives the page of a field from another page", () => {
    const parts = gearPage().map((p) => ({ ...p, url: "https://zq/1" }));
    expect(compareRows(gear(), parts).results[1]?.url).toBe("https://zq/1");
  });

  it.each<[string, Values, Values]>([
    ["a price with credits", { Price: "12 credits" }, { Price: "12" }],
    ["feet and ft.", { Range: "15 feet" }, { Range: "15 ft." }],
    [
      "feet in a Speed Penalty",
      { "Speed Penalty": "–5 feet" },
      { "Speed Penalty": "-5 ft." },
    ],
    ["either dash", { Bulk: "–" }, { Bulk: "—" }],
    ["two statistics", { HP: "20", BT: "10" }, { "HP (BT)": "20 (10)" }],
    ["a Dex Cap without its sign", { "Dex Cap": "4" }, { "Dex Cap": "+4" }],
    ["no upgrades as a dash", { Upgrades: "0" }, { Upgrades: "—" }],
  ])("accepts %s", (_name, book, aon) => {
    const found = compareRows(gear(book), [heading(), ...fields(aon)]);
    expect(faults(found)).toEqual([]);
    expect(confirmed(found)).toBe(true);
  });

  it.each<[string, string, string]>([
    ["Price", "12", "13 credits"],
    ["Price", "12", "12 crystals"],
    ["Price", "—", "0 credits"],
    ["Price", "", "12 credits"],
    ["Price", "", ""],
    ["Damage", "1d6 F", "1d8 F"],
    ["Damage", "1d6 F", "2d6 F"],
    ["Damage", "1d6 F", "1d6 C"],
    ["Range", "15 ft.", "16 ft."],
    ["Range", "15 ft.", "15 miles"],
    ["Reload", "1", "2"],
    ["Reload", "—", "0"],
    ["Bulk", "L", "1"],
    ["Bulk", "—", "L"],
    ["Hands", "1", "2"],
    ["Hands", "1 or 2", "1"],
    ["Magazine", "10 charges", "11 charges"],
    ["Expend", "2", "3"],
    ["Upgrades", "1", "2"],
    ["Upgrades", "1", "—"],
    ["Upgrades", "—", "0"],
    ["Group", "Laser", "Plasma"],
    ["AC Bonus", "+1", "+2"],
    ["AC Bonus", "+1", "-1"],
    ["Dex Cap", "+4", "+3"],
    ["Dex Cap", "4", "+5"],
    ["Dex Cap", "4", "-4"],
    ["Dex Cap", "0", "—"],
    ["Strength", "1", "+1"],
    ["AC Bonus", "1", "+1"],
    ["Check Penalty", "-1", "-2"],
    ["Speed Penalty", "-5 ft.", "-10 ft."],
    ["Strength", "+1", "+2"],
    ["Hardness", "5", "6"],
  ])("differs in %s, %s and %s", (label, book, aon) => {
    const parts = [heading(), ...fields({ [label]: aon })];
    const found = compareRows(gear({ [label]: book }), parts);
    expect(faults(found)).toEqual([`differs ${label}`]);
    expect(found.used).toEqual(new Set([1]));
  });

  it.each([
    ["21 (10)", ["differs HP"]],
    ["20 (11)", ["differs BT"]],
    ["20", ["differs HP", "differs BT"]],
  ])("compares HP and BT apart in %s", (aon, expected) => {
    const parts = [heading(), ...fields({ "HP (BT)": aon })];
    expect(faults(compareRows(gear({ HP: "20", BT: "10" }), parts))).toEqual(
      expected,
    );
  });

  it("shows a value of HP (BT) that it can't take apart", () => {
    const parts = [heading(), ...fields({ "HP (BT)": "20" })];
    const { results } = compareRows(gear({ HP: "20", BT: "10" }), parts);
    expect(results.map(({ aon }) => aon)).toEqual(["20", "20"]);
  });

  it("reports a half of HP (BT) that the book lacks", () => {
    const parts = [heading(), ...fields({ "HP (BT)": "20 (10)" })];
    expect(faults(compareRows(gear({ HP: "20" }), parts))).toEqual(["differs"]);
  });

  it.each([["2"], ["1+"], [undefined]])(
    "keeps level 1 from the page's level %s",
    (level) => {
      const parts = [heading(level), ...fields(GEAR_PAGE)];
      expect(faults(compareRows(gear(), parts))).toEqual([
        level === undefined ? "book-only Level" : "differs Level",
      ]);
    },
  );

  it("takes no level from a heading below the first statistic", () => {
    const parts = [heading(), ...fields(GEAR_PAGE), heading("1")];
    expect(faults(compareRows(gear(), parts))).toEqual(["book-only Level"]);
  });

  it("compares the column Item Level with the heading", () => {
    const item = gear({ "Item Level": "1" });
    expect(confirmed(compareRows(item, [heading("1")]))).toBe(true);
    expect(faults(compareRows(item, [heading("2")]))).toEqual([
      "differs Item Level",
    ]);
  });

  it("differs in a heading's level that the book lacks", () => {
    const rest = without(GEAR, "Level");
    const found = compareRows(gear(rest), gearPage());
    expect(faults(found)).toEqual(["differs"]);
    expect(found.results.at(-1)).toMatchObject({ aon: "1" });
    // The entry's own heading has the level, and is compared with the page's.
    const named = { ...gear(rest), level: "1" };
    expect(faults(compareRows(named, gearPage()))).toEqual([]);
    const page = [heading("0+"), ...LOW_PAGE];
    const { grade, name } = LOW;
    const low = row({ Price: "2", Bulk: "—" }, { grade, name });
    expect(faults(compareRows(graded(low), page))).toEqual(["differs"]);
  });

  it("compares the heading's level beside a field with the level", () => {
    const page = (level: string) => [
      heading(level),
      ...fields({ Level: "1", ...GEAR_PAGE }),
    ];
    expect(faults(compareRows(gear(), page("1")))).toEqual([]);
    expect(faults(compareRows(gear(), page("7")))).toEqual(["differs Level"]);
  });

  it("compares category and type", () => {
    const item = gear({ Price: "1" }, { category: "Martial", type: "Ranged" });
    const parts = (category: string, type: string) =>
      fields({ Price: "1", Category: category, Type: type });
    expect(confirmed(compareRows(item, parts("Martial", "Ranged")))).toBe(true);
    expect(faults(compareRows(item, parts("Simple", "Ranged")))).toEqual([
      "differs Category",
    ]);
    expect(faults(compareRows(item, parts("Martial", "Melee")))).toEqual([
      "differs Type",
    ]);
  });

  it("has a page's statistic without a cell as a difference", () => {
    const parts = gearPage({ ...GEAR_PAGE, Reload: "1" });
    const found = compareRows(gear(), parts);
    expect(faults(found)).toEqual(["differs"]);
    expect(found.results.at(-1)).toMatchObject({
      result: "differs",
      aon: "Reload 1",
      note: "Reload: no row or matching block of the item has it",
    });
    expect(found.used.has(4)).toBe(true);
    // A block of the item has it.
    parts[4] = { ...parts[4]!, used: true };
    expect(confirmed(compareRows(gear(), parts))).toBe(true);
  });

  it("leaves a dash on the page to the caller, unless it has a meaning", () => {
    const parts = (label: string) =>
      gearPage({ Price: "1200", Bulk: "L", Hands: "1", [label]: "—" });
    expect(confirmed(compareRows(gear(), parts("Strength")))).toBe(true);
    expect(faults(compareRows(gear(), parts("Reload")))).toEqual(["differs"]);
  });

  it("reports a value that the page lacks", () => {
    const found = compareRows(gear(), gearPage(without(GEAR_PAGE, "Hands")));
    expect(faults(found)).toEqual(["book-only Hands"]);
    expect(found.results.find((r) => r.result === "book-only")?.note).toBe(
      undefined,
    );
  });

  it.each(["Bulk", "Price", "Reload", "Hands"])(
    "blocks on a dash in %s that the page lacks",
    (label) => {
      const found = compareRows(gear({ [label]: "—" }), [heading()]);
      expect(found.results).toMatchObject([
        { result: "book-only", blocking: true, note: expect.any(String) },
      ]);
    },
  );

  it("only notes any other dash that the page lacks", () => {
    const item = gear({ ...GEAR, Range: "–" });
    const found = compareRows(item, gearPage());
    expect(confirmed(found)).toBe(true);
    expect(found.results.at(-1)).toMatchObject({
      result: "book-only",
      note: expect.any(String),
    });
  });

  it("compares a field that a block has matched too", () => {
    const parts = gearPage({ ...GEAR_PAGE, Bulk: "1" }).map((p) => ({
      ...p,
      used: true,
    }));
    expect(faults(compareRows(gear(), parts))).toEqual(["differs Bulk"]);
  });

  it("takes no field from below the statistics", () => {
    const parts = gearPage().map((p, i) => ({ ...p, statistic: i < 3 }));
    expect(faults(compareRows(gear(), parts))).toEqual(["book-only Hands"]);
    // The caller keeps an entry from being confirmed for it, and only notes it for a block id.
    const found = compareRows({ ...gear(), byBlock: true }, parts);
    expect(faults(found)).toEqual(["book-only Hands", "differs"]);
    expect(found.results.at(-1)).toMatchObject({ aon: "Hands 1" });
  });

  it("differs when the page has two values", () => {
    const parts = [...gearPage(), ...fields({ Bulk: "1" })];
    expect(faults(compareRows(gear(), parts))).toEqual(["differs Bulk"]);
  });

  it("differs in an unknown column", () => {
    const parts = [...gearPage(), ...fields({ Hue: "red" })];
    expect(faults(compareRows(gear({ ...GEAR, Hue: "red" }), parts))).toEqual([
      "differs Hue",
    ]);
  });

  it("differs for each problem of the rows", () => {
    const item = itemOf({
      family: "gear",
      rows: [row(GEAR, { problems: ["an empty cell"] })],
      problems: ["two rows disagree"],
    });
    const found = compareRows(item, gearPage());
    expect(faults(found)).toEqual(["differs", "differs"]);
    expect(found.results.slice(0, 2)).toMatchObject([
      { note: "two rows disagree" },
      { block: "zq#table-1", note: expect.stringContaining("an empty cell") },
    ]);
  });

  it("differs when no row was read and the reasons are missing", () => {
    const item = itemOf({ family: "gear", rows: [], problems: [] });
    expect(faults(compareRows(item, []))).toEqual(["differs"]);
  });
});

describe("[AON-012] traits of a row", () => {
  const compare = (
    book: string | undefined,
    aon: string[],
    { used = false, fromMarks = false } = {},
  ) =>
    compareRows(
      itemOf({
        family: "gear",
        rows: [
          row(
            {},
            {
              statistics: [
                { label: "Price", value: "1" },
                ...(book === undefined
                  ? []
                  : [
                      {
                        label: "Traits",
                        value: book,
                        ...(fromMarks && { fromMarks }),
                      },
                    ]),
              ],
            },
          ),
        ],
        problems: [],
      }),
      [part(traits(...aon), { used }), ...fields({ Price: "1" })],
    );

  it.each<[string, string[]]>([
    ["Tech, damp, agile", ["Agile", "Damp", "Tech"]],
    ["Tech, thrown 20 feet", ["thrown 20 ft.", "Tech"]],
    ["zap A, B, or C, tech", ["zap A", "B", "or C", "tech"]],
  ])("accepts %s", (book, aon) => {
    const found = compare(book, aon);
    expect(confirmed(found)).toBe(true);
    expect(found.used).toEqual(new Set([0, 1]));
  });

  it.each<[string, string[]]>([
    ["Tech, damp", ["Tech"]],
    ["Tech", ["Damp", "Tech"]],
    ["Tech, thrown 20 ft.", ["Tech", "thrown 30 ft."]],
    ["Tech, thrown 20 ft.", ["Tech", "thrown"]],
    ["zap A, B, or C, tech", ["tech", "zap A", "B", "or C"]],
  ])("differs between %s and %s", (book, aon) => {
    expect(faults(compare(book, aon))).toEqual(["differs Traits"]);
  });

  it.each<[string, string[]]>([
    ["Tracking +1, Volley 30 feet", ["volley 30 ft.", "tracking +1"]],
    ["fatal d8, tech, volley 20 ft.", ["fatal d8", "volley 20 ft.", "tech"]],
    ["Thrown 20 feet, Volley 30 feet", ["volley 30 ft.", "thrown 20 ft."]],
    [
      "Deadly d8, Tech, Recoil 2, Tracking +1",
      ["recoil 2", "Tech", "tracking +1", "deadly d8"],
    ],
    [
      "Zap (wide), Tech, Tracking +1, Damp",
      ["tracking +1", "zap (wide)", "damp", "Tech"],
    ],
  ])("takes %s in any order", (book, aon) => {
    expect(faults(compare(book, aon))).toEqual([]);
  });

  it.each<[string, string[]]>([
    ["Tracking +1, Volley 30 feet", ["volley 31 ft.", "tracking +1"]],
    ["Tracking +1, Volley 30 feet", ["volley 30 ft.", "tracking +2"]],
    ["Deadly d8, Fatal d10", ["fatal d8", "deadly d10"]],
    ["Thrown 20 feet, Volley 30 feet", ["volley 20 ft.", "thrown 30 ft."]],
    ["Recoil 1, Tracking +2", ["tracking +1", "recoil 2"]],
    ["Tracking +1, Versatile F", ["versatile F", "tracking +1"]],
    ["Tracking +1, Mounted Gun", ["mounted gun", "tracking +1"]],
    ["Zap (wide), Tracking +1", ["tracking +1", "zap (thin)"]],
    ["Zap (wide, thin), Tracking +1", ["tracking +1", "zap (wide", "thin)"]],
    ["Capacity 4, 6, Recoil 2", ["recoil 2", "capacity 4", "6"]],
    ["Recoil +1, +2, Tracking +3", ["tracking +3", "+2", "recoil +1"]],
    ["Deadly d8, d10, Recoil 2", ["recoil 2", "d10", "deadly d8"]],
    [
      "Thrown 20 ft., or 30 ft., Volley 10 ft.",
      ["thrown 20 ft.", "volley 10 ft.", "or 30 ft."],
    ],
    ["Recoil 1, And +2, Tracking +3", ["recoil 1", "tracking +3", "and +2"]],
    ["Zap (wide), or (thin), Hum 2", ["zap (wide)", "hum 2", "or (thin)"]],
    ["Recoil 1, F, Tracking +3", ["recoil 1", "tracking +3", "F"]],
    ["Recoil 1, (thin), Hum 2", ["recoil 1", "hum 2", "(thin)"]],
    [
      "Switchable A, B, or C, Recoil 2",
      ["recoil 2", "switchable A", "B", "or C"],
    ],
  ])("differs in %s and %j", (book, aon) => {
    expect(faults(compare(book, aon))).toEqual(["differs Traits"]);
  });

  it("differs when only one side has traits", () => {
    expect(faults(compare(undefined, ["Tech"]))).toEqual(["differs"]);
    const none = compareRows(gear({ Price: "1", Traits: "Tech" }), [
      ...fields({ Price: "1" }),
    ]);
    expect(faults(none)).toEqual(["book-only Traits"]);
  });

  it("finds the trait of a mark in a trait line that a block matched", () => {
    const both = { used: true, fromMarks: true };
    const page = ["Consumable", "Tech"];
    expect(confirmed(compare("tech", page, both))).toBe(true);
    for (const found of [
      compare("tech", page, { fromMarks: true }),
      compare("tech", ["Consumable"], both),
      compare("tech", ["zap A", "or B", "tech"], both),
    ])
      expect(faults(found)).toEqual(["differs Traits"]);
  });

  it("compares a printed column of traits as a whole", () => {
    expect(faults(compare("Damp", ["Damp", "Tech"], { used: true }))).toEqual([
      "differs Traits",
    ]);
  });
});

describe("[AON-012] an unknown layout", () => {
  it.each(["ammunition", "unarmed", undefined] as const)(
    "differs for the kind %s",
    (family) => {
      const rows = { rows: [row(GEAR)], problems: [] };
      const item = itemOf(family === undefined ? rows : { ...rows, family });
      expect(faults(compareRows(item, gearPage()))).toEqual(["differs"]);
    },
  );

  it.each(["AUGMENTATION", "CRYSTAL"])("differs for the type %s", (type) => {
    const item = { ...gear(), entryType: type };
    expect(faults(compareRows(item, gearPage()))).toEqual(["differs"]);
  });

  it("differs for a magic item, whichever side says so", () => {
    const text = { block: block("zq#zap/1"), text: "Magical" };
    const inBook = { ...gear(), blocks: [{ ...text, traits: ["Magical"] }] };
    expect(faults(compareRows(inBook, gearPage()))).toEqual(["differs"]);
    const parts = [...gearPage(), part(traits("Magical"), { used: true })];
    expect(faults(compareRows(gear(), parts))).toEqual(["differs"]);
  });
});

describe("[AON-012] an item without rows", () => {
  it.each(["FEAT", "SPELL", "HAZARD"])("compares nothing for %s", (type) => {
    const item = itemOf(undefined, { entryType: type });
    expect(compareRows(item, gearPage())).toEqual({
      results: [],
      used: new Set(),
      gradeRows: new Set(),
    });
  });

  it("differs in each statistic that no block has", () => {
    const parts = gearPage({ ...GEAR_PAGE, Usage: "worn" });
    const item = itemOf(undefined, { level: "1" });
    const found = compareRows(item, parts);
    expect(faults(found)).toEqual(["differs", "differs", "differs"]);
    expect(found.used).toEqual(new Set([1, 2, 3]));
    const used = parts.map((p) => ({ ...p, used: true }));
    expect(compareRows(item, used).results).toEqual([]);
    expect(faults(compareRows(itemOf(), used))).toEqual(["differs"]);
  });

  it("knows equipment without a type by its price or Bulk", () => {
    const item = itemOf(undefined);
    delete item.entryType;
    expect(compareRows(item, fields({ Range: "9 ft." })).results).toEqual([]);
    expect(faults(compareRows(item, fields({ Bulk: "1" })))).toEqual([
      "differs",
    ]);
  });

  it("differs in a grade table that no block has", () => {
    const parts = gradeTable(["Grade", "Level"], [["Tactical Zap", "2"]]);
    expect(faults(compareRows(itemOf(), parts))).toEqual(["differs"]);
  });
});

// ---------------------------------------------------------------------------

const graded = (...rows: TableRow[]): BookItem =>
  itemOf({ family: "gear", rows, problems: [] });
const LOW = row(
  { Level: "0", Price: "2", Bulk: "—" },
  { name: "Zap, commercial", grade: "commercial", row: 4 },
);
const HIGH = row(
  { Level: "3", Price: "20", Bulk: "—" },
  { name: "Zap, tactical", grade: "tactical", row: 5 },
);
const LOW_PAGE = under("commercial", "0", { Price: "2 credits", Bulk: "—" });
const HIGH_PAGE = under("tactical", "3", { Price: "20 credits", Bulk: "—" });

describe("[AON-013] grades under headings of their own", () => {
  it("pairs each row with its grade", () => {
    const parts = [heading("0+"), ...LOW_PAGE, ...HIGH_PAGE];
    const found = compareRows(graded(LOW, HIGH), parts);
    expect(confirmed(found)).toBe(true);
    expect(found.results.at(-1)?.cell).toEqual({
      row: 5,
      name: "Zap, tactical",
      column: "Bulk",
      grade: "tactical",
    });
    expect(found.used).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8]));
  });

  it("applies the common part to every grade", () => {
    const common = fields({ Hands: "2" });
    const hands = [LOW, HIGH].map((r) => ({
      ...r,
      statistics: [...r.statistics, { label: "Hands", value: "2" }],
    }));
    const parts = [heading("0+"), ...common, ...LOW_PAGE, ...HIGH_PAGE];
    expect(confirmed(compareRows(graded(...hands), parts))).toBe(true);
    hands[1]!.statistics[3] = { label: "Hands", value: "1" };
    expect(faults(compareRows(graded(...hands), parts))).toEqual([
      "differs Hands tactical",
    ]);
  });

  it("differs when a grade's field differs from the common part's", () => {
    const common = fields({ Price: "2 credits" });
    const parts = [heading("0+"), ...common, ...LOW_PAGE, ...HIGH_PAGE];
    const found = compareRows(graded(LOW, HIGH), parts);
    expect(faults(found)).toEqual(["differs Price tactical"]);
    // The grade's own field is right, so the result says where the shown value stands.
    expect(found.results.find((r) => r.result === "differs")).toMatchObject({
      aon: "2 credits",
      note: "the value in the page's common part, not under the grade",
    });
    const same = found.results.find(
      ({ cell }) => cell?.column === "Price" && cell.grade === "commercial",
    );
    expect(same?.result).toBe("match");
    expect(same).not.toHaveProperty("note");
  });

  it("differs when the values of two grades are swapped", () => {
    const parts = [
      heading("0+"),
      ...under("commercial", "0", { Price: "20 credits", Bulk: "—" }),
      ...under("tactical", "3", { Price: "2 credits", Bulk: "—" }),
    ];
    expect(faults(compareRows(graded(LOW, HIGH), parts))).toEqual([
      "differs Price commercial",
      "differs Price tactical",
    ]);
  });

  it("differs in a grade's level and in the lowest level of the heading", () => {
    const wrong = under("tactical", "4", { Price: "20", Bulk: "—" });
    expect(
      faults(
        compareRows(graded(LOW, HIGH), [heading("0+"), ...LOW_PAGE, ...wrong]),
      ),
    ).toEqual(["differs Level tactical"]);
    expect(
      faults(
        compareRows(graded(LOW, HIGH), [
          heading("1+"),
          ...LOW_PAGE,
          ...HIGH_PAGE,
        ]),
      ),
    ).toEqual(["differs Level commercial"]);
  });

  it("needs no level in the heading above the grades", () => {
    const parts = [heading(), ...LOW_PAGE, ...HIGH_PAGE];
    expect(faults(compareRows(graded(LOW, HIGH), parts))).toEqual([]);
  });

  it("differs in a field Type under a grade that isn't the grade", () => {
    const page = (...types: string[]) => [
      heading("0+"),
      ...LOW_PAGE.slice(1),
      ...types.map((type) =>
        part(field("Type", type), {
          group: "grade commercial 0",
          grade: "commercial",
        }),
      ),
    ];
    const compare = (item: BookItem, ...types: string[]) =>
      faults(compareRows(item, page(...types)));
    const typed = graded({ ...LOW, type: "Ranged" });
    expect(compare(graded(LOW), "Commercial")).toEqual([]);
    expect(compare(graded(LOW), "Commercial", "Ranged")).toEqual(["differs"]);
    expect(compare(graded(LOW), "Ranged")).toEqual(["differs"]);
    expect(compare(typed, "Commercial", "Ranged")).toEqual([]);
    expect(compare(typed, "Commercial", "Melee")).toEqual([
      "differs Type commercial",
    ]);
  });

  it("differs in another set of grades", () => {
    const both = [heading("0+"), ...LOW_PAGE, ...HIGH_PAGE];
    expect(faults(compareRows(graded(LOW), both))).toEqual(["differs"]);
    expect(
      faults(compareRows(graded(LOW, HIGH), [heading("0+"), ...LOW_PAGE])),
    ).toEqual(["differs"]);
    expect(faults(compareRows(gear(), [...gearPage(), ...LOW_PAGE]))).toEqual([
      "differs",
    ]);
    expect(
      faults(
        compareRows(graded(HIGH), [
          heading("3"),
          ...fields({ Price: "20", Bulk: "—" }),
        ]),
      ),
    ).toContain("differs");
  });

  it("differs when a grade stands twice in the book or on the page", () => {
    const twice = under("tactical", "9", { Price: "20", Bulk: "—" });
    expect(
      faults(
        compareRows(graded(LOW, HIGH), [
          heading("0+"),
          ...LOW_PAGE,
          ...HIGH_PAGE,
          ...twice,
        ]),
      ),
    ).toEqual(["differs"]);
    expect(
      faults(
        compareRows(graded(LOW, HIGH, { ...HIGH, row: 6 }), [
          heading("0+"),
          ...LOW_PAGE,
          ...HIGH_PAGE,
        ]),
      ),
    ).toEqual(["differs"]);
  });

  it("pairs a variant with the heading that names it", () => {
    const big = { ...LOW, variant: "heavy" };
    const small = { ...LOW, variant: "handheld", row: 6 };
    const page = (...names: string[]) => [
      heading("0+"),
      ...names.flatMap((name) =>
        under(name, "0", { Price: "2 credits", Bulk: "—" }),
      ),
    ];
    const parts = page("commercial heavy", "commercial handheld");
    expect(confirmed(compareRows(graded(big, small), parts))).toBe(true);
    expect(faults(compareRows(graded(big), page("commercial")))).toEqual([
      "differs",
      "differs",
    ]);
    const plain = gear(GEAR, { variant: "10", name: "Zap (10)" });
    expect(faults(compareRows(plain, gearPage()))).toContain("differs");
  });

  it("reads the grade of a single row from the start", () => {
    const item = itemOf({
      family: "gear",
      rows: [{ ...HIGH, grade: undefined }],
      start: "tactical",
      problems: [],
    });
    expect(confirmed(compareRows(item, [heading("3"), ...HIGH_PAGE]))).toBe(
      true,
    );
  });

  it("compares the grade lines of the text", () => {
    const text = block("zq#zap/2");
    const item = itemOf(
      {
        family: "gear",
        rows: [LOW],
        printed: [
          {
            block: text.id,
            grade: "tactical",
            statistics: statistics({ Level: "3", Price: "20" }),
          },
        ],
        problems: [],
      },
      { blocks: [{ block: text, text: "Zap" }] },
    );
    const page = (price: string) => [
      heading("0+"),
      ...LOW_PAGE,
      ...under("tactical", "3", { Price: price }),
    ];
    const good = compareRows(item, page("20 credits"));
    expect(confirmed(good)).toBe(true);
    expect(good.results.at(-1)).toMatchObject({
      block: "zq#zap/2",
      textSha: "sha-zq#zap/2",
      result: "match",
      note: expect.stringContaining("tactical"),
    });
    expect(faults(compareRows(item, page("21 credits")))).toEqual(["differs"]);
  });
});

// ---------------------------------------------------------------------------

const improvements = (
  rows: [grade: string, values: Values][],
): Improvements => ({
  block: block("pc#improvements"),
  rows: rows.map(([grade, values], i) => ({
    row: i + 1,
    grade,
    statistics: statistics(values),
  })),
});
const WEAPON_STEPS = improvements([
  [
    "Commercial",
    {
      Level: "0",
      "Upgrade Price": "—",
      "Total Value": "—",
      Upgrades: "1",
      "Damage Dice": "1",
      Traits: "—",
    },
  ],
  [
    "Tactical",
    {
      Level: "2",
      "Upgrade Price": "+350 credits",
      "Total Value": "350",
      Upgrades: "1",
      "Damage Dice": "1",
      Traits: "Tracking +1",
    },
  ],
  [
    "Advanced",
    {
      Level: "4",
      "Upgrade Price": "+650 credits",
      "Total Value": "1,000",
      Upgrades: "2",
      "Damage Dice": "2",
      Traits: "Tracking +1",
    },
  ],
]);
const WEAPON: Values = {
  "Item Level": "2",
  Price: "450",
  Damage: "1d8 F",
  Bulk: "1",
  Hands: "2",
  Upgrades: "1",
  "Weapon Traits": "Tech, tracking +1",
};
const WEAPON_PAGE = (): RowPart[] => [
  heading("2+"),
  part(traits("tracking +1", "Tech")),
  ...fields({
    Price: "450 credits",
    Damage: "1d8 F",
    Bulk: "1",
    Hands: "2",
    Upgrades: "1",
  }),
];
const WEAPON_COLUMNS = [
  "Grade",
  "Level",
  "Upgrade Price",
  "Total Price",
  "Upgrades",
  "Damage Dice",
  "Tracking",
];
const WEAPON_CELLS = [
  ["Tactical Zap", "2", "—", "450 credits", "1", "1d8", "+1"],
  ["Advanced Zap", "4", "+650 credits", "1100 credits", "2", "2d8", "+1"],
];
const improved = (
  family: "weapon" | "armor" | "shield",
  values: Values,
  table: Improvements,
  start: string,
): BookItem =>
  itemOf({
    family,
    rows: [row(values)],
    start,
    improvements: table,
    problems: [],
  });
const weapon = (values = WEAPON, start = "tactical"): BookItem =>
  improved("weapon", values, WEAPON_STEPS, start);
/** The page's table with one cell changed. */
const changed = (cells: string[][], r: number, c: number, value: string) =>
  cells.map((line, i) => line.map((v, j) => (i === r && j === c ? value : v)));

describe("[AON-013] grades from an improvement table", () => {
  it("adds the difference between the table's rows", () => {
    const parts = [
      ...WEAPON_PAGE(),
      ...gradeTable(WEAPON_COLUMNS, WEAPON_CELLS),
    ];
    const found = compareRows(weapon(), parts);
    expect(faults(found)).toEqual([]);
    expect(confirmed(found)).toBe(true);
    expect(found.used).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8]));
    expect(found.results.find((r) => r.aon === "1100 credits")).toMatchObject({
      block: "zq#table-1",
      book: "1100",
      cell: { row: 3, name: "Zap", column: "Total Price", grade: "Advanced" },
    });
  });

  it("takes the first grade's tracking from the item's own traits", () => {
    const parts = [
      ...WEAPON_PAGE().filter(({ segment }) => segment.kind !== "traits"),
      part(traits("tracking +2", "Tech")),
      ...gradeTable(WEAPON_COLUMNS, changed(WEAPON_CELLS, 0, 6, "+2")),
    ];
    const item = weapon({ ...WEAPON, "Weapon Traits": "Tech, tracking +2" });
    expect(faults(compareRows(item, parts))).toEqual([]);
  });

  it("starts at commercial, whose dash is 0 and whose level the table shows", () => {
    const values = {
      ...WEAPON,
      "Item Level": "0",
      Price: "30",
      "Weapon Traits": "Tech",
    };
    const parts = [
      heading(),
      part(traits("Tech")),
      ...WEAPON_PAGE()
        .slice(2)
        .map((p) =>
          p.segment.field?.label === "Price"
            ? part(field("Price", "30 credits"))
            : p,
        ),
      ...gradeTable(WEAPON_COLUMNS, [
        ["Commercial Zap", "0", "—", "30 credits", "1", "1d8", "—"],
        ["Tactical Zap", "2", "+350 credits", "380 credits", "1", "1d8", "+1"],
        ["Advanced Zap", "4", "+650 credits", "1030 credits", "2", "2d8", "+1"],
      ]),
    ];
    const found = compareRows(weapon(values, "commercial"), parts);
    expect(faults(found)).toEqual([]);
    expect(confirmed(found)).toBe(true);
  });

  it.each<[number, number, string]>([
    [0, 1, "3"],
    [0, 2, "+350 credits"],
    [0, 3, "451 credits"],
    [0, 4, "2"],
    [0, 5, "2d8"],
    [0, 6, "—"],
    [1, 1, "5"],
    [1, 2, "+651 credits"],
    [1, 2, "650 credits"],
    [1, 3, "1101 credits"],
    [1, 3, "1000 credits"],
    [1, 4, "3"],
    [1, 5, "3d8"],
    [1, 5, "2d6"],
    [1, 6, "+2"],
  ])("differs in row %i, column %i, %s", (r, c, value) => {
    const cells = changed(WEAPON_CELLS, r, c, value);
    const found = compareRows(weapon(), [
      ...WEAPON_PAGE(),
      ...gradeTable(WEAPON_COLUMNS, cells),
    ]);
    expect(faults(found)).toEqual([
      `differs ${WEAPON_COLUMNS[c]} ${["Tactical", "Advanced"][r]}`,
    ]);
  });

  it("takes the price of armor from the table, and adds its other differences", () => {
    const steps = improvements([
      [
        "Commercial",
        {
          Level: "0",
          "Improvement Price": "—",
          "Total Price": "—",
          Upgrades: "—",
          "AC Bonus Increase": "—",
          Traits: "—",
        },
      ],
      [
        "Tactical",
        {
          Level: "5",
          "Improvement Price": "+160 credits",
          "Total Price": "160",
          Upgrades: "1",
          "AC Bonus Increase": "+1",
          Traits: "Resilient +1",
        },
      ],
    ]);
    const item = improved(
      "armor",
      { "Item Level": "0", Price: "20", "AC Bonus": "+2", Upgrades: "0" },
      steps,
      "commercial",
    );
    const columns = [
      "Grade",
      "Level",
      "Upgrade Price",
      "Total Price",
      "Upgrades",
      "AC Bonus",
      "Resilient",
    ];
    const cells = [
      ["Commercial Zap", "0", "—", "20 credits", "—", "+2", "—"],
      ["Tactical Zap", "5", "+160 credits", "160 credits", "1", "+3", "+1"],
    ];
    const page = (c: string[][]) => [
      heading(),
      ...fields({ Price: "20 credits", "AC Bonus": "+2", Upgrades: "0" }),
      ...gradeTable(columns, c),
    ];
    expect(faults(compareRows(item, page(cells)))).toEqual([]);
    for (const [c, value] of [
      [2, "+140 credits"],
      [2, "+161 credits"],
      [3, "161 credits"],
      [3, "180 credits"],
      [4, "2"],
      [4, "—"],
      [5, "—"],
      [5, "+2"],
      [5, "3"],
      [6, "+2"],
    ] as const)
      expect(
        faults(compareRows(item, page(changed(cells, 1, c, value)))),
      ).toEqual([`differs ${columns[c]} Tactical`]);
  });

  it("has no certain total price for armor that starts above commercial", () => {
    const step = (level: string, price: string, total: string): Values => ({
      Level: level,
      "Improvement Price": price,
      "Total Price": total,
      Upgrades: "1",
      "AC Bonus Increase": "+1",
      Traits: "Resilient +1",
    });
    const item = improved(
      "armor",
      {
        "Item Level": "5",
        Price: "200",
        "AC Bonus": "+3",
        Upgrades: "1",
        Traits: "Resilient +1",
      },
      improvements([
        ["Commercial", step("0", "—", "—")],
        ["Tactical", step("5", "+160 credits", "160")],
        ["Advanced", step("8", "+300 credits", "460")],
      ]),
      "tactical",
    );
    const columns = [
      "Grade",
      "Level",
      "Upgrade Price",
      "Total Price",
      "Upgrades",
      "AC Bonus",
      "Resilient",
    ];
    // The table's total, the item's price with the difference or with the step, and the step.
    for (const total of ["460", "500", "300"]) {
      const found = compareRows(item, [
        heading("5+"),
        part(traits("Resilient +1")),
        ...fields({ Price: "200", "AC Bonus": "+3", Upgrades: "1" }),
        ...gradeTable(columns, [
          ["Tactical Zap", "5", "—", "200", "1", "+3", "+1"],
          ["Advanced Zap", "8", "+300", total, "1", "+3", "+1"],
        ]),
      ]);
      expect(faults(found)).toEqual(["differs Total Price Advanced"]);
      const fault = found.results.find((r) => r.result === "differs");
      expect(fault).not.toHaveProperty("book");
      expect(fault?.note).toContain("no certain total");
    }
  });

  it("takes a dash as 0 only in Upgrades", () => {
    const zero = (label: string, column: string) => {
      const item = improved(
        "shield",
        { Level: "0", [label]: "0" },
        improvements([["Commercial", { Level: "0", [label]: "—" }]]),
        "commercial",
      );
      const parts = [
        heading(),
        ...fields({ [label]: "0" }),
        ...gradeTable(["Grade", column], [["Commercial Zap", "—"]]),
      ];
      return faults(compareRows(item, parts)).filter((fault) =>
        fault.startsWith("differs"),
      );
    };
    expect(zero("Upgrades", "Upgrades")).toEqual([]);
    for (const column of ["Hardness", "HP", "BT", "AC Bonus"])
      expect(zero(column, column)).toEqual([`differs ${column} Commercial`]);
  });

  it("computes the Hardness, HP and BT of a shield", () => {
    const steps = improvements([
      [
        "Commercial",
        {
          Level: "0",
          "Upgrade Price": "—",
          "Total Value": "—",
          Hardness: "—",
          HP: "—",
          BT: "—",
        },
      ],
      [
        "Tactical",
        {
          Level: "5",
          "Upgrade Price": "+750 credits",
          "Total Value": "750",
          Hardness: "+3",
          HP: "+46",
          BT: "+23",
        },
      ],
    ]);
    const item = improved(
      "shield",
      { Level: "0", Price: "25", Hardness: "5", HP: "20", BT: "10" },
      steps,
      "commercial",
    );
    const columns = [
      "Grade",
      "Level",
      "Upgrade Price",
      "Total Price",
      "Hardness",
      "HP",
      "BT",
    ];
    const cells = [
      ["Commercial Zap", "0", "—", "25 credits", "5", "20", "10"],
      ["Tactical Zap", "5", "+750 credits", "775 credits", "8", "66", "33"],
    ];
    const page = (c: string[][]) => [
      heading(),
      ...fields({ Price: "25", Hardness: "5", "HP (BT)": "20 (10)" }),
      ...gradeTable(columns, c),
    ];
    expect(faults(compareRows(item, page(cells)))).toEqual([]);
    for (const [c, value] of [
      [4, "9"],
      [5, "67"],
      [6, "32"],
    ] as const)
      expect(
        faults(compareRows(item, page(changed(cells, 1, c, value)))),
      ).toEqual([`differs ${columns[c]} Tactical`]);
  });

  it("differs in another set of grades", () => {
    const compare = (cells: string[][]) =>
      faults(
        compareRows(weapon(), [
          ...WEAPON_PAGE(),
          ...gradeTable(WEAPON_COLUMNS, cells),
        ]),
      );
    const [low, high] = WEAPON_CELLS as [string[], string[]];
    expect(compare([low])).toEqual(["differs"]);
    expect(compare([low, high, ["Superior Zap", ...high.slice(1)]])).toEqual([
      "differs",
    ]);
    expect(compare([low, high, high])).toEqual(["differs"]);
    expect(compare([low, ["Advanced Zip", ...high.slice(1)]])).toEqual([
      "differs",
      "differs",
    ]);
    expect(faults(compareRows(weapon(), WEAPON_PAGE()))).toEqual([
      "differs",
      "differs",
    ]);
  });

  it("differs in a cell or column that nothing explains", () => {
    const hue = [...WEAPON_COLUMNS, "Hue"];
    const cells = WEAPON_CELLS.map((line) => [...line, "red"]);
    const compare = (columns: string[], c: string[][]) =>
      faults(
        compareRows(weapon(), [...WEAPON_PAGE(), ...gradeTable(columns, c)]),
      );
    expect(compare(hue, cells)).toEqual([
      "differs Hue Tactical",
      "differs Hue Advanced",
    ]);
    expect(compare(WEAPON_COLUMNS, cells)).toEqual(["differs", "differs"]);
    expect(
      compare(
        WEAPON_COLUMNS.slice(0, -1),
        WEAPON_CELLS.map((line) => line.slice(0, -1)),
      ),
    ).toEqual(["book-only Tracking Tactical", "book-only Tracking Advanced"]);
  });

  it("differs when a value can't be computed", () => {
    const parts = [
      ...WEAPON_PAGE(),
      ...gradeTable(WEAPON_COLUMNS, WEAPON_CELLS),
    ];
    const odd = (grade: number, label: string, value: string): BookItem => {
      const item = weapon();
      const table = structuredClone(WEAPON_STEPS);
      table.rows[grade]!.statistics.find((s) => s.label === label)!.value =
        value;
      item.rows!.improvements = table;
      return item;
    };
    // A dash is 0 only in the commercial row.
    const found = compareRows(odd(1, "Total Value", "—"), parts);
    expect(faults(found)).toEqual(["differs Total Price Advanced"]);
    expect(
      found.results.find(({ result }) => result === "differs"),
    ).not.toHaveProperty("book");
    const untold = odd(2, "Traits", "—");
    untold.rows!.improvements!.rows[2]!.statistics.pop();
    const lacking = compareRows(
      untold,
      parts.with(-1, {
        ...parts.at(-1)!,
        segment: gradeTable(
          WEAPON_COLUMNS,
          changed(WEAPON_CELLS, 1, 6, "—"),
        )[1]!.segment,
      }),
    );
    expect(faults(lacking)).toEqual(["differs Tracking Advanced"]);
    expect(faults(compareRows(odd(2, "Upgrade Price", "—"), parts))).toEqual([
      "differs Upgrade Price Advanced",
    ]);
    expect(faults(compareRows(odd(2, "Damage Dice", "many"), parts))).toEqual([
      "differs Damage Dice Advanced",
    ]);
    expect(
      faults(compareRows(odd(2, "Traits", "Tracking +1, Zippy"), parts)),
    ).toEqual(["differs Tracking Advanced"]);
    expect(faults(compareRows(odd(2, "Traits", "Zippy +1"), parts))).toEqual([
      "differs Tracking Advanced",
    ]);
  });

  it("differs without a certain start or an improvement table", () => {
    const parts = [
      ...WEAPON_PAGE(),
      ...gradeTable(WEAPON_COLUMNS, WEAPON_CELLS),
    ];
    const without = (key: "start" | "improvements"): BookItem => {
      const item = weapon();
      delete item.rows![key];
      return item;
    };
    // The two rows of the page's table are left over.
    const uncertain = ["differs", "differs", "differs"];
    expect(faults(compareRows(without("start"), parts))).toEqual(uncertain);
    expect(faults(compareRows(without("improvements"), parts))).toEqual([
      "differs Item Level",
      ...uncertain,
    ]);
    // A problem already says why.
    const explained = without("start");
    explained.rows!.problems = ["two starting grades"];
    expect(faults(compareRows(explained, parts))).toEqual(uncertain);
    expect(faults(compareRows(weapon(WEAPON, "odd"), parts))).toContain(
      "differs",
    );
  });

  it("differs for a kind of weapon, armor or shield whose layout is unknown", () => {
    const parts = [
      ...WEAPON_PAGE().filter((p) => p.segment.field?.label !== "Hands"),
      ...gradeTable(WEAPON_COLUMNS, WEAPON_CELLS),
    ];
    const installed = without(WEAPON, "Hands");
    expect(faults(compareRows(weapon(installed), parts))).toEqual(["differs"]);
    const specific = weapon();
    specific.rows!.printed = [
      { block: "zq#zap/2", grade: "advanced", statistics: [] },
    ];
    const found = compareRows(specific, parts);
    expect(faults(found)).toContain("differs");
    // Its table of grades is compared with nothing.
    expect(found.results.some(({ cell }) => cell?.grade !== undefined)).toBe(
      false,
    );
  });

  it("differs when the page prints the grades under headings", () => {
    const parts = [
      ...WEAPON_PAGE(),
      ...gradeTable(WEAPON_COLUMNS, WEAPON_CELLS),
      ...HIGH_PAGE,
    ];
    expect(faults(compareRows(weapon(), parts))).toEqual(["differs"]);
  });
});

describe("[AON-012] a statistic or grade row that the caller reports", () => {
  it("isn't reported again as one that the item lacks", () => {
    const table = gradeTable(["Grade", "Level"], [["Tactical", "2"]]);
    const parts = [heading(), ...fields({ Price: "12 credits" }), ...table];
    const of = (reported: boolean) =>
      compareRows(
        itemOf(),
        parts.map((one) => ({ ...one, reported })),
      );
    expect(faults(of(false))).toEqual(["differs", "differs"]);
    expect(faults(of(true))).toEqual([]);
  });

  it("is still compared with the row's cell", () => {
    const parts = gearPage({ ...GEAR_PAGE, Price: "13 credits" }).map(
      (one) => ({ ...one, reported: true }),
    );
    expect(faults(compareRows(gear(), parts))).toEqual(["differs Price"]);
  });
});
