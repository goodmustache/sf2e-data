// SPDX-License-Identifier: Apache-2.0
// Checks each listed entry against its pages (AON-005, AON-007, AON-009).
import { errorForLog } from "../../scripts/cli.mjs";
import { type ReservedTerm, termsIn } from "../reserved.ts";
import { compareItem } from "./compare.ts";
import type { RefContext } from "./crossref.ts";
import { escapeC1, escapeLine } from "./item.ts";
import { fillPlaceholders, locate, pageNames } from "./locate.ts";
import { normalizeLabel } from "./normalize.ts";
import { parsePage } from "./page.ts";
import { blockStates, sourceStates } from "./report.ts";
import { rowText, sourcesOf } from "./rows.ts";
import type {
  BlockResult,
  BookItem,
  ItemResult,
  LinkedErratum,
  PageModel,
  PageResult,
  PageUrl,
  Pair,
} from "./types.ts";

export interface CheckDeps {
  context: RefContext;
  terms: ReservedTerm[];
}

/** A listed entry with its blocks and its linked errata from the corpus. */
export interface Check {
  pair: Pair;
  item: BookItem;
  errata: LinkedErratum[];
}

/** A page is cached whatever it holds, and the notes can't tell a cached one from one just read. */
const READ_AGAIN = "if the page was cached, `--refresh` reads it again";

/** The parsed page, or a `no-page` result that says why there is none. */
async function readModel(
  item: BookItem,
  url: PageUrl,
  pages: Map<string, PageResult>,
): Promise<PageModel | BlockResult> {
  const noPage = (note: string): BlockResult => ({
    item: item.id,
    result: "no-page",
    url: url.href,
    note,
  });
  const page = pages.get(url.key);
  if (!page) return noPage("not read in this run");
  if ("reason" in page) return noPage(page.reason);
  try {
    return await parsePage(page.page);
  } catch (e) {
    return noPage(`${escapeC1(errorForLog(e))}; ${READ_AGAIN}`);
  }
}

const isModel = (m: PageModel | BlockResult): m is PageModel => "segments" in m;

/** The entry's results before errata and Reserved terms are added. */
async function compareEntry(
  { pair, item, errata }: Check,
  pages: Map<string, PageResult>,
  deps: CheckDeps,
): Promise<ItemResult> {
  const uncompared = (result: BlockResult): ItemResult => ({
    id: item.id,
    confirmed: false,
    results: [result],
    notes: [],
    clarifications: [],
  });
  const [firstUrl, ...furtherUrls] = pair.urls;
  if (!firstUrl) throw new Error(`${escapeLine(item.id)} has no address`);
  const first = await readModel(item, firstUrl, pages);
  if (!isModel(first)) return uncompared(first);

  const parts = locate(first, item, pair.as);
  if (parts.length === 0) {
    const names = pageNames(first).map(escapeLine).join(", ");
    const wanted = escapeLine(pair.as ?? item.name);
    return uncompared({
      item: item.id,
      result: "wrong-page",
      url: firstUrl.href,
      note: `the entry is ${wanted}, the page has ${names || "no name"}; ${READ_AGAIN}`,
    });
  }

  const added: BlockResult[] = [];
  const further: PageModel[] = [];
  for (const url of furtherUrls) {
    const m = await readModel(item, url, pages);
    if (isModel(m)) further.push(m);
    else added.push(m);
  }

  // Of equally good parts the first is used, so those that name the most listed pages go first.
  const tried = parts
    .map((part) => ({
      part,
      fill: fillPlaceholders(part.segments, further, item.children),
    }))
    .toSorted((a, b) => a.fill.unused.length - b.fill.unused.length);
  const { result: compared, used: place } = compareItem(
    item,
    tried.map(({ part, fill }) => ({
      ...part,
      segments: fill.segments,
      notes: [...part.notes, ...fill.notes],
    })),
    deps.context,
  );
  const used = tried[place];
  if (used === undefined)
    throw new Error(`no part of the page was used for ${escapeLine(item.id)}`);
  const unused = new Set(used.fill.unused.map((u) => u.key));
  for (const url of used.fill.unused)
    added.push({
      item: item.id,
      result: "wrong-page",
      url: url.href,
      note: `no nested action in the entry's part of the first page names this page; ${READ_AGAIN}`,
    });

  // An erratum may have renamed the entry, so a bridged name needs reading.
  if (
    pair.as !== undefined &&
    normalizeLabel(pair.as) !== normalizeLabel(item.name) &&
    errata.length > 0
  )
    added.push({
      item: item.id,
      result: "differs",
      book: item.name,
      aon: pair.as,
      note: `the book's name is ${escapeLine(item.name)}, the page's is ${escapeLine(pair.as)}, and a linked erratum may be a rename`,
    });

  return {
    ...compared,
    confirmed: compared.confirmed && added.length === 0,
    results: [...compared.results, ...added],
    clarifications: [
      ...compared.clarifications,
      ...[first, ...further.filter((m) => !unused.has(m.url.key))].flatMap(
        (m) => m.clarifications,
      ),
    ],
  };
}

/**
 * The text of the rows that a result is about: the row that it names, else the item's rows in its table; undefined for
 * a result that is about no row.
 */
function rowsText(
  { block, cell }: BlockResult,
  item: BookItem,
): string | undefined {
  const rows = (item.rows?.rows ?? []).filter(
    (r) => r.block.id === block && (cell === undefined || r.row === cell.row),
  );
  if (rows.length > 0) return rows.map(rowText).join("\n");
  if (cell === undefined) return undefined;
  // A row that doesn't name the item, such as one of an improvement table.
  const table = sourcesOf(item.rows).find((b) => b.id === block);
  return table?.cells?.[cell.row]?.join("\n");
}

/** Adds the state of the entry's blocks and tables, and the address, the linked errata and the Reserved terms that each result shows. */
function annotate(
  result: ItemResult,
  { pair, item, errata: linked }: Check,
  deps: CheckDeps,
): ItemResult {
  const errata = linked.map((e) => (e.fuzzy ? `${e.id} (fuzzy)` : e.id));
  const texts = new Map(
    item.blocks.map(({ block, text }) => [
      block.id,
      [text, ...(block.cells ?? []).flat()].join("\n"),
    ]),
  );
  const sources = sourceStates(item);
  return {
    ...result,
    blocks: blockStates(item),
    ...(sources && { sources }),
    results: result.results.map((r) => {
      const blockText = r.block === undefined ? undefined : texts.get(r.block);
      const text =
        (r.cell === undefined ? blockText : undefined) ??
        rowsText(r, item) ??
        [r.book, r.aon].filter(Boolean).join("\n");
      const reserved = termsIn(text, deps.terms);
      const url = r.url ?? pair.urls[0]?.href;
      return {
        ...r,
        ...(url !== undefined && { url }),
        ...(reserved.length > 0 && { reserved }),
        ...(errata.length > 0 && { errata }),
      };
    }),
  };
}

/** The results in the order of `checks`; `pages` holds the result of each address by its `key`. */
export async function checkPairs(
  checks: Check[],
  pages: Map<string, PageResult>,
  deps: CheckDeps,
): Promise<ItemResult[]> {
  const results: ItemResult[] = [];
  for (const check of checks)
    results.push(annotate(await compareEntry(check, pages, deps), check, deps));
  return results;
}
