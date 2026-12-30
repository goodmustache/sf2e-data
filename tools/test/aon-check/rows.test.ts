// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { findRows, rowText, sourcesOf } from "../../aon-check/rows.ts";
import type { BookItem, ItemRows, TableRow } from "../../aon-check/types.ts";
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

const WEAPON = "Weapon (Commercial)|Item Level|Price|Damage|Weapon Traits";

/** A table under a section; its rows are written with a bar between the cells. */
const tableOf = (
  id: string,
  rows: string[],
  headings: string[] = ["Gear", "Gadgets"],
): Block => ({
  ...block(
    id,
    rows.map((row) => row.split("|")),
  ),
  headings,
});

const textBlock = (
  id: string,
  text: string,
  headings: string[] = ["Gear", "Gadgets"],
): Block => ({ ...block(id), text, headings });

/** What Player Core prints, with invented numbers. */
const improvements = [
  tableOf(
    "better-weapons",
    [
      "Weapon Improvements",
      "Grade|Level|Total Value1|Damage Dice|Traits",
      "Commercial|0|–|1|–",
      "Tactical|2|300 credits|1|Tracking +1",
      "Advanced|4|900 credits|2|Tracking +1",
      "Superior|10|9,000 credits|2|Tracking +2",
      "Elite|12|19,000 credits|3|Tracking +2",
      "Ultimate|16|90,000 credits|3|Tracking +3",
      "Paragon|19|300,000 credits|4|Tracking +3",
      "1 Add the price of the weapon.||||",
    ],
    ["Gear", "Weapons"],
  ),
  ...["Armor", "Shield"].map((kind) =>
    tableOf(
      `better-${kind.toLowerCase()}`,
      [
        "Grade|Level|Total Price|Traits",
        "Commercial|0|—|—",
        "Tactical|5|900 credits|—",
        `Advanced|8|2,000 credits|${kind === "Armor" ? "Resilient +1" : "—"}`,
        `Superior|11|9,000 credits|${kind === "Armor" ? "Resilient +1" : "—"}`,
        `Elite|14|20,000 credits|${kind === "Armor" ? "Resilient +2" : "—"}`,
        `Ultimate|18|80,000 credits|${kind === "Armor" ? "Resilient +2" : "—"}`,
        `Paragon|20|300,000 credits|${kind === "Armor" ? "Resilient +3" : "—"}`,
      ],
      ["Gear", `${kind} Improvements`],
    ),
  ),
];

/** An item of the book, with the text of its own blocks. */
function itemOf(
  name: string,
  texts: string[] = [],
  more: Partial<BookItem> = {},
): Omit<BookItem, "rows"> {
  return {
    id: "invented/item",
    book: "invented",
    bookTitle: "Invented Book",
    name,
    entryType: "ITEM",
    actions: "",
    blocks: texts.map((text, i) => ({
      block: textBlock(`own-${i + 1}`, text),
      text,
    })),
    children: [],
    byBlock: false,
    ...more,
  };
}

const find = (
  item: string | Omit<BookItem, "rows">,
  blocks: Block[],
  playerCore: Block[] = improvements,
): ItemRows | undefined =>
  findRows(typeof item === "string" ? itemOf(item) : item, {
    blocks,
    playerCore,
    known: new Set(["TECH", "RARE FIND"]),
  });

/** Every problem of the item and its rows. */
const problemsOf = (rows: ItemRows | undefined): string[] => [
  ...(rows?.problems ?? []),
  ...(rows?.rows.flatMap((row) => row.problems) ?? []),
];

const valuesOf = (row: TableRow | undefined): Record<string, string> =>
  Object.fromEntries(
    row?.statistics.map(({ label, value }) => [label, value]) ?? [],
  );

const gear = (...rows: string[]): Block =>
  tableOf("gear", ["Item|Level|Price|Bulk|Hands", ...rows]);

describe("findRows: tables and names", () => {
  it("[AON-011] reads the cells of the row that names the item", () => {
    const found = gear("Hoverpan|1|20|L|1", "Glowbox|2|1,300|—|1 or 2");
    expect(find("GLOWBOX", [found])).toEqual({
      family: "gear",
      rows: [
        {
          block: found,
          row: 2,
          cell: "Glowbox",
          name: "Glowbox",
          statistics: [
            { label: "Level", value: "2" },
            { label: "Price", value: "1,300" },
            { label: "Bulk", value: "—" },
            { label: "Hands", value: "1 or 2" },
          ],
          problems: [],
        },
      ],
      problems: [],
    });
  });

  it.each([
    ["Feat|Level|Prerequisites", "Glowbox|1|—"],
    ["Item|Page|Notes", "Glowbox|1|—"],
    ["Creature|Level|Price|Bulk", "Glowbox|1|1|1"],
    ["Level|Price", "Glowbox|1"],
    ["Item (Large)|Level|Price|Bulk", "Glowbox|1|1|1"],
  ])("[AON-011] never uses a table headed %s", (...rows) => {
    expect(find("Glowbox", [tableOf("t", rows)])).toBeUndefined();
  });

  it.each(["FEAT", "SPELL", "HAZARD", "CREATURE"])(
    "[AON-011] gives no rows to a %s that shares its name with gear",
    (entryType) => {
      const item = itemOf("Glowbox", [], { entryType });
      expect(find(item, [gear("Glowbox|1|2|L|1")])).toBeUndefined();
    },
  );

  it.each([
    ["Glowbox, commercial", { grade: "commercial" }],
    ["Glowbox,advanced", { grade: "advanced" }],
    ["Glowbox (tactical)", { grade: "tactical" }],
    ["Glowbox (10)", { variant: "10" }],
    ["Glowbox, elite (50 Feet)", { grade: "elite", variant: "50 Feet" }],
  ])("[AON-011] reads the grade and variant of %s", (cell, parts) => {
    const row = find("Glowbox", [gear(`${cell}|1|2|L|1`)])?.rows[0];
    expect(row).toMatchObject({ name: cell, ...parts, problems: [] });
    expect([row?.grade, row?.variant]).toEqual([
      "grade" in parts ? parts.grade : undefined,
      "variant" in parts ? parts.variant : undefined,
    ]);
  });

  it.each([
    "Glowbox, humming",
    "Glowbox: tactical",
    "Tactical glowbox",
    "Glowboxes",
    "Glowbox (small) (red)",
    "Glowbox, tactical (elite)",
  ])("[AON-011] keeps the row %s with a problem", (cell) => {
    const name = cell === "Glowboxes" ? "Glowboxe" : "Glowbox";
    const row = find(name, [gear(`${cell}|1|2|L|1`)])?.rows[0];
    expect(row?.problems).toEqual(["the row names the item in another form"]);
  });

  it("[AON-013] reads a type that the item's own grade line prints", () => {
    const item = itemOf("Glowbox", ["Type humming; Level 1; Price 2 credits"]);
    const row = find(item, [gear("Glowbox, humming|1|2|L|1")])?.rows[0];
    expect(row).toMatchObject({ grade: "humming", problems: [] });
  });

  it.each(["Glowbox launcher", "Pocket glowbox", "Glow"])(
    "[AON-011] leaves the row of the other item %s alone",
    (cell) => {
      expect(find("Glowbox", [gear(`${cell}|1|2|L|1`)])).toBeUndefined();
    },
  );

  it("[AON-011] takes the columns from the nearest header above, and none below a table of grades", () => {
    const rows = find("Glowbox", [
      tableOf("t", [
        "Item|Level|Price|Bulk",
        "Hoverpan|1|2|3",
        "Item|Price|Level|Bulk",
        "Glowbox|4|5|6",
        "Grade|Level|Price|Bulk",
        "Glowbox|7|8|9",
      ]),
    ]);
    expect(rows?.rows.map(valuesOf)).toEqual([
      { Price: "4", Level: "5", Bulk: "6" },
    ]);
  });
});

describe("findRows: categories", () => {
  const armor = (heading: string): Block =>
    tableOf(
      "armor",
      ["Armor (Commercial)|Item Level|Price|AC Bonus", "Glowsuit|0|3|+1"],
      ["Gear", heading],
    );

  it("[AON-011] takes category and type from the nearest band", () => {
    const rows = find("Glowblade", [
      tableOf("t", [
        "Simple Melee Weapons||||",
        WEAPON,
        "Other|0|1|1d4 S|—",
        "Martial Ranged Weapons||||",
        WEAPON,
        "Glowblade|0|1|1d4 S|—",
      ]),
    ]);
    expect(rows).toMatchObject({
      family: "weapon",
      rows: [{ category: "Martial", type: "Ranged", grade: "Commercial" }],
    });
    expect(problemsOf(rows)).toEqual([]);
  });

  it("[AON-011] reads a band or note that spans the row as one cell", () => {
    const rows = find("Glowblade", [
      tableOf("t", [
        "Simple Melee Weapons",
        WEAPON,
        "Glowblade|0|1*|1d4 S|—",
        "* Ask first.",
        "Advanced Melee Weapons",
      ]),
    ]);
    expect(rows?.rows).toMatchObject([{ category: "Simple", problems: [] }]);
    expect(find("Advanced Melee Weapons", [rows!.rows[0]!.block])).toBe(
      undefined,
    );
  });

  it("[AON-011] takes them from the header, else from the section's heading", () => {
    const [, ...columns] = WEAPON.split("|");
    const row = "Glowblade|0|1|1d4 S|—";
    const header = ["Simple Ranged Weapon (Commercial)", ...columns].join("|");
    const heading = ["Gear", "Advanced Melee Weapons"];
    expect(
      find("Glowblade", [tableOf("t", [header, row])])?.rows,
    ).toMatchObject([{ category: "Simple", type: "Ranged" }]);
    expect(
      find("Glowblade", [tableOf("t", [WEAPON, row], heading)])?.rows,
    ).toMatchObject([{ category: "Advanced", type: "Melee" }]);
  });

  it("[AON-011] reads an armor's category", () => {
    expect(find("Glowsuit", [armor("Light Armor")])?.rows).toMatchObject([
      { category: "Light", problems: [] },
    ]);
  });

  it("[AON-011] reports a category or type that nothing gives", () => {
    const weapon = (...band: string[]): Block =>
      tableOf("t", [WEAPON, ...band, "Glowblade|0|1|1d4 S|—"]);
    expect(problemsOf(find("Glowblade", [weapon()]))).toEqual([
      "nothing gives the row's category",
      "nothing gives the row's type",
    ]);
    // A band that names no category ends the one above it.
    expect(
      problemsOf(
        find("Glowblade", [
          weapon("Simple Melee Weapons||||", "Shiny Things||||"),
        ]),
      ),
    ).toEqual([
      "nothing gives the row's category",
      "nothing gives the row's type",
    ]);
    expect(problemsOf(find("Glowsuit", [armor("Clothing")]))).toEqual([
      "nothing gives the row's category",
    ]);
  });

  it("[AON-012] reports a starship weapon, whose layout isn't known", () => {
    const rows = find("Glowblade", [
      tableOf(
        "t",
        ["Weapon|Item Level|Damage|Range", "Glowblade|0|1d4 S|2 zones"],
        ["Ships", "Simple Ranged Starship Weapons"],
      ),
    ]);
    expect(rows?.rows).toMatchObject([{ category: "Simple", type: "Ranged" }]);
    expect(rows?.problems).toEqual([
      "a starship weapon's layout on AoN isn't known",
    ]);
  });
});

describe("findRows: marks", () => {
  it("[AON-011] removes a mark that a note defines, and reads a stated trait", () => {
    const row = find("Glowbox", [
      gear(
        "Glowbox, tacticalT|1|2|L|1 or 2*",
        "* You can hold it. T This item has the tech trait.||||",
      ),
    ])?.rows[0];
    expect(row).toMatchObject({
      cell: "Glowbox, tacticalT",
      name: "Glowbox, tactical",
      grade: "tactical",
      problems: [],
    });
    expect(row?.statistics.slice(3)).toEqual([
      { label: "Hands", value: "1 or 2", marks: ["*"] },
      { label: "Traits", value: "tech", marks: ["T"], fromMarks: true },
    ]);
    expect(row).not.toHaveProperty("notes");
  });

  it("[AON-011] adds a stated trait to the column's", () => {
    const [row] =
      find("Glowbox", [
        tableOf("t", [
          "Item|Level|Price|Traits",
          "Glowbox T|1|2|Agile, reach",
          "T This item has the tech trait.|||",
        ]),
      ])?.rows ?? [];
    expect(row?.statistics.at(-1)).toEqual({
      label: "Traits",
      value: "Agile, reach, tech",
      marks: ["T"],
    });
  });

  it("[AON-011] tells a column of traits that only marks state", () => {
    const row = find("Glowbox", [
      tableOf("t", [
        "Item|Level|Price|Traits",
        "GlowboxT|1|2*|—",
        "* This item has the rare find trait. T This item has the tech trait.|||",
      ]),
    ])?.rows[0];
    expect(row?.statistics.at(-1)).toEqual({
      label: "Traits",
      value: "tech, rare find",
      marks: ["T", "*"],
      fromMarks: true,
    });
  });

  it.each([
    ["table", tableOf("n", ["Item|Level|Price", "1 Hold it up.||"])],
    ["block", textBlock("n", "1 Hold it up.")],
  ])("[AON-011] finds the note in the next %s", (_, note) => {
    const shields = tableOf("t", [
      "Shield (commercial)|Level|Price|AC Bonus1",
      "Glowplate|0|3|+2",
    ]);
    const row = find("Glowplate", [shields, note])?.rows[0];
    expect(row?.statistics.at(-1)).toEqual({ label: "AC Bonus", value: "+2" });
    expect(row).toMatchObject({ notes: [note], problems: [] });

    const elsewhere = { ...note, headings: ["Gear", "Other"] };
    expect(find("Glowplate", [shields, elsewhere])?.rows[0]?.problems).toEqual([
      'the mark "1" of "AC Bonus1" has no note',
    ]);
  });

  it("[AON-011] reports a mark without a note", () => {
    const rows = find("Glowbox", [gear("GlowboxU|1|2|L|1*")]);
    expect(rows?.rows[0]).toMatchObject({ cell: "GlowboxU", name: "Glowbox" });
    expect(problemsOf(rows)).toEqual([
      'the mark "U" of "GlowboxU" has no note',
      'the mark "*" of "Hands" has no note',
    ]);
  });

  it("[AON-011] takes no note from a text that starts without a mark", () => {
    const rows = find("Glowbox", [
      gear("GlowboxT|1|2|L|1", "It hums. T This item has the tech trait.||||"),
    ]);
    expect(problemsOf(rows)).toEqual([
      'the mark "T" of "GlowboxT" has no note',
    ]);
  });

  it("[AON-011] reads a capital apart from a grade as a mark, even without a note", () => {
    const rows = find("Glowbox", [gear("Glowbox, tactical U|1|2|L|1")]);
    expect(rows?.rows[0]).toMatchObject({ grade: "tactical" });
    expect(problemsOf(rows)).toEqual([
      'the mark "U" of "Glowbox, tactical U" has no note',
    ]);
  });

  it("[AON-011] reports a note that names a trait in another way", () => {
    const rows = find("Glowbox", [
      gear("GlowboxT|1|2|L|1", "T Items in blue have a trait.||||"),
    ]);
    expect(problemsOf(rows)).toEqual([
      'the note of the mark "T" may state a trait',
    ]);
  });

  it.each(["This item is tech.", "A Rare find, if you can get it."])(
    "[AON-011] reports a note that names a known trait without calling it one: %s",
    (note) => {
      const rows = find("Glowbox", [gear("GlowboxT|1|2|L|1", `T ${note}||||`)]);
      expect(problemsOf(rows)).toEqual([
        'the note of the mark "T" may state a trait',
      ]);
    },
  );

  it.each(["Low-tech, and technical.", "A rare thing to find."])(
    "[AON-011] finds no trait in a part of a word or name: %s",
    (note) => {
      const rows = find("Glowbox", [gear("GlowboxT|1|2|L|1", `T ${note}||||`)]);
      expect(problemsOf(rows)).toEqual([]);
    },
  );

  it.each([
    ["Weapon", "Weapon Traits"],
    ["Armor", "Armor Traits"],
    ["Shield", "Shield Traits"],
  ])('[AON-011] knows the column of traits of a table "%s"', (first, label) => {
    const rows = find("Glowplate", [
      tableOf("t", [`${first}|Level|${label}`, "Glowplate|0|Tech"]),
    ]);
    expect(rows?.rows[0]?.statistics.at(-1)).toEqual({ label, value: "Tech" });
    expect(problemsOf(rows)).not.toContain(`the column "${label}" isn't known`);
  });

  it("[AON-011] reads the digit after a second AC bonus as a mark, and no other digit", () => {
    const row = find("Glowplate", [
      tableOf("t", [
        "Shield|Level|Price|AC Bonus|Speed Penalty|Bulk",
        "Glowplate|0|42|+3/+42|+3/+42|12",
        "2 Take cover.|||||",
      ]),
    ])?.rows[0];
    expect(row?.statistics.slice(1)).toEqual([
      { label: "Price", value: "42" },
      { label: "AC Bonus", value: "+3/+4", marks: ["2"] },
      { label: "Speed Penalty", value: "+3/+42" },
      { label: "Bulk", value: "12" },
    ]);
  });

  it("[AON-011] keeps a capital or digit that belongs to the name", () => {
    const table = gear(
      "Vitamin K|1|2|L|1",
      "Robo-CPU|1|2|L|1",
      "Glow shell 3|1|2|L|1",
    );
    for (const name of ["Vitamin K", "Robo-CPU", "Glow Shell 3"])
      expect(problemsOf(find(name, [table]))).toEqual([]);
    expect(find("Glow Shell", [table])).toBeUndefined();
  });
});

describe("findRows: problems", () => {
  it("[AON-011] splits HP and BT", () => {
    const shields = tableOf("t", [
      "Shield (commercial)|Level|Price|HP (BT)",
      "Glowplate|0|3|14 (7)",
      "Dimplate|0|3|14",
    ]);
    expect(valuesOf(find("Glowplate", [shields])?.rows[0])).toEqual({
      Level: "0",
      Price: "3",
      HP: "14",
      BT: "7",
    });
    expect(problemsOf(find("Dimplate", [shields]))).toEqual([
      'the cell under "HP (BT)" doesn\'t hold two values',
    ]);
  });

  it("[AON-011] reports an unknown column, a wrong width and an empty cell", () => {
    const table = tableOf("t", [
      "Item|Level|Price|Colour",
      "Glowbox|1||red",
      "Hoverpan|1|2",
    ]);
    const glowbox = find("Glowbox", [table]);
    expect(problemsOf(glowbox)).toEqual([
      'the cell under "Price" is empty',
      'the column "Colour" isn\'t known',
    ]);
    expect(valuesOf(glowbox?.rows[0])).toEqual({ Level: "1", Colour: "red" });
    const hoverpan = find("Hoverpan", [table]);
    expect(problemsOf(hoverpan)).toEqual([
      "the row has 3 cells and its header 4",
    ]);
    expect(hoverpan?.rows[0]?.statistics).toEqual([]);
  });

  it("[AON-011] counts equal rows once and reports rows that disagree", () => {
    const a = "Glowbox, elite|1|2|L|1";
    expect(find("Glowbox", [gear(a, a)])?.rows).toHaveLength(1);
    const rows = find("Glowbox", [
      gear(a, "Glowbox, tactical|1|2|L|1", "Glowbox, elite|1|3|L|1"),
    ]);
    expect(rows?.rows.map(({ problems }) => problems)).toEqual([
      ["two rows with this name disagree"],
      [],
      ["two rows with this name disagree"],
    ]);
  });

  it("[AON-011] keeps the problems and the tables of every equal row, in any order", () => {
    const row = "Glowbox*|1|5|L|1";
    const plain = {
      ...tableOf("plain", ["Item|Level|Price|Bulk|Hands", row]),
      headings: ["Gear", "Plain"],
    };
    const plainNote = {
      ...textBlock("n-1", "* Costs vary."),
      headings: ["Gear", "Plain"],
    };
    const other = {
      ...tableOf("other", ["Item|Level|Price|Bulk|Hands", row]),
      headings: ["Gear", "Other"],
    };
    const otherNote = {
      ...textBlock("n-2", "* This item has the glow and hum traits."),
      headings: ["Gear", "Other"],
    };
    for (const blocks of [
      [plain, plainNote, other, otherNote],
      [other, otherNote, plain, plainNote],
    ]) {
      const rows = find("Glowbox", blocks);
      expect(rows?.rows).toHaveLength(1);
      expect(problemsOf(rows)).toEqual([
        'the note of the mark "*" may state a trait',
      ]);
      expect(new Set(sourcesOf(rows))).toEqual(new Set(blocks));
    }
  });

  it("[AON-011] reports a starship weapon's table in any order", () => {
    const table = (id: string, heading: string): Block => ({
      ...tableOf(id, [
        "Weapon|Level|Price|Damage|Hands",
        "Simple Ranged Weapons||||",
        "Glowgun|1|5|1d4 F|1",
      ]),
      headings: ["Gear", heading],
    });
    const blocks = [table("a", "Weapons"), table("b", "Starship Weapons")];
    for (const list of [blocks, blocks.toReversed()])
      expect(problemsOf(find("Glowgun", list))).toEqual([
        "a starship weapon's layout on AoN isn't known",
      ]);
  });

  it("[AON-011] reports a capital apart from the name that no note defines", () => {
    const rows = find("Glowbox", [gear("Glowbox U|1|2|L|1")]);
    expect(problemsOf(rows)).toEqual([
      "the row names the item in another form",
    ]);
  });

  it("[AON-011] reports a row that names one of the item's printed types", () => {
    const item = itemOf("Glowbox", [
      "Type 1st-tier glowjar; Level 1; Price 2 credits",
      "Type tactical dim glowjar; Level 2; Price 3 credits",
    ]);
    const rows = findRows(item, {
      blocks: [
        gear(
          "1st-tier glowjar|1|2|L|1",
          "Dim glowjar, tactical|2|3|L|1",
          "Hoverpan|2|3|L|1",
        ),
      ],
      playerCore: improvements,
      known: new Set(),
    });
    expect(rows?.rows.map(({ name }) => name)).toEqual([
      "1st-tier glowjar",
      "Dim glowjar, tactical",
    ]);
    expect(problemsOf(rows)).toEqual([
      "the row names the item in another form",
      "the row names the item in another form",
    ]);
  });

  it.each([
    ["Glowboxes", "Glowbox, humming"],
    ["Glowboxes", "Glowbox (small)"],
    ["Glowboxes", "Glowbox, tactical (small)"],
    ["Glowboxes", "GlowboxU"],
    ["Glowbox", "Glowboxes: small"],
    ["Hoverbatteries", "Hoverbattery, humming"],
    ["Dim Knives", "Dim knife, humming"],
  ])("[AON-011] reports for %s the row %s", (name, cell) => {
    const rows = find(name, [
      gear(`${cell}|1|2|L|1`, "Hoverpan, small|1|2|L|1"),
    ]);
    expect(rows?.rows.map((row) => row.cell)).toEqual([cell]);
    expect(problemsOf(rows)).toContain(
      "the row names the item in another form",
    );
  });

  describe("of an entry without a type", () => {
    const rowsFor = (cell: string, texts: string[], byBlock = false) => {
      const item = itemOf("Glowboxes", texts, { byBlock });
      delete item.entryType;
      return find(item, [gear(`${cell}|1|2|L|1`)]);
    };

    it("[AON-011] gives an introduction no row of the item that it introduces", () => {
      const text = "Each glowbox lights a room.";
      expect(rowsFor("Glowbox, tactical", [text])).toBeUndefined();
      expect(rowsFor("Glowbox", [text])).toBeUndefined();
    });

    it("[AON-011] keeps the row of a paragraph, of an exact name and of an entry with item fields", () => {
      const text = "Each glowbox lights a room.";
      expect(rowsFor("Glowbox", [text], true)?.rows).toHaveLength(1);
      expect(rowsFor("Glowboxes, tactical", [text])?.rows).toHaveLength(1);
      expect(rowsFor("Glowbox", ["Price 5 credits", text])?.rows).toHaveLength(
        1,
      );
      expect(rowsFor("Glowbox", ["Usage held in 1 hand"])?.rows).toHaveLength(
        1,
      );
      expect(rowsFor("Glowbox", ["Type tactical; Level 3"])?.rows).toHaveLength(
        1,
      );
    });
  });

  it("[AON-011] gives the text about a weapon group no row of a weapon with that name", () => {
    const id = "invented/weapons/critical-specialization-effects#rules-3";
    expect(
      findRows(itemOf("Glowbox", [], { id }), {
        blocks: [gear("Glowbox|1|2|L|1")],
        playerCore: improvements,
        known: new Set(),
      }),
    ).toBeUndefined();
  });

  it("[AON-011] tells rows in another form apart by their names", () => {
    const rows = find("Glowboxes", [
      gear("Glowboxe, elite|1|2|L|1", "Glowboxe, tactical|1|3|L|1"),
    ]);
    expect(problemsOf(rows)).toEqual([
      "the row names the item in another form",
      "the row names the item in another form",
    ]);
  });

  it("[AON-011] reports an item in tables of different kinds", () => {
    const rows = find("Glowbox", [
      gear("Glowbox|1|2|L|1"),
      tableOf("t", ["Grenade|Item Level|Price", "Glowbox (10)|1|2"]),
    ]);
    expect(rows).not.toHaveProperty("family");
    expect(rows?.problems).toEqual(["tables of different kinds name the item"]);
  });
});

describe("findRows: grades", () => {
  const weapons = (...rows: string[]): Block =>
    tableOf("weapons", ["Simple Melee Weapons||||", WEAPON, ...rows]);
  /** The same without a grade in the header. */
  const bare = (...rows: string[]): Block =>
    tableOf("weapons", [
      "Simple Melee Weapons||||",
      WEAPON.replace(" (Commercial)", ""),
      ...rows,
    ]);

  it("[AON-013] takes the higher grades from Player Core's table", () => {
    const rows = find("Glowblade", [weapons("Glowblade|0|1|1d4 S|Agile")]);
    expect(rows).toMatchObject({ start: "commercial", problems: [] });
    expect(rows?.improvements?.block).toBe(improvements[0]);
    expect(rows?.improvements?.rows).toHaveLength(7);
    expect(rows?.improvements?.rows[1]).toEqual({
      row: 3,
      grade: "Tactical",
      statistics: [
        { label: "Level", value: "2" },
        { label: "Total Value", value: "300 credits" },
        { label: "Damage Dice", value: "1" },
        { label: "Traits", value: "Tracking +1" },
      ],
    });
  });

  it.each([
    ["Armor (Advanced)", "Glowsuit|9|30|Resilient +1", "Light Armor", 1],
    ["Shield (commercial)", "Glowsuit|0|30|Tech", "Shields", 2],
  ])("[AON-013] uses the table for %s", (first, row, heading, at) => {
    const table = tableOf(
      "t",
      [`${first}|Level|Price|Traits`, row],
      ["Gear", heading],
    );
    const rows = find("Glowsuit", [table]);
    expect(problemsOf(rows)).toEqual([]);
    expect(rows?.improvements?.block).toBe(improvements[at]);
  });

  it("[AON-013] reports a missing or damaged improvement table", () => {
    const blocks = [weapons("Glowblade|0|1|1d4 S|Agile")];
    const damaged = tableOf(
      "better",
      ["Weapon Improvements|", "Grade|Level", "Commercial|0"],
      [],
    );
    for (const playerCore of [[], [damaged]]) {
      const rows = find("Glowblade", blocks, playerCore);
      expect(rows).not.toHaveProperty("improvements");
      expect(rows?.problems).toEqual([
        "the corpus lacks Player Core's improvement table for a weapon",
      ]);
    }
  });

  it("[AON-013] starts at commercial for level 0", () => {
    const rows = find("Glowblade", [bare("Glowblade|0|1|1d4 S|Agile")]);
    expect(rows).toMatchObject({ start: "commercial", problems: [] });
  });

  it("[AON-013] starts at the grade of the Grade line", () => {
    const item = itemOf("Glowblade", [
      "Price 950 credits; Grade advanced glowblade",
    ]);
    const rows = find(item, [bare("Glowblade|5|950|2d4 S|Tracking +1")]);
    expect(rows).toMatchObject({ start: "advanced", problems: [] });
  });

  it("[AON-013] reports a grade that only prose names, or that differs between places", () => {
    const table = bare("Glowblade|5|950|2d4 S|Tracking +1");
    const prose = find(itemOf("Glowblade", ["It is an advanced blade."]), [
      table,
    ]);
    expect(prose).not.toHaveProperty("start");
    expect(prose?.problems).toEqual(["nothing states the starting grade"]);
    const two = find(
      itemOf("Glowblade", ["Price 950 credits; Grade advanced glowblade"]),
      [bare("Glowblade (tactical)|2|950|2d4 S|Tracking +1")],
    );
    expect(two).not.toHaveProperty("start");
    expect(two?.problems).toEqual([
      "the book states different starting grades: tactical, advanced",
    ]);
  });

  it.each([
    ["3", "Tracking +1"],
    ["0", "Agile, tracking +1"],
    ["1", "Tracking"],
    ["—", "Agile"],
  ])(
    "[AON-013] reports commercial at level %s with the traits %s",
    (level, traits) => {
      const rows = find("Glowblade", [
        weapons(`Glowblade|${level}|1|1d4 S|${traits}`),
      ]);
      expect(rows).not.toHaveProperty("start");
      expect(rows?.problems).toEqual([
        "the starting grade commercial doesn't fit the level and traits",
      ]);
    },
  );

  it("[AON-013] reports a level at which the next grade starts", () => {
    const rows = find("Glowblade", [
      bare("Glowblade (tactical)|5|1|1d4 S|Tracking +1"),
    ]);
    expect(rows?.problems).toEqual([
      "the starting grade tactical doesn't fit the level and traits",
    ]);
  });

  it("[AON-013] reports a base weapon that the book's tables lack", () => {
    const item = itemOf("Glowblade", [
      "Price 950 credits; Grade advanced knife",
    ]);
    const row = "Glowblade|5|950|2d4 S|Tracking +1";
    const missing = ["the base weapon knife isn't in the item's book"];
    expect(find(item, [bare(row)])?.problems).toEqual(missing);
    expect(find(item, [bare(row, "Knife|0|1|1d4 S|Agile")])?.problems).toEqual(
      [],
    );
    expect(find(item, [])).toEqual({ rows: [], problems: missing });
  });

  it("[AON-013] keeps the item's own grade lines and no improvement table", () => {
    const item = itemOf("Glowblade", [
      "Type tactical; Level 3; Price 1,280 credits",
      "It hums.",
      "Type superior; Level 11; Price 9,530 credits; Critical blinded, then dazzled",
    ]);
    const rows = find(item, [bare("Glowblade (tactical)|3|1,280|2d4 S|Agile")]);
    expect(rows).toEqual({
      family: "weapon",
      rows: [expect.objectContaining({ grade: "tactical" })],
      printed: [
        {
          block: "own-1",
          grade: "tactical",
          statistics: [
            { label: "Level", value: "3" },
            { label: "Price", value: "1,280 credits" },
          ],
        },
        {
          block: "own-3",
          grade: "superior",
          statistics: [
            { label: "Level", value: "11" },
            { label: "Price", value: "9,530 credits" },
            { label: "Critical", value: "blinded, then dazzled" },
          ],
        },
      ],
      start: "tactical",
      problems: [],
    });
  });

  it("[AON-013] reads a grade line only from a paragraph with a type and a level", () => {
    const item = itemOf("Glowblade", [
      "Type of blade that hums.",
      "Price 7 credits; Level 3; Bulk 1",
      "Type tactical; Level 3; Critical blinded; or deafened",
    ]);
    const rows = find(item, [bare("Glowblade (tactical)|3|7|2d4 S|Agile")]);
    expect(rows?.printed).toEqual([
      {
        block: "own-3",
        grade: "tactical",
        statistics: [
          { label: "Level", value: "3" },
          { label: "Critical", value: "blinded; or deafened" },
        ],
      },
    ]);
  });

  it("[AON-013] takes the other grades of a specific shield from the table", () => {
    const item = itemOf("Glowplate", [
      "Type tactical; Level 5; Price 1 credit",
    ]);
    const rows = find(item, [
      tableOf("t", [
        "Specific Shields|Level|Price|Traits",
        "Glowplate (tactical)|5|1|Tech",
      ]),
    ]);
    expect(rows).toMatchObject({ start: "tactical", problems: [] });
    expect(rows?.improvements?.block).toBe(improvements[2]);
  });

  it("[AON-013] gives gear neither a starting grade nor an improvement table", () => {
    for (const lines of [
      ["Glowbox, tactical|1|2|L|1"],
      ["Glowbox, tactical|1|2|L|1", "Glowbox, elite|1|2|L|1"],
    ]) {
      const rows = find("Glowbox", [gear(...lines)]);
      expect(rows?.rows).toHaveLength(lines.length);
      expect(rows).not.toHaveProperty("start");
      expect(rows).not.toHaveProperty("improvements");
      expect(problemsOf(rows)).toEqual([]);
    }
  });

  it("[AON-013] says nothing about an item that prints its grades and has no row", () => {
    const item = itemOf("Glowbox", ["Type tactical; Level 5; Price 1 credit"]);
    expect(find(item, [gear("Hoverpan|1|2|L|1")])).toBeUndefined();
  });
});
