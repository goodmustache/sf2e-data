// SPDX-License-Identifier: Apache-2.0
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  errataFor,
  loadItem,
  refContext,
  traitsOf,
} from "../../aon-check/item.ts";
import type { BookItem, Heading } from "../../aon-check/types.ts";
import { loadConfig } from "../../extract/config.ts";
import { GLYPHS } from "../../extract/glyphs.ts";
import type { Block } from "../../extract/types.ts";
import { block } from "../extract/helpers-corpus.ts";
import { HOSTILE_NAME, tempTree } from "../helpers.ts";

vi.mock("../../aon-check/normalize.ts", () => ({
  normalizeLabel: (s: string): string =>
    s.replace(/\s+/g, " ").trim().toLowerCase(),
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: vi.fn<typeof fs.readFileSync>(fs.readFileSync),
  };
});

/** The reads of a corpus's files since the mock was last cleared. */
const readsOf = (corpus: string): string[] =>
  vi
    .mocked(readFileSync)
    .mock.calls.map(([path]) => String(path))
    .filter((path) => path.startsWith(corpus))
    .map((path) => path.slice(corpus.length + 1))
    .sort();

type Row = Partial<Block> & { kind: Block["kind"] };

/** The blocks of one entry, with ids numbered by kind as the corpus does. */
function entry(id: string, name: string, rows: Row[]): Block[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const n = (seen.get(row.kind) ?? 0) + 1;
    seen.set(row.kind, n);
    return block({
      headings: ["Chapter", name],
      ...row,
      id: `${id}#${row.kind}-${n}`,
      entry: id,
    });
  });
}

const jsonl = (rows: unknown[]): string =>
  rows.map((r) => `${JSON.stringify(r)}\n`).join("");

const corpusOf = (
  books: Record<string, Block[]>,
  errata: unknown[] = [],
): string =>
  tempTree({
    "errata.jsonl": jsonl(errata),
    ...Object.fromEntries(
      Object.entries(books).map(([book, blocks]) => [
        `${book}/blocks.jsonl`,
        jsonl(blocks),
      ]),
    ),
  });

/** The parsed heading of an entry whose only block prints `text`. */
function headingOf(text: string, name = "Glow Mite"): Heading | undefined {
  const corpus = corpusOf({
    "test-book": entry("test-book/x", name, [{ kind: "heading", text }]),
  });
  return loadItem(corpus, "test-book/x").blocks[0]?.heading;
}

describe("loadItem on an entry", () => {
  it("[AON-001] reads the entry's blocks in printed order, with name and book", () => {
    const corpus = corpusOf({
      "test-book": [
        ...entry("test-book/other", "Other", [
          { kind: "rules", text: "Not this one." },
        ]),
        ...entry("test-book/glow-mite", "Glow Mite", [
          { kind: "heading", text: "GLOW MITE [two-actions] SPELL 8" },
          { kind: "rules", text: "A mite circles you." },
          {
            kind: "table",
            cells: [
              ["Roll", "Light"],
              ["1", "Dim"],
            ],
          },
        ]),
      ],
    });
    const item = loadItem(corpus, "test-book/glow-mite");
    expect(item).toMatchObject({
      id: "test-book/glow-mite",
      book: "test-book",
      bookTitle: "Test Book",
      name: "Glow Mite",
      entryType: "SPELL",
      level: "8",
      actions: "two-actions",
      byBlock: false,
      children: [],
    });
    expect(item.blocks.map((b) => b.text)).toEqual([
      "GLOW MITE [two-actions] SPELL 8",
      "A mite circles you.",
      "Roll | Light\n1 | Dim",
    ]);
    expect(item.blocks[0]?.heading?.depth).toBe(2);
  });

  it("[AON-001] refuses an id that the corpus lacks, and escapes it", () => {
    const corpus = corpusOf({
      "test-book": entry("test-book/a", "A", [{ kind: "rules", text: "x" }]),
    });
    for (const id of [
      "test-book/b",
      "test-book",
      "no-book/a",
      "../test-book/a",
      "",
      "test-book/a#rules-9",
    ])
      expect(() => loadItem(corpus, id)).toThrow(/isn't in the corpus/);
    let message = "";
    try {
      loadItem(corpus, HOSTILE_NAME);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(String.raw`x\n::error::pwn`);
    expect(() => loadItem(corpus, "a\u009bb")).toThrow("a\\u009bb");
    expect(message).not.toContain("\n");
  });

  it("[AON-001] refuses an entry without a printed name, which no page could be told from", () => {
    const corpus = corpusOf({
      "test-book": entry("test-book/untitled", "", [
        { kind: "heading", text: "[one-action]" },
      ]),
    });
    expect(() => loadItem(corpus, "test-book/untitled")).toThrow(/no name/);
  });

  it("[AON-009] reads a corpus rebuilt since the last call", () => {
    const row = (text: string): string =>
      jsonl(entry("test-book/a", "A", [{ kind: "rules", text }]));
    const corpus = tempTree({ "test-book/blocks.jsonl": row("Old one.") });
    expect(loadItem(corpus, "test-book/a").blocks[0]?.text).toBe("Old one.");
    const file = join(corpus, "test-book/blocks.jsonl");
    writeFileSync(`${file}.new`, row("New one."));
    renameSync(`${file}.new`, file);
    expect(loadItem(corpus, "test-book/a").blocks[0]?.text).toBe("New one.");
  });

  it.each([
    ["Glow Mite (Heritage)", "Glow Mite"],
    ["Glow Mite (Rare)", "Glow Mite"],
    ["Glow Mite (Large)", "Glow Mite (Large)"],
    ["Glow Mite Background", "Glow Mite Background"],
  ])("[AON-005] names the entry %s as %s", (title, name) => {
    const corpus = corpusOf({
      "test-book": entry("test-book/x", title, [{ kind: "rules", text: "x" }]),
    });
    expect(loadItem(corpus, "test-book/x").name).toBe(name);
  });

  it("[AON-005] leaves a type printed without a level out of the entry's name", () => {
    const corpus = corpusOf({
      "test-book": entry("test-book/x", "Glow Mite Cantrip", [
        { kind: "heading", text: "GLOW MITE [two-actions] CANTRIP" },
      ]),
    });
    expect(loadItem(corpus, "test-book/x")).toMatchObject({
      name: "Glow Mite",
      entryType: "CANTRIP",
    });
  });

  it("[AON-001] reads each file of the corpus once for any number of items", () => {
    const corpus = corpusOf({
      "test-book": [
        ...entry("test-book/x", "Shells", [{ kind: "rules", text: "x" }]),
        ...entry("test-book/y", "Mites", [{ kind: "rules", text: "y" }]),
      ],
      "other-book": entry("other-book/z", "Moths", [
        { kind: "rules", text: "z" },
      ]),
    });
    vi.mocked(readFileSync).mockClear();
    for (const id of ["test-book/x", "test-book/y", "other-book/z"]) {
      errataFor(corpus, loadItem(corpus, id));
      refContext(corpus);
    }
    expect(refContext(corpus)).toBe(refContext(corpus));
    expect(readsOf(corpus)).toEqual([
      "errata.jsonl",
      "other-book/blocks.jsonl",
      "test-book/blocks.jsonl",
    ]);
  });

  it("[AON-005] leaves an icon out of the entry's name", () => {
    const corpus = corpusOf({
      "test-book": entry("test-book/mite-snap", "Mite Snap [Reaction]", [
        { kind: "heading", text: "MITE SNAP [reaction]" },
      ]),
    });
    expect(loadItem(corpus, "test-book/mite-snap").name).toBe("Mite Snap");
  });

  it("[AON-007] reads type, level and actions from the text, not the block's fields", () => {
    const corpus = corpusOf({
      "test-book": entry("test-book/x", "Glow Mite", [
        {
          kind: "heading",
          text: "GLOW MITE",
          entryType: "CREATURE",
          level: "4",
          actions: ["reaction"],
        },
        {
          kind: "heading",
          text: "GLOW MITE CREATURE 5",
          entryType: "CREATURE",
          level: "4",
        },
      ]),
    });
    const item = loadItem(corpus, "test-book/x");
    expect(item.blocks.map((b) => b.heading)).toEqual([
      { name: "GLOW MITE", actions: "", depth: 2 },
      {
        name: "GLOW MITE",
        type: "CREATURE",
        level: "5",
        actions: "",
        depth: 2,
      },
    ]);
    expect(item).toMatchObject({ entryType: "CREATURE", level: "5" });
  });
});

describe("headings", () => {
  const NONE = { actions: "", depth: 2 };
  it.each<[string, Partial<Heading>]>([
    ["GLOW MITE CREATURE -1", { type: "CREATURE", level: "-1" }],
    ["GLOW MITE CREATURE –1", { type: "CREATURE", level: "-1" }],
    ["GLOW MITE ITEM 2+", { type: "ITEM", level: "2+" }],
    ["GLOW MITE 3RD", { level: "3" }],
    [
      "GLOW MITE [two-actions] CANTRIP",
      { type: "CANTRIP", actions: "two-actions" },
    ],
    [
      "GLOW MITE [one-action]OR [two-actions] FEAT 1",
      { type: "FEAT", level: "1", actions: "one-action or two-actions" },
    ],
    [
      "GLOW MITE [one-action] TO [three-actions] SPELL 1",
      { type: "SPELL", level: "1", actions: "one-action to three-actions" },
    ],
    [
      "GLOW MITE [one-action] [two-actions] SPELL 1",
      { type: "SPELL", level: "1", actions: "one-action two-actions" },
    ],
    [
      "GLOW MITE [reaction]FEAT 4",
      { type: "FEAT", level: "4", actions: "reaction" },
    ],
    ["GLOW MITE [reaction]", { actions: "reaction" }],
    ["[reaction] GLOW MITE", { actions: "reaction" }],
    ["GLOW MITE (RARE)", { rest: "(RARE)" }],
    ["GLOW MITE (HERITAGE)", { rest: "(HERITAGE)" }],
    [
      "GLOW MITE (RARE) (HERITAGE)",
      { name: "GLOW MITE (RARE)", rest: "(HERITAGE)" },
    ],
    ["GLOW MITE (RARE) ITEM 3", { type: "ITEM", level: "3", rest: "(RARE)" }],
  ])("[AON-007] reads %s by its parts", (text, parts) => {
    expect(headingOf(text)).toEqual({ ...NONE, name: "GLOW MITE", ...parts });
  });

  it.each(GLYPHS)("[AON-007] reads the icon [%s]", (glyph) => {
    expect(headingOf(`GLOW MITE [${glyph}] SPELL 1`)).toEqual({
      name: "GLOW MITE",
      type: "SPELL",
      level: "1",
      actions: glyph,
      depth: 2,
    });
  });

  it.each([
    "LEARN A SPELL",
    "GLOW MITE 17",
    "1ST LEVEL",
    "GLOW MITE BACKGROUND",
    "GLOW MITE (LARGE)",
    "GLOW MITE FEATS",
  ])("[AON-007] reads %s as a name only", (text) => {
    expect(headingOf(text)).toEqual({ ...NONE, name: text });
  });

  it("[AON-007] keeps a number at the end of a name apart from the level", () => {
    expect(headingOf("GLOW MITE 17 CREATURE 2")).toEqual({
      ...NONE,
      name: "GLOW MITE 17",
      type: "CREATURE",
      level: "2",
    });
  });

  it("[AON-009] marks a heading or caption that is only the entry's name", () => {
    const rows: [Row, boolean][] = [
      [{ kind: "heading", text: "GLOW MITE" }, true],
      [{ kind: "caption", text: "Glow  Mite" }, true],
      [{ kind: "heading", text: "GLOW MITE [reaction]" }, false],
      [{ kind: "heading", text: "GLOW MITE CREATURE 2" }, false],
      [{ kind: "heading", text: "GLOW MITE (RARE)" }, false],
      [{ kind: "heading", text: "GLOW" }, false],
      [{ kind: "rules", text: "Glow Mite" }, false],
    ];
    const corpus = corpusOf({
      "test-book": entry(
        "test-book/x",
        "Glow Mite",
        rows.map(([r]) => r),
      ),
    });
    expect(
      loadItem(corpus, "test-book/x").blocks.map((b) => b.plain === true),
    ).toEqual(rows.map(([, plain]) => plain));
  });
});

describe("loadItem on a block", () => {
  const corpus = (): string =>
    corpusOf({
      "test-book": [
        ...entry("test-book/shells", "Shells", [
          { kind: "heading", text: "SHELLS" },
          { kind: "rules", text: "Pick a shell." },
          { kind: "list", text: "• Copper Shell: It hums." },
          { kind: "rules", text: "It hums in two ways: high and low." },
          { kind: "rules", text: "Shell of the Moth: It flutters." },
          { kind: "heading", text: "CARE" },
          { kind: "rules", text: "Wipe it." },
          { kind: "rules", text: "Last Shell: It ends." },
        ]),
        ...entry("test-book/next", "Next", [
          { kind: "rules", text: "Another entry." },
        ]),
      ],
    });

  it("[AON-001] takes the name before the colon and the paragraphs up to the next name", () => {
    const item = loadItem(corpus(), "test-book/shells#list-1");
    expect(item).toMatchObject({
      id: "test-book/shells#list-1",
      name: "Copper Shell",
      actions: "",
      byBlock: true,
      children: [],
    });
    expect(item.blocks.map((b) => b.text)).toEqual([
      "• Copper Shell: It hums.",
      "It hums in two ways: high and low.",
    ]);
  });

  it("[AON-001] ends at a heading and at the end of the entry", () => {
    const at = (id: string): string[] =>
      loadItem(corpus(), id).blocks.map((b) => b.text);
    expect(at("test-book/shells#rules-3")).toEqual([
      "Shell of the Moth: It flutters.",
    ]);
    expect(at("test-book/shells#rules-5")).toEqual(["Last Shell: It ends."]);
  });

  it("[AON-001] takes a table into the paragraph, and no name from a heading", () => {
    const cells = [["Roll", "Light"]];
    const mixed = corpusOf({
      "test-book": entry("test-book/x", "X", [
        { kind: "heading", text: "Care: Shells" },
        { kind: "rules", text: "Tin Shell: Roll for it." },
        { kind: "table", cells },
      ]),
    });
    expect(
      loadItem(mixed, "test-book/x#rules-1").blocks.map((b) => b.text),
    ).toEqual(["Tin Shell: Roll for it.", "Roll | Light"]);
    expect(() => loadItem(mixed, "test-book/x#heading-1")).toThrow(/"Name:"/);
  });

  it("[AON-001] refuses a block that prints no name", () => {
    for (const id of ["heading-1", "rules-1", "rules-2"])
      expect(() => loadItem(corpus(), `test-book/shells#${id}`)).toThrow(
        /"Name:"/,
      );
  });
});

describe("children", () => {
  const one = (id: string, name: string): Block[] =>
    entry(id, name, [{ kind: "rules", text: "x" }]);

  it("[AON-005] are the entries below the item in the path, by name", () => {
    const corpus = corpusOf({
      "test-book": [
        ...one("test-book/moth@p4", "Moth"),
        ...one("test-book/moth/wing@p4", "Wing (Rare)"),
        ...one("test-book/moth/wing/tip@p5-2", "Tip"),
        ...one("test-book/mothball", "Mothball"),
      ],
    });
    const wing = { id: "test-book/moth/wing@p4", name: "Wing" };
    const tip = { id: "test-book/moth/wing/tip@p5-2", name: "Tip" };
    expect(loadItem(corpus, "test-book/moth@p4").children).toEqual([wing, tip]);
    expect(loadItem(corpus, wing.id).children).toEqual([tip]);
  });

  it("[AON-005] have names without a type printed without a level", () => {
    const corpus = corpusOf({
      "test-book": [
        ...one("test-book/moth", "Moth"),
        ...entry("test-book/moth/snap", "Snap Cantrip", [
          { kind: "heading", text: "SNAP [two-actions] CANTRIP" },
        ]),
      ],
    });
    expect(loadItem(corpus, "test-book/moth").children).toEqual([
      { id: "test-book/moth/snap", name: "Snap" },
    ]);
  });

  it("[AON-005] belong to the entry whose path has no suffix, when there is one", () => {
    const corpus = corpusOf({
      "test-book": [
        ...one("test-book/moth", "Moth"),
        ...one("test-book/moth@p9", "Moth"),
        ...one("test-book/moth/wing@p4", "Wing"),
      ],
    });
    expect(loadItem(corpus, "test-book/moth").children).toHaveLength(1);
    expect(loadItem(corpus, "test-book/moth@p9").children).toEqual([]);
  });
});

describe("traits", () => {
  const known = new Set(["GLOW", "SLOW GLOW", "SLOW", "MOTH", "HOLO MOTH"]);

  it("[AON-007] splits a line into known traits of one or more words", () => {
    expect(traitsOf("GLOW HOLO  MOTH", known)).toEqual(["GLOW", "HOLO MOTH"]);
    expect(traitsOf("Moth", known)).toEqual(["Moth"]);
    const overlapping = new Set(["GLOW", "GLOW HOLO", "HOLO MOTH"]);
    expect(traitsOf("GLOW HOLO MOTH", overlapping)).toEqual([
      "GLOW",
      "HOLO MOTH",
    ]);
  });

  it("[AON-007] stays unset with an unknown word, a value, two splits or no text", () => {
    for (const line of ["GLOW HUM", "GLOW +1", "SLOW GLOW MOTH", ""])
      expect(traitsOf(line, known)).toBeUndefined();
  });

  it("[AON-007] reads each line's own text, not the entry's joined traits", () => {
    const corpus = corpusOf({
      "test-book": entry("test-book/x", "Glow Mite", [
        { kind: "trait-line", text: "GLOW", traits: ["GLOW", "MOTH"] },
        { kind: "trait-line", text: "GLOW HUM", traits: ["GLOW", "MOTH"] },
        { kind: "rules", text: "GLOW", traits: ["GLOW", "MOTH"] },
      ]),
      "other-book": entry("other-book/y", "Y", [
        { kind: "trait-line", text: "ECHO", traits: ["ECHO"] },
      ]),
    });
    expect(loadItem(corpus, "test-book/x").blocks.map((b) => b.traits)).toEqual(
      [["GLOW"], undefined, undefined],
    );
  });

  it("[AON-007] takes its vocabulary from every book", () => {
    const corpus = corpusOf({
      "test-book": entry("test-book/x", "Glow Mite", [
        { kind: "trait-line", text: "ECHO" },
      ]),
      "other-book": entry("other-book/y", "Y", [
        { kind: "trait-line", text: "ECHO", traits: ["ECHO"] },
      ]),
    });
    expect(loadItem(corpus, "test-book/x").blocks[0]?.traits).toEqual(["ECHO"]);
  });

  it("[AON-007] reads a table whose filled cells are all traits as a trait line", () => {
    const traits = ["GLOW", "MOTH"];
    const corpus = corpusOf({
      "test-book": entry("test-book/x", "Glow Mite", [
        {
          kind: "table",
          traits,
          cells: [
            ["GLOW", " "],
            ["", "MOTH"],
          ],
        },
        { kind: "table", traits, cells: [["GLOW", "2"]] },
        { kind: "table", traits, cells: [["", ""]] },
      ]),
    });
    expect(loadItem(corpus, "test-book/x").blocks.map((b) => b.traits)).toEqual(
      [traits, undefined, undefined],
    );
  });
});

describe("refContext", () => {
  it("[AON-008] holds the book titles and every printed level, normalized", () => {
    const context = refContext(
      corpusOf({
        "test-book": entry("test-book/x", "Glow Mite (Rare)", [
          { kind: "rules", text: "x" },
        ]),
      }),
    );
    expect(context.titles).toEqual(
      loadConfig().books.map((b) => b.title.toLowerCase()),
    );
    expect([...context.headings].sort()).toEqual([
      "chapter",
      "glow mite",
      "glow mite (rare)",
    ]);
  });
});

describe("errataFor", () => {
  const link = (errata: string, target: string, fuzzy: boolean): unknown => ({
    errata,
    target,
    primary: true,
    fuzzy,
  });
  const books = {
    "test-book": entry("test-book/x", "Shells", [
      { kind: "rules", text: "Copper Shell: It hums." },
    ]),
  };

  it("[AON-009] finds the links to any block of the entry, once each", () => {
    const corpus = corpusOf(books, [
      link("e#1", "test-book/x#heading-1", false),
      link("e#2", "test-book/x#heading-1", true),
      link("e#2", "test-book/x#rules-1", false),
      link("e#3", "test-book/x@p4#heading-1", false),
      link("e#4", "test-book/x/y#heading-1", false),
      link("e#5", "test-book/x#rules-1", true),
    ]);
    const expected = [
      { id: "e#1", fuzzy: false },
      { id: "e#2", fuzzy: false },
      { id: "e#5", fuzzy: true },
    ];
    for (const id of ["test-book/x", "test-book/x#rules-1"])
      expect(errataFor(corpus, loadItem(corpus, id))).toEqual(expected);
  });

  it("[AON-009] reads links rebuilt since the last call", () => {
    const corpus = corpusOf(books, [link("e#1", "test-book/x#rules-1", false)]);
    const item = loadItem(corpus, "test-book/x");
    expect(errataFor(corpus, item)).toEqual([{ id: "e#1", fuzzy: false }]);
    const file = join(corpus, "errata.jsonl");
    writeFileSync(
      `${file}.new`,
      jsonl([link("e#2", "test-book/x#rules-1", false)]),
    );
    renameSync(`${file}.new`, file);
    expect(errataFor(corpus, item)).toEqual([{ id: "e#2", fuzzy: false }]);
  });

  it("[AON-009] refuses a corpus without its links, rather than find none", () => {
    const corpus = tempTree({
      "test-book/blocks.jsonl": jsonl(books["test-book"]),
    });
    const item = loadItem(corpus, "test-book/x");
    expect(() => errataFor(corpus, item)).toThrow(/errata\.jsonl/);
  });

  it("[AON-012] finds the links to the item's row, and none to the table or its other rows", () => {
    const table = (...cells: string[]): Row => ({
      kind: "table",
      cells: [
        ["Item", "Level", "Price", "Bulk"],
        ...cells.map((c) => c.split("|")),
      ],
    });
    const corpus = corpusOf(
      {
        "test-book": [
          ...entry("test-book/gear", "Gear", [
            table("Glowbox, elite*|1|2|L", "Moth|1|2|L", "* It hums.|||"),
          ]),
          ...entry("test-book/glowbox", "Glowbox", [
            { kind: "rules", text: "It glows." },
          ]),
        ],
      },
      [
        link("e#1", "test-book/gear#table-1", false),
        {
          ...(link("e#2", "test-book/gear#table-1", false) as object),
          row: "Moth",
        },
        ...["e#3", "e#4"].map((id) => ({
          ...(link(id, "test-book/gear#table-1", true) as object),
          row: "Glowbox, elite*",
        })),
        link("e#4", "test-book/glowbox#rules-1", false),
        {
          ...(link("e#5", "test-book/glowbox#rules-1", false) as object),
          row: "Moth",
        },
      ],
    );
    const item = loadItem(corpus, "test-book/glowbox");
    expect(errataFor(corpus, item)).toEqual([
      { id: "e#4", fuzzy: false },
      { id: "e#5", fuzzy: false },
      { id: "e#3", fuzzy: true },
    ]);
  });

  it("[AON-009] finds a link to one row of the entry's own table", () => {
    const corpus = corpusOf(
      {
        "test-book": entry("test-book/diver", "Diver", [
          { kind: "rules", text: "It dives." },
          {
            kind: "table",
            cells: [
              ["Level", "Depth"],
              ["2", "10"],
            ],
          },
        ]),
      },
      [
        {
          ...(link("e#1", "test-book/diver#table-1", false) as object),
          row: "2",
        },
        link("e#2", "test-book/diver#rules-1", false),
      ],
    );
    const errata = [
      { id: "e#1", fuzzy: false },
      { id: "e#2", fuzzy: false },
    ];
    expect(errataFor(corpus, loadItem(corpus, "test-book/diver"))).toEqual(
      errata,
    );
  });

  it("[AON-012] finds the links to an equal row in another table", () => {
    const table: Row = {
      kind: "table",
      cells: [
        ["Item", "Level", "Price", "Bulk"],
        ["Glowbox", "1", "2", "L"],
      ],
    };
    const corpus = corpusOf(
      {
        "test-book": [
          ...entry("test-book/gear", "Gear", [table, table]),
          ...entry("test-book/glowbox", "Glowbox", [
            { kind: "rules", text: "It glows." },
          ]),
        ],
      },
      ["1", "2"].map((n) => ({
        ...(link(`e#${n}`, `test-book/gear#table-${n}`, false) as object),
        row: "Glowbox",
      })),
    );
    expect(errataFor(corpus, loadItem(corpus, "test-book/glowbox"))).toEqual([
      { id: "e#1", fuzzy: false },
      { id: "e#2", fuzzy: false },
    ]);
  });
});

describe("loadItem on an item with a row in a shared table", () => {
  const shared = entry("test-book/gear", "Gear", [
    {
      kind: "table",
      cells: [
        ["Armor (Commercial)", "Item Level", "Price", "Bulk", "Armor Traits"],
        ["Light Armor", "", "", "", ""],
        ["Glowsuit", "0", "2", "L", "Agile"],
      ],
    },
  ]);
  const improved = entry("player-core/armor", "Armor Improvements", [
    {
      kind: "table",
      cells: [
        ["Grade", "Level", "Traits"],
        ["Commercial", "0", "—"],
        ["Tactical", "5", "—"],
        ["Advanced", "8", "Resilient +1"],
        ["Superior", "11", "Resilient +1"],
        ["Elite", "14", "Resilient +2"],
        ["Ultimate", "18", "Resilient +2"],
        ["Paragon", "20", "Resilient +3"],
      ],
    },
  ]);
  const load = (text: string, id = ""): BookItem =>
    loadItem(
      corpusOf({
        "test-book": [
          ...entry("test-book/glowsuit", id === "" ? "Glowsuit" : "Suits", [
            { kind: "heading", text },
            { kind: "rules", text: "Glowsuit: It glows." },
          ]),
          ...shared,
        ],
        "player-core": improved,
      }),
      `test-book/glowsuit${id}`,
    );

  it.each([
    ["an entry", "GLOWSUIT", ""],
    ["a block id", "SUITS", "#rules-1"],
  ])(
    "[AON-011] finds the row for %s, with Player Core's table",
    (_, text, id) => {
      const { rows, blocks } = load(text, id);
      expect(rows).toMatchObject({
        family: "armor",
        start: "commercial",
        improvements: { block: { id: "player-core/armor#table-1" } },
        rows: [{ cell: "Glowsuit", category: "Light", problems: [] }],
        problems: [],
      });
      expect(blocks.some(({ block: b }) => b.kind === "table")).toBe(false);
    },
  );

  it("[AON-011] gives no rows to a feat, nor to a paragraph of one", () => {
    expect(load("GLOWSUIT FEAT 1")).not.toHaveProperty("rows");
    expect(load("SUITS FEAT 1", "#rules-1")).not.toHaveProperty("rows");
  });
});
