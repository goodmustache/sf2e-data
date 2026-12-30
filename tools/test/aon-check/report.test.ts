// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../../../scripts/cli.mjs";
import { checkPairs } from "../../aon-check/check.ts";
import { loadItem } from "../../aon-check/item.ts";
import {
  blockStates,
  CLOSING,
  details,
  sourceStates,
  staleBlocks,
  summary,
  writeDifferences,
  writeResults,
} from "../../aon-check/report.ts";
import type * as ItemModule from "../../aon-check/item.ts";
import type {
  BlockResult,
  ItemResult,
  ItemRows,
} from "../../aon-check/types.ts";
import type { BlockKind } from "../../extract/types.ts";
import { block } from "../extract/helpers-corpus.ts";
import { HOSTILE_NAME, tempTree } from "../helpers.ts";

/** The rows that `loadItem` gives an item of an invented corpus, by id. */
const rowsOf = vi.hoisted(() => new Map<string, ItemRows>());
vi.mock("../../aon-check/item.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof ItemModule>();
  return {
    ...actual,
    loadItem: (corpus: string, id: string) => {
      const loaded = actual.loadItem(corpus, id);
      const rows = rowsOf.get(id);
      return rows === undefined ? loaded : { ...loaded, rows };
    },
  };
});
beforeEach(() => {
  rowsOf.clear();
});

const NO_ERRATUM = "No linked erratum doesn't mean there is none.";

const item = (
  id: string,
  results: Omit<BlockResult, "item">[],
  over: Partial<ItemResult> = {},
): ItemResult => ({
  id,
  confirmed: results.every((r) => r.result.startsWith("match")),
  results: results.map((r) => ({ item: id, ...r })),
  notes: [],
  clarifications: [],
  blocks: Object.fromEntries(
    results.flatMap((r) =>
      r.block === undefined ? [] : [[r.block, `rules ${r.textSha ?? ""}`]],
    ),
  ),
  ...over,
});

const moth = item(
  "test-book/moth",
  [
    {
      block: "test-book/moth#rules-1",
      textSha: "s1",
      class: "orc",
      result: "match",
    },
    {
      block: "test-book/moth#rules-2",
      textSha: "s2",
      class: "reserved",
      result: "differs",
      mark: "moved",
      note: "closest under Wing",
      book: "The moth hums twice.",
      aon: "The moth hums thrice.",
      url: "https://example.test/moth",
      reserved: ["Zorb"],
      errata: ["errata-doc#errata-item-1"],
    },
    { result: "aon-only", aon: "Extra page words." },
  ],
  { notes: ["Wing is its own entry"], clarifications: ["A boxed remark."] },
);
const wing = item("test-book/wing", [
  {
    block: "test-book/wing#rules-1",
    textSha: "w1",
    class: "orc",
    result: "match-ref",
    refs: ["(page 12)"],
  },
]);

const store = (): { root: string } => ({ root: join(tempTree({}), "aon") });
const stored = (root: string, book = "test-book"): ItemResult[] =>
  readFileSync(join(root, "results", `${book}.jsonl`), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as ItemResult);
const differences = (root: string): string =>
  readFileSync(join(root, "differences.md"), "utf8");

describe("writeResults", () => {
  it("[AON-003] keeps one line per item, notes and clarifications included", () => {
    const s = store();
    writeResults(s, "test-book", [moth, wing]);
    expect(stored(s.root)).toEqual([moth, wing]);
  });

  it("[AON-003] replaces everything stored for a checked item and keeps the others", () => {
    const s = store();
    writeResults(s, "test-book", [moth, wing]);
    const again = item(moth.id, [{ result: "no-page", note: "HTTP 404" }]);
    writeResults(s, "test-book", [again]);
    const kept = stored(s.root);
    expect(kept).toHaveLength(2);
    expect(kept).toContainEqual(again);
    expect(kept).toContainEqual(wing);
  });

  it("[AON-003] replaces each file by a renamed one, leaving no temporary file behind", () => {
    const s = store();
    const write = (): number[] => {
      writeResults(s, "test-book", [moth]);
      writeDifferences(s);
      return ["results/test-book.jsonl", "differences.md"].map(
        (f) => statSync(join(s.root, f)).ino,
      );
    };
    const [results, md] = write();
    const [newResults, newMd] = write();
    expect(newResults).not.toBe(results);
    expect(newMd).not.toBe(md);
    expect(readdirSync(join(s.root, "results"))).toEqual(["test-book.jsonl"]);
    expect(readdirSync(s.root).sort()).toEqual(["differences.md", "results"]);
  });

  it("[AON-003] keeps the stored file when it can't be read, and names it", () => {
    const root = tempTree({ "results/test-book.jsonl": "{broken\n" });
    expect(() => writeResults({ root }, "test-book", [moth])).toThrow(
      /results\/test-book\.jsonl/,
    );
    expect(readFileSync(join(root, "results/test-book.jsonl"), "utf8")).toBe(
      "{broken\n",
    );
  });

  it("[AON-003] refuses a book that isn't a plain folder name", () => {
    const s = store();
    for (const book of ["../x", "a/b", "", "..", HOSTILE_NAME])
      expect(() => writeResults(s, book, [moth])).toThrow(/book/);
  });
});

/** `[id, textSha, text, kind]` of a block. */
type Row = [string, string, string?, BlockKind?];
/** A corpus of one book. */
const corpusOf = (rows: Row[]): string =>
  tempTree({
    "test-book/blocks.jsonl": rows
      .map(([id, textSha, text = "It hums.", kind = "rules"]) =>
        JSON.stringify(
          block({
            id,
            entry: id.split("#")[0]!,
            headings: ["Moth"],
            kind,
            text,
            textSha,
          }),
        ),
      )
      .join("\n"),
  });

describe("blockStates", () => {
  it("[AON-009] gives the kind and textSha of each block, in printed order", () => {
    const corpus = corpusOf([
      ["test-book/moth#rules-2", "b"],
      ["test-book/moth#rules-1", "a", "It rings.", "caption"],
    ]);
    expect(
      Object.entries(blockStates(loadItem(corpus, "test-book/moth"))),
    ).toEqual([
      ["test-book/moth#rules-2", "rules b"],
      ["test-book/moth#rules-1", "caption a"],
    ]);
  });
});

describe("staleBlocks", () => {
  const moth1: Row = ["test-book/moth#rules-1", "s1"];
  const moth2: Row = ["test-book/moth#rules-2", "s2"];
  const wing1: Row = ["test-book/wing#rules-1", "w1"];
  const wing2: Row = ["test-book/wing#rules-2", "w2"];
  const gone = (id: string): string =>
    `${id} (gone from the corpus; its line in results/test-book.jsonl can be deleted)`;
  const check = (items: ItemResult[], rows: Row[]): string[] => {
    const s = store();
    writeResults(s, "test-book", items);
    return staleBlocks(s, corpusOf(rows), "test-book");
  };
  /** The entry as checked against `rows`. */
  const checked = (id: string, rows: Row[]): ItemResult =>
    item(id, [], { blocks: blockStates(loadItem(corpusOf(rows), id)) });

  it("[AON-009] is empty while the corpus holds the checked blocks", () => {
    expect(staleBlocks(store(), corpusOf([moth1]), "test-book")).toEqual([]);
    expect(check([moth, wing], [moth1, moth2, wing1])).toEqual([]);
  });

  it("[AON-009] leaves out the entries that are fresh", () => {
    const s = store();
    writeResults(s, "test-book", [moth, wing]);
    const now = corpusOf([["test-book/moth#rules-1", "s9"], moth2]);
    expect(
      staleBlocks(s, now, "test-book", new Set(["test-book/wing"])),
    ).toEqual(["test-book/moth#rules-1"]);
  });

  it("[AON-009] names a block whose text changed, with or without a result", () => {
    const now: Row[] = [moth1, moth2, ["test-book/wing#rules-1", "w2"]];
    const quiet = checked("test-book/wing", [wing1]);
    for (const w of [wing, quiet])
      expect(check([moth, w], now)).toEqual(["test-book/wing#rules-1"]);
  });

  it("[AON-009] names a block whose kind changed", () => {
    expect(
      check([wing], [["test-book/wing#rules-1", "w1", "It hums.", "caption"]]),
    ).toEqual(["test-book/wing#rules-1"]);
  });

  it("[AON-009] names the blocks whose order changed", () => {
    const wing3: Row = ["test-book/wing#rules-3", "w3"];
    const before = checked("test-book/wing", [wing1, wing2, wing3]);
    expect(check([before], [wing1, wing3, wing2])).toEqual([
      "test-book/wing#rules-2",
      "test-book/wing#rules-3",
    ]);
    expect(check([before], [wing2, wing1])).toEqual([
      "test-book/wing#rules-3",
      "test-book/wing#rules-1",
      "test-book/wing#rules-2",
    ]);
  });

  it("[AON-009] names a block added to the entry or removed from it", () => {
    expect(check([moth, wing], [moth1, moth2, wing1, wing2])).toEqual([
      "test-book/wing#rules-2",
    ]);
    expect(check([moth, wing], [moth1, wing1])).toEqual([
      "test-book/moth#rules-2",
    ]);
    const quiet = checked("test-book/wing", [wing1, wing2]);
    expect(check([quiet], [wing1])).toEqual(["test-book/wing#rules-2"]);
  });

  it("[AON-009] lists an entry that is gone under its own id, and says that its line can go", () => {
    expect(check([moth, wing], [wing1])).toEqual([gone("test-book/moth")]);
    const s = store();
    writeResults(s, "test-book", [moth, wing]);
    expect(staleBlocks(s, tempTree({}), "test-book")).toEqual([
      gone("test-book/moth"),
      gone("test-book/wing"),
    ]);
  });

  describe("with a run-in paragraph", () => {
    const entry = "test-book/x";
    const intro: Row = ["test-book/x#rules-1", "i", "It glows."];
    const shell: Row = ["test-book/x#rules-2", "a", "Copper Shell: It hums."];
    const tin: Row = ["test-book/x#rules-3", "b", "Tin Shell: It rings."];
    const before = [intro, shell];

    it("[AON-009] leaves it alone when only its entry's other blocks changed", () => {
      const items = [checked(entry, before), checked(shell[0], before)];
      const now: Row[] = [[intro[0], "i2", intro[2]], shell, tin];
      expect(check(items, now)).toEqual([intro[0], tin[0]]);
      expect(check(items.slice(1), now)).toEqual([]);
    });

    it("[AON-009] names it when its own blocks changed", () => {
      expect(
        check(
          [checked(shell[0], before)],
          [intro, shell, [tin[0], "b", "It glows too."]],
        ),
      ).toEqual([tin[0], shell[0]]);
    });

    it("[AON-009] leaves its entry alone when the paragraph's id is gone", () => {
      const now: Row[] = [intro, tin];
      const items = [checked(entry, now), checked(shell[0], before)];
      expect(check(items, now)).toEqual([gone(shell[0])]);
    });
  });

  it("[AON-009] says that an id which no longer names an item can't be checked, and that its line can go", () => {
    const uncheckable = (id: string): string =>
      `${id} (can no longer be checked under this id; its line in results/test-book.jsonl can be deleted)`;
    const run = item("test-book/wing#rules-1", []);
    const stale = check([run], [wing1]);
    expect(stale).toEqual([uncheckable(run.id)]);
    expect(summary([], stale)[0]).toBe(
      `stale, no longer confirmed: ${uncheckable(run.id)}`,
    );
    const s = store();
    writeResults(s, "test-book", [wing]);
    const nameless = block({
      id: wing1[0],
      entry: wing.id,
      kind: "rules",
      headings: [],
    });
    const corpus = tempTree({
      "test-book/blocks.jsonl": JSON.stringify(nameless),
    });
    expect(staleBlocks(s, corpus, "test-book")).toEqual([uncheckable(wing.id)]);
  });

  it("[AON-009] tells nobody to delete a line because the corpus can't be read", () => {
    const s = store();
    writeResults(s, "test-book", [wing]);
    const corpus = tempTree({ "test-book/blocks.jsonl": "{broken\n" });
    expect(staleBlocks(s, corpus, "test-book")).toEqual([wing.id]);
  });

  it("[AON-009] counts an item stored without its blocks as stale", () => {
    const bare = { ...wing };
    delete bare.blocks;
    expect(check([bare], [wing1])).toEqual(["test-book/wing"]);
  });
});

/** A shared table of an invented book. */
const table = (textSha: string, id = "test-book/gear#table-1") =>
  block({
    id,
    entry: id.split("#")[0]!,
    kind: "table",
    textSha,
    cells: [
      ["Name", "Price"],
      ["Moth Lamp", "4"],
    ],
  });
const rowsIn = (
  textSha: string,
  over: { id?: string; improvements?: string } = {},
): ItemRows => ({
  rows: [
    {
      block: table(textSha, over.id),
      row: 1,
      cell: "Moth Lamp",
      name: "Moth Lamp",
      statistics: [{ label: "Price", value: "4" }],
      problems: [],
    },
  ],
  ...(over.improvements !== undefined && {
    improvements: {
      block: table(over.improvements, "player-core/gear#table-9"),
      rows: [],
    },
  }),
  problems: [],
});

describe("the tables of an item's rows", () => {
  const moth1: Row = ["test-book/moth#rules-1", "s1"];
  const ID = "test-book/moth";
  const corpus = (): string => corpusOf([moth1]);
  /** The entry as checked with `rows`, then judged with `now`. */
  const stale = (
    rows: ItemRows | undefined,
    now: ItemRows | undefined,
  ): string[] => {
    rowsOf.clear();
    const from = corpus();
    if (rows !== undefined) rowsOf.set(ID, rows);
    const loaded = loadItem(from, ID);
    const sources = sourceStates(loaded);
    const s = store();
    writeResults(s, "test-book", [
      item(ID, [], {
        blocks: blockStates(loaded),
        ...(sources !== undefined && { sources }),
      }),
    ]);
    rowsOf.clear();
    if (now !== undefined) rowsOf.set(ID, now);
    return staleBlocks(s, from, "test-book");
  };

  it("[AON-012] gives the kind and textSha of each table used, and nothing without rows", () => {
    rowsOf.set(ID, rowsIn("t1", { improvements: "i1" }));
    expect(sourceStates(loadItem(corpus(), ID))).toEqual({
      "test-book/gear#table-1": "table t1",
      "player-core/gear#table-9": "table i1",
    });
    rowsOf.clear();
    expect(sourceStates(loadItem(corpus(), ID))).toBeUndefined();
  });

  it("[AON-012] keeps a result fresh while its tables are the same", () => {
    expect(stale(rowsIn("t1"), rowsIn("t1"))).toEqual([]);
    expect(stale(undefined, undefined)).toEqual([]);
  });

  it("[AON-012] counts a changed table as stale, and names the item", () => {
    expect(stale(rowsIn("t1"), rowsIn("t2"))).toEqual([
      "test-book/gear#table-1",
      ID,
    ]);
  });

  it("[AON-012] counts a changed improvement table of another book", () => {
    expect(
      stale(
        rowsIn("t1", { improvements: "i1" }),
        rowsIn("t1", { improvements: "i2" }),
      ),
    ).toEqual(["player-core/gear#table-9", ID]);
  });

  it("[AON-012] counts an item that uses other tables now", () => {
    expect(
      stale(rowsIn("t1"), rowsIn("t1", { id: "test-book/gear#table-2" })),
    ).toEqual(["test-book/gear#table-1", "test-book/gear#table-2", ID]);
    expect(stale(rowsIn("t1"), undefined)).toEqual([
      "test-book/gear#table-1",
      ID,
    ]);
  });

  it("[AON-012] counts a result stored without tables as stale only when the item has rows now", () => {
    expect(stale(undefined, rowsIn("t1"))).toEqual([
      "test-book/gear#table-1",
      ID,
    ]);
  });
});

describe("a result of a row", () => {
  const priced = item("test-book/moth", [
    {
      block: "test-book/gear#table-1",
      result: "differs",
      cell: { row: 1, name: "Moth Lamp", column: "Price" },
      book: "4",
      aon: "5",
    },
    {
      block: "test-book/gear#table-1",
      result: "book-only",
      cell: { row: 1, name: "Moth Lamp", column: "Level", grade: "tactical" },
      book: "3",
    },
    {
      block: "test-book/gear#table-1",
      result: "aon-only",
      cell: { row: 1, name: "Moth Lamp", column: "Bulk" },
      aon: HOSTILE_NAME,
    },
  ]);
  const lines = [
    'row "Moth Lamp", column "Price": book "4", AoN "5"',
    'row "Moth Lamp", column "Level", grade "tactical": book "3", AoN none',
    `row "Moth Lamp", column "Bulk": book none, AoN ${escapeForLog(HOSTILE_NAME)}`,
  ];

  it("[AON-012] is shown with its row, column and both values, not as a diff", () => {
    const shown = details([priced]);
    for (const line of lines) expect(shown).toContain(`    ${line}`);
    expect(shown.join("\n")).not.toMatch(/\[-|\{\+/);
  });

  it("[AON-012] is listed that way in differences.md", () => {
    const s = store();
    writeResults(s, "test-book", [priced]);
    writeDifferences(s);
    const text = differences(s.root);
    for (const line of lines) expect(text).toContain(`  - ${line}\n`);
    expect(text).not.toMatch(/\[-|\{\+/);
  });
});

describe("summary", () => {
  it("[AON-009] gives ids, counts and result names, and ends with the closing line", () => {
    const lines = summary([moth, wing], []);
    expect(lines).toContain(
      "test-book/moth: not confirmed (1 match, 1 differs, 1 aon-only; 1 note, 1 clarification; linked errata: errata-doc#errata-item-1)",
    );
    expect(lines).toContain("test-book/wing: confirmed (1 match-ref)");
    expect(lines).toContain("1 of 2 entries confirmed");
    expect(lines).toContain(
      "1 of 3 blocks isn't class orc or holds a Reserved term",
    );
    expect(lines).toContain(NO_ERRATUM);
    expect(lines.at(-1)).toBe(CLOSING);
  });

  it("[AON-009] counts a Reserved term in an orc block", () => {
    const zorb = item("test-book/a", [
      { block: "a#1", class: "orc", result: "match", reserved: ["Zorb"] },
      { block: "a#2", class: "orc", result: "match", reserved: [] },
      { block: "a#3", class: "mixed", result: "match" },
    ]);
    expect(summary([zorb], [])).toContain(
      "2 of 3 blocks aren't class orc or hold a Reserved term",
    );
  });

  it("[AON-009] lists stale blocks and gone entries apart from the entries just checked", () => {
    const gone =
      "test-book/y (gone from the corpus; its line in results/test-book.jsonl can be deleted)";
    const lines = summary(
      [wing],
      ["test-book/wing#rules-7", "test-book/z#rules-1", gone],
    );
    expect(lines).toContain("test-book/wing: confirmed (1 match-ref)");
    expect(lines).toContain("1 of 1 entries confirmed");
    for (const id of ["test-book/wing#rules-7", "test-book/z#rules-1", gone])
      expect(lines).toContain(`stale, no longer confirmed: ${id}`);
  });

  it("[AON-009] escapes the id of a gone entry", () => {
    const s = store();
    writeResults(s, "test-book", [item(HOSTILE_NAME, [])]);
    const stale = staleBlocks(s, tempTree({}), "test-book");
    const line = summary([], stale)[0]!;
    expect(line).not.toContain("\n");
    expect(line).toContain(
      `: ${escapeForLog(HOSTILE_NAME)} (gone from the corpus;`,
    );
  });

  it("[AON-009] holds no text of a block or a page", () => {
    const text = summary([moth, wing], []).join("\n");
    for (const words of [
      "hums",
      "Extra",
      "boxed",
      "own entry",
      "closest",
      "page 12",
      "Zorb",
    ])
      expect(text).not.toContain(words);
  });

  it("[AON-009] escapes a hostile id", () => {
    const bad = item(HOSTILE_NAME, [
      { result: "match", errata: [HOSTILE_NAME] },
    ]);
    for (const line of [...summary([bad], [HOSTILE_NAME]), ...details([bad])])
      expect(line).not.toContain("\n");
  });
});

describe("details", () => {
  it("[AON-009] shows each result with its text, and leaves the warning to its caller", () => {
    const lines = details([moth, wing]);
    const text = lines.join("\n");
    expect(text).not.toContain("Read, never paste");
    expect(text).toContain("The moth hums [-twice.-] {+thrice.+}");
    expect(text).toContain("{+Extra page words.+}");
    expect(text).toContain("class reserved");
    expect(text).toContain("Zorb");
    expect(text).toContain("moved");
    expect(text).toContain("closest under Wing");
    expect(text).toContain("https://example.test/moth");
    expect(text).toContain("errata-doc#errata-item-1");
    expect(text).toContain("(page 12)");
    expect(text).toContain("Wing is its own entry");
    expect(text).toContain("A boxed remark.");
    expect(text).toContain(NO_ERRATUM);
  });

  it("[AON-009] escapes control characters and workflow commands in a diff", () => {
    const text = details([
      item("test-book/a", [
        { result: "differs", book: "x", aon: "y \u001b[31mred ##[error]z" },
      ]),
    ]).join("\n");
    expect(text).toContain("error]z");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("##[");
  });

  it("[AON-009] escapes text and names from a page", () => {
    const bad = item(
      "test-book/a",
      [
        {
          result: "differs",
          book: "x",
          aon: HOSTILE_NAME,
          note: HOSTILE_NAME,
          url: HOSTILE_NAME,
          refs: [HOSTILE_NAME],
          reserved: [HOSTILE_NAME],
        },
      ],
      { notes: [HOSTILE_NAME], clarifications: [HOSTILE_NAME] },
    );
    for (const line of details([bad])) expect(line).not.toMatch(/\n|^::/);
  });
});

describe("C1 control characters", () => {
  const C1 = /[\u0080-\u009f]/;
  const ends = "a\u0080b\u009b31mc\u009fd";
  const bad = item(
    ends,
    [
      {
        block: ends,
        result: "differs",
        book: ends,
        aon: `${ends} e`,
        note: ends,
        url: ends,
        refs: [ends],
        reserved: [ends],
        errata: [ends],
      },
    ],
    { notes: [ends], clarifications: [ends] },
  );

  it("[AON-009] are escaped in the terminal output", () => {
    const text = [...details([bad]), ...summary([bad], [ends])].join("\n");
    expect(text).not.toMatch(C1);
    expect(text).toContain("a\\u0080b\\u009b31mc\\u009fd");
  });

  it("[AON-009] are escaped in differences.md", () => {
    const s = store();
    writeResults(s, "test-book", [bad]);
    writeDifferences(s);
    expect(differences(s.root)).not.toMatch(C1);
  });

  it("[AON-009] are escaped in the refusal of a book", () => {
    expect(() => writeResults(store(), ends, [])).toThrow(
      "a\\u0080b\\u009b31mc\\u009fd",
    );
  });

  it("[AON-009] don't get a note quoted a second time", () => {
    const note = '"a\u009bb" is its own entry';
    expect(details([item("test-book/a", [], { notes: [note] })])).toContain(
      '  note: "a\\u009bb" is its own entry',
    );
  });
});

describe("a note", () => {
  const shown = (note: string): string =>
    details([
      item("test-book/a", [{ result: "differs", note }], { notes: [note] }),
    ]).join("\n");

  it("[AON-009] keeps the names that it quotes as they are", () => {
    const note = `${escapeForLog(HOSTILE_NAME)} is its own entry`;
    expect(shown(note).split(`note: ${note}`)).toHaveLength(3);
  });

  it("[AON-009] is quoted when it isn't one safe line", () => {
    for (const bad of [
      "\n",
      "\r",
      "\u001b[31m",
      "\u007f",
      "\u2028",
      "\u2029",
      "##[",
    ]) {
      const note = `a${bad}b`;
      expect(shown(note)).not.toContain(note);
      expect(shown(note)).toContain('note: "a');
    }
  });
});

describe("writeDifferences", () => {
  describe("with a result that check makes", () => {
    const id = "test-book/moth";
    const rules = `${id}#rules-1`;
    const page = {
      href: "https://example.test/moths/1-moth",
      key: "moths/1-moth",
    };
    /** `differences.md` for an entry whose page prints its one block in the same words. */
    async function written(
      terms: string[] = [],
      errata: string[] = [],
      change: (r: BlockResult) => BlockResult = (r) => r,
    ): Promise<string> {
      const corpus = corpusOf([
        [`${id}#heading-1`, "s0", "MOTH", "heading"],
        [rules, "s1", "It hums."],
      ]);
      const html =
        '<html><body><main id="main"><h1 class="title"><a>Moth</a></h1><p>It hums.</p></main></body></html>';
      const [made] = await checkPairs(
        [
          {
            pair: { id, urls: [page] },
            item: loadItem(corpus, id),
            errata: errata.map((e) => ({ id: e, fuzzy: false })),
          },
        ],
        new Map([
          [page.key, { page: { url: page, fetchedOn: "2026-01-01", html } }],
        ]),
        {
          context: { titles: [], headings: new Set() },
          terms: terms.map((term) => ({ term, allowAsName: false })),
        },
      );
      const found = made!.results.find((r) => r.block === rules);
      expect(found).toMatchObject({ result: "match", url: page.href });
      const s = store();
      writeResults(s, "test-book", [
        { ...made!, results: made!.results.map(change) },
      ]);
      writeDifferences(s);
      return differences(s.root);
    }

    it("[AON-003] leaves out a match with nothing beside its address", async () => {
      const md = await written();
      expect(md).toContain(`### ${id}`);
      expect(md).toContain("- 2 of 2 results equal");
      expect(md).not.toContain(rules);
      expect(md).not.toContain(page.href);
    });

    it.each(["reserved", "mixed", "unknown"] as const)(
      "[AON-003] lists a match of class %s, which the maintainer reads",
      async (kind) => {
        const md = await written([], [], (r) => ({ ...r, class: kind }));
        expect(md).toContain(`**match, ${rules}`);
        expect(md).toContain(kind);
      },
    );

    it.each<[string, () => Promise<string>, string]>([
      ["a Reserved term", () => written(["hums"]), "Reserved terms: "],
      ["an erratum", () => written([], ["doc#item-1"]), "doc#item-1"],
      [
        "a note",
        () => written([], [], (r) => ({ ...r, note: "read it" })),
        "note: read it",
      ],
      [
        "a mark",
        () => written([], [], (r) => ({ ...r, mark: "moved" })),
        "mark: moved",
      ],
    ])(
      "[AON-003] lists a match with %s, and its address",
      async (_, make, remark) => {
        const md = await make();
        expect(md).toContain(`**match, ${rules}`);
        expect(md).toContain(remark);
        expect(md).toContain(`page: "${page.href}"`);
      },
    );
  });

  it("[AON-003] covers the stored results of every book", () => {
    const s = store();
    writeResults(s, "test-book", [moth, wing]);
    writeResults(s, "other-book", [
      item("other-book/a", [
        {
          block: "other-book/a#rules-1",
          result: "book-only",
          book: "Lone words.",
        },
      ]),
    ]);
    writeDifferences(s);
    const md = differences(s.root);
    expect(md).toContain("The moth hums [-twice.-] {+thrice.+}");
    expect(md).toContain("[-Lone words.-]");
    expect(md).toContain("Wing is its own entry");
    expect(md).toContain("A boxed remark.");
    expect(md).toContain("(page 12)");
    expect(md).toContain(NO_ERRATUM);
    expect(md.trimEnd().endsWith(CLOSING)).toBe(true);
  });

  it("[AON-009] calls no stored entry confirmed, because the corpus may have changed", () => {
    const s = store();
    writeResults(s, "test-book", [wing]);
    writeDifferences(s);
    const md = differences(s.root).replace(CLOSING, "");
    expect(md).not.toMatch(/confirmed/i);
    expect(md).toContain("may have changed since");
  });

  it("[AON-009] is written without results too", () => {
    const s = store();
    writeDifferences(s);
    expect(differences(s.root)).toContain(CLOSING);
  });

  it("[AON-009] keeps text from a page on one indented line", () => {
    const s = store();
    writeResults(s, "test-book", [
      item(HOSTILE_NAME, [
        {
          result: "differs",
          book: "x",
          aon: "y\n# z\n::error::pwn \u001b[31mred",
          note: HOSTILE_NAME,
        },
      ]),
    ]);
    writeDifferences(s);
    expect(differences(s.root)).not.toMatch(/^(?:::|# z)/m);
    expect(differences(s.root)).not.toContain("\u001b");
  });
});
