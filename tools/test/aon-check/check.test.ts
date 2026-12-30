// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { checkPairs } from "../../aon-check/check.ts";
import type * as CompareModule from "../../aon-check/compare.ts";
import { parsePageUrl } from "../../aon-check/pairs.ts";
import type {
  BlockResult,
  BookItem,
  ItemResult,
  LinkedErratum,
} from "../../aon-check/types.ts";
import { block } from "../extract/helpers-corpus.ts";

/** What the comparison of the entry gives; the results of rows are set by each test. */
const results = vi.hoisted((): BlockResult[] => []);
vi.mock("../../aon-check/compare.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof CompareModule>()),
  compareItem: (item: BookItem) => ({
    result: {
      id: item.id,
      confirmed: true,
      results: results.map((r) => ({ ...r })),
      notes: [],
      clarifications: [],
    },
    used: 0,
  }),
}));

const ID = "manual/moth-lamp";
const TABLE = "manual/gear#table-1";
const gear = block({
  id: TABLE,
  entry: "manual/gear",
  kind: "table",
  textSha: "t1",
  cells: [
    ["Name", "Price"],
    ["Moth Lamp", "4 Zorb"],
    ["Zorb Lamp", "Quell"],
  ],
});
const improvement = block({
  id: "player-core/gear#table-9",
  entry: "player-core/gear",
  kind: "table",
  textSha: "i1",
  cells: [
    ["Grade", "Price"],
    ["Quell", "9"],
  ],
});
const item: BookItem = {
  id: ID,
  book: "manual",
  bookTitle: "Test Book",
  name: "Moth Lamp",
  actions: "",
  blocks: [],
  children: [],
  byBlock: false,
  rows: {
    rows: [
      {
        block: gear,
        row: 1,
        cell: "Moth Lamp",
        name: "Moth Lamp",
        statistics: [{ label: "Price", value: "4 Zorb" }],
        problems: [],
      },
    ],
    improvements: { block: improvement, rows: [] },
    problems: [],
  },
};

const url = parsePageUrl("https://2e.aonsrd.com/equipment/1-moth-lamp");

async function check(
  given: BlockResult[],
  over: { errata?: LinkedErratum[]; as?: string; heading?: string } = {},
): Promise<ItemResult> {
  results.splice(0, results.length, ...given);
  const [result] = await checkPairs(
    [
      {
        pair: { id: ID, urls: [url], ...(over.as && { as: over.as }) },
        item,
        errata: over.errata ?? [],
      },
    ],
    new Map([
      [
        url.key,
        {
          page: {
            url,
            fetchedOn: "2026-01-02",
            html: `<main id="main"><h1 class="title">${over.heading ?? "Moth Lamp"}</h1></main>`,
          },
        },
      ],
    ]),
    {
      context: { books: [], headings: new Map() } as never,
      terms: [{ term: "Zorb" }, { term: "Quell" }] as never,
    },
  );
  return result!;
}

const priced = (over: Partial<BlockResult> = {}): BlockResult => ({
  item: ID,
  block: TABLE,
  result: "match",
  cell: { row: 1, name: "Moth Lamp", column: "Price" },
  ...over,
});

describe("checkPairs", () => {
  it("[AON-012] looks for Reserved terms in the item's row, not in the whole table", async () => {
    const r = await check([
      priced(),
      { item: ID, block: TABLE, result: "differs" },
    ]);
    expect(r.results.map((x) => x.reserved)).toEqual([["Zorb"], ["Zorb"]]);
  });

  it("[AON-012] looks in the row of the result's table, an improvement table too", async () => {
    const r = await check([priced({ block: improvement.id })]);
    expect(r.results[0]!.reserved).toEqual(["Quell"]);
  });

  it("[AON-012] stores the state of every table that the rows used", async () => {
    const r = await check([priced()]);
    expect(r.sources).toEqual({
      [TABLE]: "table t1",
      [improvement.id]: "table i1",
    });
  });

  it("[AON-012] notes an erratum linked to a row on every result", async () => {
    const r = await check([priced()], {
      errata: [{ id: "errata/one#item-1", fuzzy: true, row: "Moth Lamp" }],
    });
    expect(r.results[0]!.errata).toEqual(["errata/one#item-1 (fuzzy)"]);
  });

  it('[AON-005] gives "differs" for an "as" name with an erratum linked to a row', async () => {
    const r = await check([], {
      as: "Dim Lamp",
      heading: "Dim Lamp",
      errata: [{ id: "errata/one#item-1", fuzzy: false, row: "Moth Lamp" }],
    });
    expect(r.confirmed).toBe(false);
    expect(r.results.map((x) => [x.result, x.book, x.aon])).toEqual([
      ["differs", "Moth Lamp", "Dim Lamp"],
    ]);
  });
});
