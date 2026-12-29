// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { titleCase } from "../case.ts";
import { settingsFor, slug } from "../config.ts";
import { parseEntryHeading } from "../entries.ts";
import type {
  Block,
  BookEntry,
  BooksConfig,
  EntryHead,
  EntryUnit,
  ExcerptEntry,
  Unit,
} from "../types.ts";

/** The PDF pages an `excerpt` book's entries are printed on, ascending: the only ones read. */
export function excerptPages(entries: readonly ExcerptEntry[]): number[] {
  return [...new Set(entries.flatMap((e) => e.pdfPages))].sort((a, b) => a - b);
}

/** What differs between `own`, an entry's blocks, and the count and hash its list states, or undefined; never text [EXTRACT-045]. */
export function blocksDiffer(
  own: readonly Block[],
  listed: ExcerptEntry,
): string | undefined {
  const sha = createHash("sha256")
    .update(JSON.stringify(own.map((b) => [b.kind, b.text, b.cells ?? null])))
    .digest("hex");
  return own.length === listed.blocks && sha === listed.blocksSha
    ? undefined
    : `${own.length} blocks with the hash ${sha}, listed as ${listed.blocks} with ${listed.blocksSha}`;
}

const pathOf = (u: Unit): string => u.structPath.join("/");

/** The traits of a trait line drawn as a table: every filled cell is in capitals, and it is printed close below `head` at the same left edge; otherwise empty. */
function tableTraits(u: Unit, head: Unit): string[] {
  const gap = head.bbox[1] - u.bbox[3];
  const beside = Math.abs(u.bbox[0] - head.bbox[0]) <= head.size;
  if (u.pdfPage !== head.pdfPage || !beside || gap < -1 || gap > head.size)
    return [];
  const cells = (u.cells?.flat() ?? []).filter((c) => c.trim() !== "");
  return cells.every((c) => /\p{Lu}/u.test(c) && !/\p{Ll}/u.test(c))
    ? cells
    : [];
}

/** The traits of the unit after the heading `head`: a trait line or a table drawn as one, in the heading's own section; otherwise empty. */
function traitsAfter(head: Unit, u: Unit): string[] {
  if (u.cells !== undefined) {
    const inSection = [pathOf(head), `${pathOf(head)}/P`].includes(pathOf(u));
    return inSection ? tableTraits(u, head) : [];
  }
  const inSection = pathOf(u) === pathOf(head) && u.sect === head.sect;
  return u.role === "TraitLine" && inSection ? [u.text] : [];
}

/**
 * Calls `bad` unless every unit of `body` is a tagged paragraph in the entry's own section, all in one size. On a page
 * after the heading's the section is that of `closing`, the text that ends the entry, because sections are counted per page.
 */
function ownTextOnly(
  head: Unit,
  body: readonly Unit[],
  closing: Unit,
  bad: (what: string) => never,
): void {
  // `head` comes last, so its section wins on its own page.
  const sects = new Map([closing, head].map((u) => [u.pdfPage, u.sect]));
  for (const u of [...body, closing]) {
    const on = `on PDF page ${u.pdfPage}`;
    if (u !== closing) {
      if (u.cells !== undefined) bad(`a table ${on}`);
      if (u.role !== "P") bad(`a ${u.role} ${on}`);
    }
    if (!sects.has(u.pdfPage)) sects.set(u.pdfPage, u.sect);
    if (pathOf(u) !== pathOf(head) || u.sect !== sects.get(u.pdfPage))
      bad(`text of another section ${on}`);
    if (u !== closing && u.size !== body[0]?.size)
      bad(`text in another size ${on}`);
  }
}

/**
 * The units of the listed entries alone, each under its stated path [EXTRACT-045]. An entry runs from its heading to
 * the next entry heading, or the next text set at least as large. A listed entry that is missing, repeated, of
 * another type or level, or without an end on its pages is an error, and so is any text there that isn't provably its own.
 */
export function excerptUnits(
  units: readonly Unit[],
  book: BookEntry,
  config: BooksConfig,
): EntryUnit[] {
  const fonts = settingsFor(config, book).styledHeadingFonts ?? [];
  const heads = units.map((u) =>
    u.cells === undefined && fonts.includes(u.font)
      ? parseEntryHeading(u.text, config.entryTypes)
      : undefined,
  );
  const readEntry = (listed: ExcerptEntry) => {
    const pages = listed.pdfPages.join(", ");
    const bad = (what: string): never => {
      throw new Error(`${listed.heading}: ${what}`);
    };
    const onPages = (u: Unit): boolean => listed.pdfPages.includes(u.pdfPage);
    const at = units.flatMap((u, i) =>
      onPages(u) && slug(heads[i]?.name ?? "") === slug(listed.heading)
        ? [i]
        : [],
    );
    if (at.length > 1) bad(`${at.length} headings on PDF page ${pages}`);
    const start = at[0] ?? bad(`no heading on PDF page ${pages}`);
    const head = heads[start] as EntryHead;
    const loose = units.find((u) => u.noMcid === true && onPages(u));
    if (loose !== undefined) bad(`untagged text on PDF page ${loose.pdfPage}`);
    if (head.type !== listed.type || head.level !== listed.level)
      bad(
        `listed as ${listed.type} ${listed.level}, printed as ${head.type} ${head.level}`,
      );
    const first = units[start] as Unit;
    const length = units
      .slice(start + 1)
      .findIndex(
        (u, i) =>
          heads[start + 1 + i] !== undefined ||
          (u.cells === undefined &&
            u.text.trim() !== "" &&
            u.size >= first.size),
      );
    const end = start + 1 + length;
    const closing = units[end];
    if (length < 0 || closing === undefined || !onPages(closing))
      return bad(`no end on PDF page ${pages}`);
    const own = units.slice(start, end);
    const traits = own[1] === undefined ? [] : traitsAfter(first, own[1]);
    ownTextOnly(first, own.slice(traits.length > 0 ? 2 : 1), closing, bad);
    const entryPath = [
      ...listed.under,
      titleCase(head.name, undefined, config.keepCaps),
    ];
    const placed = own.map((u, i): EntryUnit => ({
      ...u,
      ...(i === 1 &&
        traits.length > 0 && { role: "TraitLine", text: traits.join(" ") }),
      headings: listed.under,
      entry: head,
      entryPath,
    }));
    return { start, placed };
  };
  return (book.entries ?? [])
    .map(readEntry)
    .sort((a, b) => a.start - b.start)
    .flatMap((e) => e.placed);
}

const squeezed = (text: string): string =>
  text.replace(/\s+/g, "").toLowerCase();

/**
 * Whether an unregistered PDF is another copy of the `excerpt` book `book` [EXTRACT-046]: its file name holds the
 * title's words in order, or its `text` prints the book's own copyright notice.
 */
export function isCopyOf(book: BookEntry, file: string, text: string): boolean {
  const words = slug(basename(file).replace(/\.pdf$/i, "")).split("-");
  let next = 0;
  for (const word of slug(book.title).split("-")) {
    const at = words.indexOf(word, next);
    next = at < 0 ? Infinity : at + 1;
  }
  const otherVolume = /^\d{1,2}$/.test(words[next] ?? "");
  const aboutTheBook = words.some((w) => ["errata", "faq", "blog"].includes(w));
  if (next !== Infinity && !otherVolume && !aboutTheBook) return true;
  return squeezed(text)
    .split(`${squeezed(book.title)}©`)
    .slice(1)
    .some((after) => /^\d{4},paizoinc/.test(after));
}
