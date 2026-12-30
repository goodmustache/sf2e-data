// SPDX-License-Identifier: Apache-2.0
// Stored results, `differences.md` and the terminal output (AON-003, AON-009).
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../extract/manifest.ts";
import type { Store } from "./cache.ts";
import { wordDiff } from "./diff.ts";
import {
  escapeC1,
  escapeLine,
  loadItem,
  NotAnItem,
  NotInCorpus,
} from "./item.ts";
import { sourcesOf } from "./rows.ts";
import type { BlockResult, BookItem, ItemResult } from "./types.ts";

export const CLOSING =
  "A match confirms wording only. The maintainer decides which part of each block is mechanics, class `orc` included.";
const WARNING =
  "Read, never paste: the text below is from the books and from Archives of Nethys.";
const NO_ERRATUM = "No linked erratum doesn't mean there is none.";

/** A corpus id as printed; anything else is quoted. */
const showId = (id: string): string =>
  /^[a-z0-9/@.#-]+$/i.test(id) ? id : escapeLine(id);

/**
 * A note as stored when it is one safe line, because quoting would escape the names in it a second time; a note with
 * a line break, a control character or a workflow command is quoted as a whole.
 */
function showNote(note: string): string {
  const line = escapeC1(note);
  return /[\p{Cc}\u2028\u2029]|##\[/u.test(line) ? escapeLine(note) : line;
}

const count = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

const unique = <T>(values: T[]): T[] => [...new Set(values)];

function resultsFile(store: Store, book: string): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(book))
    throw new Error(`${escapeLine(book)} isn't a book of the corpus`);
  return join(store.root, "results", `${book}.jsonl`);
}

function readResults(store: Store, book: string): ItemResult[] {
  const path = resultsFile(store, book);
  if (!existsSync(path)) return [];
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l) as ItemResult);
  } catch (e) {
    // The cause may quote the file, which holds page text.
    throw new Error(`results/${book}.jsonl can't be read; delete it`, {
      cause: e,
    });
  }
}

/** Writes `results/<book>.jsonl`: one line per item, the latest only. */
export function writeResults(
  store: Store,
  book: string,
  items: ItemResult[],
): void {
  const path = resultsFile(store, book);
  const all = new Map(readResults(store, book).map((i) => [i.id, i]));
  for (const item of items) all.set(item.id, item);
  mkdirSync(join(store.root, "results"), { recursive: true });
  writeAtomic(
    path,
    [...all.values()].map((i) => `${JSON.stringify(i)}\n`).join(""),
  );
}

/** The value of `ItemResult.blocks`: `<kind> <textSha>` by block id, in printed order. */
export const blockStates = (item: BookItem): Record<string, string> =>
  Object.fromEntries(
    item.blocks.map(({ block }) => [
      block.id,
      `${block.kind} ${block.textSha}`,
    ]),
  );

/** The value of `ItemResult.sources`: `<kind> <textSha>` by block id of what the item's rows depend on. */
export function sourceStates(
  item: BookItem,
): Record<string, string> | undefined {
  const sources = sourcesOf(item.rows);
  return sources.length === 0
    ? undefined
    : Object.fromEntries(sources.map((b) => [b.id, `${b.kind} ${b.textSha}`]));
}

const GONE = "gone from the corpus";
const UNCHECKABLE = "can no longer be checked under this id";
/** What follows the id of an item that no later check can replace. */
const deleteNote = (why: string, book: string): string =>
  ` (${why}; its line in results/${book}.jsonl can be deleted)`;

/** The ids whose state differs, is new or is missing. */
const differing = (
  then: ReadonlyMap<string, string>,
  now: ReadonlyMap<string, string>,
): string[] =>
  unique([...then.keys(), ...now.keys()]).filter(
    (id) => then.get(id) !== now.get(id),
  );

/**
 * The blocks that changed, came, went or moved, the tables of its rows included, or the item's own id when it can't be
 * compared.
 */
function changedBlocks(
  corpus: string,
  book: string,
  item: ItemResult,
): string[] {
  let states: Record<string, string>;
  let sources: Record<string, string> | undefined;
  try {
    const loaded = loadItem(corpus, item.id);
    states = blockStates(loaded);
    sources = sourceStates(loaded);
  } catch (e) {
    if (e instanceof NotInCorpus) return [item.id + deleteNote(GONE, book)];
    if (e instanceof NotAnItem)
      return [item.id + deleteNote(UNCHECKABLE, book)];
    return [item.id];
  }
  if (item.blocks === undefined) return [item.id];
  const then = new Map(Object.entries(item.blocks));
  const now = new Map(Object.entries(states));
  const order = [...now.keys()].filter((id) => then.has(id));
  const tables = differing(
    new Map(Object.entries(item.sources ?? {})),
    new Map(Object.entries(sources ?? {})),
  );
  const changed = unique([
    ...differing(then, now),
    ...[...then.keys()]
      .filter((id) => now.has(id))
      .filter((id, i) => id !== order[i]),
    ...tables,
  ]);
  // Neither a table's id nor an added block's tells which item it belongs to.
  return tables.length > 0 || (changed.length > 0 && item.id.includes("#"))
    ? unique([...changed, item.id])
    : changed;
}

/**
 * What is stale in a book's stored results, each item judged by its own stored blocks only: ids of blocks and items. An
 * item whose id is gone or can't be checked any more is its id with `deleteNote` after it. The items in `fresh`, made
 * in the current run, are never stale.
 */
export function staleBlocks(
  store: Store,
  corpus: string,
  book: string,
  fresh: ReadonlySet<string> = new Set(),
): string[] {
  return unique(
    readResults(store, book)
      .filter((item) => !fresh.has(item.id))
      .flatMap((item) => changedBlocks(corpus, book, item)),
  );
}

/** An element of `staleBlocks` as printed. */
function showStale(stale: string): string {
  const note =
    / \((?:gone from the corpus|can no longer be checked under this id); its line in results\/[a-z0-9.-]+ can be deleted\)$/.exec(
      stale,
    )?.[0];
  return note === undefined
    ? showId(stale)
    : showId(stale.slice(0, -note.length)) + note;
}

/** What a result says beside its text and its address, one line each. */
function remarks(r: BlockResult): string[] {
  const list = (label: string, values: string[] | undefined): string[] =>
    values === undefined || values.length === 0
      ? []
      : [`${label}: ${values.map((v) => escapeLine(v)).join(", ")}`];
  return [
    ...(r.mark === undefined ? [] : [`mark: ${r.mark}`]),
    ...(r.note === undefined ? [] : [`note: ${showNote(r.note)}`]),
    ...list("references left out", r.refs),
    ...list("Reserved terms", r.reserved),
    ...(r.errata === undefined || r.errata.length === 0
      ? []
      : [`linked errata: ${r.errata.map(showId).join(", ")}`]),
  ];
}

/** The row, column and both values of a result about a row of a shared table. */
function cellLine({ cell, book, aon }: BlockResult): string[] {
  if (cell === undefined) return [];
  const value = (v: string | undefined): string =>
    v === undefined ? "none" : escapeLine(v);
  const grade =
    cell.grade === undefined ? "" : `, grade ${escapeLine(cell.grade)}`;
  return [
    `row ${escapeLine(cell.name)}, column ${escapeLine(cell.column)}${grade}: book ${value(book)}, AoN ${value(aon)}`,
  ];
}

/** The remarks and the address of the page. */
const remarksAndPage = (r: BlockResult): string[] => [
  ...cellLine(r),
  ...remarks(r),
  ...(r.url === undefined ? [] : [`page: ${escapeLine(r.url)}`]),
];

const titleOf = (r: BlockResult): string =>
  [
    r.result,
    ...(r.block === undefined ? [] : [showId(r.block)]),
    ...(r.class === undefined ? [] : [`class ${r.class}`]),
  ].join(", ");

const isMatch = (r: BlockResult): boolean =>
  r.result === "match" || r.result === "match-ref";

/** The diff of a result that has text to read; its words are joined by single spaces, so it is one line. */
const diffOf = (r: BlockResult): string | undefined =>
  isMatch(r) ||
  r.cell !== undefined ||
  (r.book === undefined && r.aon === undefined)
    ? undefined
    : wordDiff(r.book ?? "", r.aon ?? "");

const itemRemarks = (item: ItemResult): string[] => [
  ...item.notes.map((n) => `note: ${showNote(n)}`),
  ...item.clarifications.map(
    (c) => `clarification on the page: ${escapeLine(c)}`,
  ),
];

/** Writes `differences.md` from all stored results; a `match` is listed only when it has a remark or its class isn't `orc`. */
export function writeDifferences(store: Store): void {
  const dir = join(store.root, "results");
  const books = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => f.slice(0, -".jsonl".length))
        .sort()
    : [];
  const out = [
    "# Differences",
    "",
    WARNING,
    "",
    "Each entry is as of its last check; the corpus may have changed since. `bun run aon-check` lists the blocks that did.",
    "",
    NO_ERRATUM,
    "",
  ];
  for (const book of books) {
    out.push(`## ${book}`, "");
    for (const item of readResults(store, book)) {
      const matches = item.results.filter(isMatch).length;
      out.push(
        `### ${showId(item.id)}`,
        "",
        `- ${matches} of ${count(item.results.length, "result")} equal`,
        ...itemRemarks(item).map((l) => `- ${l}`),
        "",
      );
      for (const r of item.results) {
        // Text that may be Reserved Material is listed, also when it matches.
        const isPlain = r.class === undefined || r.class === "orc";
        if (r.result === "match" && isPlain && remarks(r).length === 0)
          continue;
        out.push(
          `- **${titleOf(r)}**`,
          ...remarksAndPage(r).map((l) => `  - ${l}`),
        );
        const diff = diffOf(r);
        if (diff !== undefined)
          out.push("", `      ${diff.replace(/\p{Cc}/gu, "\uFFFD")}`, "");
      }
      out.push("");
    }
  }
  out.push(CLOSING, "");
  mkdirSync(store.root, { recursive: true });
  writeAtomic(join(store.root, "differences.md"), out.join("\n"));
}

/** Ids, counts and result names; no page text. `stale` is from `staleBlocks` and is only listed. */
export function summary(items: ItemResult[], stale: string[]): string[] {
  const lines: string[] = [];
  let confirmed = 0;
  for (const item of items) {
    if (item.confirmed) confirmed++;
    const names = item.results.map((r) => r.result);
    const errata = unique(item.results.flatMap((r) => r.errata ?? []));
    const more = [
      ...(item.notes.length > 0 ? [count(item.notes.length, "note")] : []),
      ...(item.clarifications.length > 0
        ? [count(item.clarifications.length, "clarification")]
        : []),
    ];
    const parts = [
      unique(names)
        .map((n) => `${names.filter((x) => x === n).length} ${n}`)
        .join(", "),
      more.join(", "),
      errata.length > 0
        ? `linked errata: ${errata.map(showId).join(", ")}`
        : "",
    ].filter((p) => p !== "");
    lines.push(
      `${showId(item.id)}: ${item.confirmed ? "" : "not "}confirmed (${parts.join("; ")})`,
    );
  }
  const blocks = new Map<string, boolean>();
  for (const r of items.flatMap((i) => i.results))
    if (r.block !== undefined)
      blocks.set(
        r.block,
        blocks.get(r.block) === true ||
          r.class !== "orc" ||
          (r.reserved ?? []).length > 0,
      );
  const reading = [...blocks.values()].filter(Boolean).length;
  return [
    ...lines,
    ...unique(stale).map(
      (id) => `stale, no longer confirmed: ${showStale(id)}`,
    ),
    `${confirmed} of ${items.length} entries confirmed`,
    `${reading} of ${count(blocks.size, "block")} ${reading === 1 ? "isn't class orc or holds" : "aren't class orc or hold"} a Reserved term`,
    NO_ERRATUM,
    CLOSING,
  ];
}

/** The lines of `--show`; the caller prints the "Read, never paste" warning before them. */
export function details(items: ItemResult[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    out.push(
      showId(item.id),
      ...itemRemarks(item).map((l) => `  ${l}`),
      ...item.results.flatMap((r) => {
        const diff = diffOf(r);
        return [
          `  ${titleOf(r)}`,
          ...remarksAndPage(r).map((l) => `    ${l}`),
          ...(diff === undefined ? [] : [`    ${escapeLine(diff)}`]),
        ];
      }),
    );
  }
  return [...out, NO_ERRATUM];
}
