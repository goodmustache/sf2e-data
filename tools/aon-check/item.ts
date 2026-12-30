// SPDX-License-Identifier: Apache-2.0
// Reads an entry, or a run-in paragraph, from the corpus (AON-001).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { escapeForLog } from "../../scripts/cli.mjs";
import { textOf } from "../extract/block-query.ts";
import { readBlocksFile } from "../extract/blocks.ts";
import { loadConfig } from "../extract/config.ts";
import { classFeature, parseEntryHeading } from "../extract/entries.ts";
import { normalizeForSearch } from "../extract/normalize.ts";
import type { Block, ErrataLink } from "../extract/types.ts";
import type { RefContext } from "./crossref.ts";
import { normalizeLabel } from "./normalize.ts";
import { findRows } from "./rows.ts";
import type { BookBlock, BookItem, Heading, LinkedErratum } from "./types.ts";

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();
const traitKey = (s: string): string => squash(s).toUpperCase();

let config: ReturnType<typeof loadConfig> | undefined;
const booksConfig = (): ReturnType<typeof loadConfig> =>
  (config ??= loadConfig());

interface Book {
  stamp: string;
  /** Every block, in printed order. */
  blocks: Block[];
  /** The blocks of each entry, in printed order. */
  entries: Map<string, Block[]>;
  /** Keys of the traits on the book's blocks. */
  traits: Set<string>;
}
const books = new Map<string, Book>();
let vocabulary: { from: Book[]; known: Set<string> } | undefined;

/** Identifies a file on disk, so a rebuilt one is read again; undefined when there is none. */
function stampOf(path: string): string | undefined {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat && `${stat.ino} ${stat.size} ${stat.mtimeMs}`;
}

/** A book of the corpus; undefined when it has none by that name. */
function readBook(corpus: string, name: string): Book | undefined {
  const path = join(corpus, name, "blocks.jsonl");
  const stamp = stampOf(path);
  if (stamp === undefined) return undefined;
  const cached = books.get(path);
  if (cached?.stamp === stamp) return cached;
  const all = readBlocksFile(path);
  const book: Book = {
    stamp,
    blocks: all,
    entries: new Map(),
    traits: new Set(),
  };
  for (const b of all) {
    const blocks = book.entries.get(b.entry);
    if (blocks === undefined) book.entries.set(b.entry, [b]);
    else blocks.push(b);
    for (const t of b.traits ?? []) book.traits.add(traitKey(t));
  }
  books.set(path, book);
  return book;
}

const allBooks = (corpus: string): Book[] =>
  readdirSync(corpus, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .flatMap((name) => readBook(corpus, name) ?? []);

const sameBooks = (a: Book[] | undefined, b: Book[]): boolean =>
  a?.length === b.length && b.every((book, i) => book === a[i]);

/** The traits of every book, because an entry may carry one that its own book prints nowhere else. */
function knownTraits(corpus: string): Set<string> {
  const from = allBooks(corpus);
  if (vocabulary === undefined || !sameBooks(vocabulary.from, from))
    vocabulary = {
      from,
      known: new Set(from.flatMap((b) => [...b.traits])),
    };
  return vocabulary.known;
}

/** A rarity or "(Heritage)" at the end of a name. */
const REST = /\s*(\((?:common|uncommon|rare|unique|heritage)\))$/i;

/** The name and, when it ends in one, the label. Only the last label is read, so an earlier one stays in the name. */
function splitRest(name: string): { name: string; rest?: string } {
  const m = REST.exec(name);
  return m === null ? { name } : { name: name.slice(0, m.index), rest: m[1] };
}

const ICON =
  /\[(?:one-action|two-actions|three-actions|reaction|free-action)\]/;
/** Icons that stand together, joined by "to", "or" or nothing. */
const ICONS = new RegExp(
  `${ICON.source}(?:\\s*(?:(?:TO|OR)\\s*)?${ICON.source})*`,
  "gi",
);

/** The printed expression: `one-action to three-actions`. */
const expression = (icons: string): string =>
  squash(icons.replace(/[[\]]/g, " ").toLowerCase());

/** A type without a level ("NAME [two-actions] CANTRIP"), which only an icon tells from a name. */
function typeAfterIcon(text: string, types: string[]): string | undefined {
  const last = text.slice(text.lastIndexOf("]") + 1).trim();
  return text.includes("]") && types.includes(last) ? last : undefined;
}

/** Reads the parts from the heading's own text: the block's fields repeat on every block of the entry. */
function parseHeading(text: string, depth: number, types: string[]): Heading {
  const printed = squash(text);
  const actions = [...printed.matchAll(ICONS)]
    .map((m) => expression(m[0]))
    .join(" ");
  const entry = parseEntryHeading(printed, types);
  const feature = entry === undefined ? classFeature(printed) : undefined;
  let name = entry?.name ?? feature?.name ?? printed;
  let type = entry?.type;
  if (entry === undefined) {
    type = typeAfterIcon(name, types);
    if (type !== undefined) name = name.slice(0, -type.length);
  }
  const { name: bare, rest } = splitRest(squash(name.replace(ICONS, " ")));
  const level = entry?.level ?? feature?.level;
  return {
    name: bare,
    ...(type === undefined ? {} : { type }),
    ...(level === undefined ? {} : { level }),
    actions,
    ...(rest === undefined ? {} : { rest }),
    depth,
  };
}

const headingOf = (b: Block, types: string[]): Heading | undefined =>
  b.kind === "heading"
    ? parseHeading(textOf(b), b.headings.length, types)
    : undefined;

/** The heading that names the entry: the one with a type, else with a level, else with an icon. */
function mainHeading(blocks: Block[], types: string[]): Heading | undefined {
  const all = blocks.flatMap((b) => headingOf(b, types) ?? []);
  return (
    all.find((h) => h.type !== undefined) ??
    all.find((h) => h.level !== undefined) ??
    all.find((h) => h.actions !== "")
  );
}

/** The last printed level, without icons, a rarity, "(Heritage)" or a type that its heading prints without a level. */
function entryName(blocks: Block[], main: Heading | undefined): string {
  let name = squash((blocks[0]?.headings.at(-1) ?? "").replace(ICONS, " "));
  if (main?.type !== undefined && main.level === undefined) {
    const suffix = ` ${main.type}`;
    if (name.toUpperCase().endsWith(suffix))
      name = name.slice(0, -suffix.length);
  }
  return splitRest(name).name;
}

const BULLET = /^[•●▪◦‣·]\s*/;
/** Words that a printed name may hold in lower case. */
const SMALL = /^(?:a|an|and|as|at|by|for|from|in|of|on|or|the|to|with)$/;

/** The name that a run-in paragraph prints before its first colon; undefined for a sentence with a colon in it. */
function runInName(b: Block): string | undefined {
  if (b.kind === "heading" || b.text === undefined) return undefined;
  const text = squash(b.text).replace(BULLET, "");
  const name = /^([^:.!?;]+):(?:\s|$)/.exec(text)?.[1];
  if (name === undefined) return undefined;
  const words = name.split(" ");
  return /^[\p{Lu}\d]/u.test(name) &&
    words.every((w) => SMALL.test(w) || /^\P{L}*(?:\p{Lu}|$)/u.test(w))
    ? name
    : undefined;
}

function blockTraits(
  b: Block,
  known: ReadonlySet<string>,
): string[] | undefined {
  if (b.cells !== undefined) {
    const filled = b.cells
      .flat()
      .map(squash)
      .filter((c) => c !== "");
    return filled.length > 0 && filled.every((c) => known.has(traitKey(c)))
      ? filled
      : undefined;
  }
  return b.kind === "trait-line" ? traitsOf(textOf(b), known) : undefined;
}

/** An entry id without the page that tells two entries with one path apart. */
const pathOf = (id: string): string => id.replace(/@[^/]*$/, "");

function childrenOf(
  book: Book,
  id: string,
  types: string[],
): BookItem["children"] {
  const path = pathOf(id);
  if (path !== id && book.entries.has(path)) return [];
  return [...book.entries]
    .filter(([other]) => other.startsWith(`${path}/`))
    .map(([other, blocks]) => ({
      id: other,
      name: entryName(blocks, mainHeading(blocks, types)),
    }));
}

/** The codes U+0080 to U+009F. */
const C1 = Array.from({ length: 32 }, (_, i) => 0x80 + i);

/** Escapes the C1 control characters, which some terminals obey and `escapeForLog` leaves as they are. */
export const escapeC1 = (text: string): string =>
  C1.reduce(
    (out, code) =>
      out.split(String.fromCharCode(code)).join(`\\u00${code.toString(16)}`),
    text,
  );

/** Text from a page or the corpus, quoted for the terminal. */
export const escapeLine = (text: string): string =>
  escapeC1(escapeForLog(text));

/** The corpus holds no entry or block with the id. */
export class NotInCorpus extends Error {}

/** The corpus holds the id, but not as an item with a name to find on a page. */
export class NotAnItem extends Error {}

/** Throws `NotInCorpus` or `NotAnItem` when the id can't be checked, and another error when the corpus can't be read. */
export function loadItem(corpus: string, id: string): BookItem {
  const missing = (): Error =>
    new NotInCorpus(`${escapeLine(id)} isn't in the corpus`);
  const [entryId = "", ...after] = id.split("#");
  const folder = entryId.split("/")[0] ?? "";
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(folder)) throw missing();
  const book = readBook(corpus, folder);
  const all = book?.entries.get(entryId);
  if (book === undefined || all === undefined) throw missing();
  const types = booksConfig().entryTypes;

  const byBlock = after.length > 0;
  let blocks = all;
  let name: string;
  let main: Heading | undefined;
  if (byBlock) {
    const start = all.findIndex((b) => b.id === id);
    const first = all[start];
    if (first === undefined) throw missing();
    const printed = runInName(first);
    if (printed === undefined)
      throw new NotAnItem(
        `${escapeLine(id)} isn't a paragraph that starts with "Name:"`,
      );
    name = printed;
    const end = all.findIndex(
      (b, i) =>
        i > start && (b.kind === "heading" || runInName(b) !== undefined),
    );
    blocks = all.slice(start, end === -1 ? undefined : end);
  } else {
    main = mainHeading(all, types);
    name = entryName(all, main);
    if (name === "")
      throw new NotAnItem(`${escapeLine(id)} has no name to find on a page`);
  }

  const known = knownTraits(corpus);
  const wanted = normalizeForSearch(name);
  const item: BookItem = {
    id,
    book: folder,
    bookTitle: all[0]?.book ?? "",
    name,
    ...(main?.type === undefined ? {} : { entryType: main.type }),
    ...(main?.level === undefined ? {} : { level: main.level }),
    actions: main?.actions ?? "",
    blocks: blocks.map((block): BookBlock => {
      const text = textOf(block);
      const heading = headingOf(block, types);
      const traits = blockTraits(block, known);
      const plain =
        (block.kind === "heading" || block.kind === "caption") &&
        normalizeForSearch(text) === wanted;
      return {
        block,
        text,
        ...(heading === undefined ? {} : { heading }),
        ...(plain ? { plain } : {}),
        ...(traits === undefined ? {} : { traits }),
      };
    }),
    children: byBlock ? [] : childrenOf(book, entryId, types),
    byBlock,
  };
  // A paragraph of a feat names no equipment either.
  const type = (main ?? mainHeading(all, types))?.type;
  const rows = findRows(
    { ...item, ...(type === undefined ? {} : { entryType: type }) },
    {
      blocks: book.blocks,
      playerCore: readBook(corpus, "player-core")?.blocks ?? [],
      known,
    },
  );
  return rows === undefined ? item : { ...item, rows };
}

let references: { from: Book[]; context: RefContext } | undefined;

/** Titles from `books.yaml`, headings from the corpus. */
export function refContext(corpus: string): RefContext {
  const from = allBooks(corpus);
  if (references !== undefined && sameBooks(references.from, from))
    return references.context;
  const levels = new Set<string>();
  for (const book of from)
    for (const blocks of book.entries.values())
      for (const b of blocks)
        for (const level of b.headings) {
          levels.add(level);
          levels.add(splitRest(level).name);
        }
  const context: RefContext = {
    titles: booksConfig().books.map((b) => normalizeLabel(b.title)),
    headings: new Set(
      [...levels].map((l) => normalizeLabel(l)).filter((l) => l !== ""),
    ),
  };
  references = { from, context };
  return context;
}

/** Unset unless known traits cover the whole line, in one way only. */
export function traitsOf(
  line: string,
  known: ReadonlySet<string>,
): string[] | undefined {
  const words = squash(line).split(" ");
  const keys = new Set([...known].map(traitKey));
  // ways[i] is the number of splits of the words from i on, and next[i] where the first trait of the latest one ends.
  const ways = words.map(() => 0).concat(1);
  const next: number[] = [];
  for (let i = words.length - 1; i >= 0; i--)
    for (let j = i + 1; j <= words.length; j++)
      if (keys.has(traitKey(words.slice(i, j).join(" "))) && ways[j]! > 0) {
        ways[i]! += ways[j]!;
        next[i] = j;
      }
  if (ways[0] !== 1) return undefined;
  const traits: string[] = [];
  for (let i = 0; i < words.length; i = next[i]!)
    traits.push(words.slice(i, next[i]).join(" "));
  return traits;
}

interface Links {
  path: string;
  stamp: string;
  /** The links to each entry's blocks. */
  entries: Map<string, ErrataLink[]>;
}
let links: Links | undefined;

function linksOf(corpus: string): Links["entries"] {
  const path = join(corpus, "errata.jsonl");
  const stamp = stampOf(path);
  if (stamp === undefined)
    throw new Error("the corpus has no errata.jsonl to read");
  if (links?.path === path && links.stamp === stamp) return links.entries;
  const entries: Links["entries"] = new Map();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line === "") continue;
    const link = JSON.parse(line) as ErrataLink;
    const entry = link.target.split("#")[0] ?? "";
    const known = entries.get(entry);
    if (known === undefined) entries.set(entry, [link]);
    else known.push(link);
  }
  links = { path, stamp, entries };
  return entries;
}

/** The errata linked to the item's entry, to a row of a table among its blocks or to one of the item's rows; `fuzzy` when every such link of the erratum is. */
export function errataFor(corpus: string, item: BookItem): LinkedErratum[] {
  const links = linksOf(corpus);
  const entry = item.id.split("#")[0] ?? "";
  const found = new Map<string, LinkedErratum>();
  const add = ({ errata: id, fuzzy }: ErrataLink): void => {
    const known = found.get(id);
    if (known === undefined) found.set(id, { id, fuzzy });
    else known.fuzzy &&= fuzzy;
  };
  const own = new Set(item.blocks.map(({ block }) => block.id));
  for (const link of links.get(entry) ?? [])
    if (link.row === undefined || own.has(link.target)) add(link);
  for (const { block, cell, notes = [] } of item.rows?.rows ?? [])
    for (const { id, entry } of [block, ...notes])
      for (const link of links.get(entry) ?? [])
        if (link.target === id && link.row === cell) add(link);
  return [...found.values()];
}
