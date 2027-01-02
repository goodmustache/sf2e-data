// SPDX-License-Identifier: Apache-2.0
// The corpus as entries and sentences, for the draft and the text check (DATA-044, DATA-045, DATA-049).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readBlocksFile } from "./extract/blocks.ts";
import type { Block } from "./extract/types.ts";

export interface CorpusEntry {
  /** The corpus's entry id; for a definition and an errata item, the id of the block that starts it. */
  id: string;
  /**
   * The entry's name in title case; the term, as printed, for a definition; the id for an errata item; empty for text
   * outside every heading.
   */
  name: string;
  /** As printed in the heading, such as `FEAT`, or for a definition its kind, such as `weapon trait`. */
  type?: string;
  level?: string;
  /** The printed page the entry starts on; empty where none is printed, as in an errata document. */
  page: string;
  blocks: Block[];
}

/** The blocks of a book in the corpus folder `root` (`raw/corpus`), in its order. Throws when the book isn't built. */
export function readBook(root: string, book: string): Block[] {
  const path = join(root, book, "blocks.jsonl");
  if (!existsSync(path))
    throw new Error(`${book} isn't in the corpus: ${path} is missing`);
  return readBlocksFile(path);
}

type Term = Pick<CorpusEntry, "name" | "type">;

/** The heading of a book's glossary. */
const GLOSSARY = /^glossary (?:&|and) index$/i;

const SENTENCE_END = /[.!?](?: |$)/;

/** What an index line has after its term: page numbers, the first one of another book too, as in "Core Book 35". */
const PAGES = /^(?:\p{Lu}\S* )*\d/u;

/** The last word in the brackets after a term that says what kind of thing the term is. */
const TERM_KIND =
  /\b(?:trait|condition|material|type|skill|action|activity|size|rank|sense|class|area)$/;

/** A term with the brackets after it and the rest, without the action icons between them. */
function bracketsOf(text: string) {
  const plain = text.replace(/ \[[a-z-]+\](?= )/g, "");
  const [, name = "", bracket = "", rest = ""] =
    /^([^()]+) \(([^)]*)\) ?(.*)/s.exec(plain) ?? [];
  return { plain, name, bracket, rest };
}

/** Whether a paragraph of a glossary is more than a term with page numbers. A definition can lack its full stop. */
function isProse(text: string): boolean {
  const { bracket, rest } = bracketsOf(text);
  return (
    SENTENCE_END.test(text) ||
    (TERM_KIND.test(bracket) && rest !== "" && !PAGES.test(rest))
  );
}

const SMALL_WORD = /^(?:an?|and|in|of|or|the|to|with)$/;

/** How many words at the start of `words` are a term, which no mark but a comma can be in; 0 for none. */
function termLength(words: string[]): number {
  let length = 0;
  if (/^\p{Ll}/u.test(words[0]!)) {
    // An acronym in the term doesn't start its definition, but the word "A" does.
    length = words.findIndex((w) => /^\p{Lu}(?:$|\P{Lu})/u.test(w));
    if (length < 0) length = words.findIndex((w) => /^an?$/.test(w));
  } else {
    // Both the term and its definition start with a capital, so the last one in a row starts the definition.
    const isCapital = (w = "") => /^\p{Lu}/u.test(w);
    for (const [i, word] of words.entries()) {
      if (isCapital(word)) length = i;
      else if (!SMALL_WORD.test(word)) break;
    }
    if (length === 0 && isCapital(words[2])) length = 2;
  }
  const term = words.slice(0, Math.max(length, 0));
  const isTerm = term.some((w) => !SMALL_WORD.test(w.toLowerCase()));
  return isTerm && !/^[^\p{L}\p{N}]|[.!?:;()•]/u.test(term.join(" "))
    ? length
    : 0;
}

/** The term that a paragraph of a glossary defines, with its kind when one is printed; none when it defines nothing. */
function termOf(text: string): Term | undefined {
  const { plain, name, bracket } = bracketsOf(text);
  // With a further capitalised word after it, a whole term is what stands before that word.
  if (
    name !== "" &&
    termLength([...name.split(" "), "X"]) === name.split(" ").length
  )
    return { name, ...(TERM_KIND.test(bracket) ? { type: bracket } : {}) };
  const words = plain.split(" ");
  const length = termLength(words);
  return length === 0 ? undefined : { name: words.slice(0, length).join(" ") };
}

/** A section that defines traits as `Name: text`; its group is what the traits are for, none for any thing. */
const TRAIT_SECTION =
  /^(?:New (?=Traits)|(?:New )?((?:Starship )?Weapon|Armor|Shield|Item) )Traits$/;

/** The trait that a paragraph under `heading` defines; none when it defines nothing. */
function traitOf(text: string, heading: string): Term | undefined {
  const name = /^(\p{Lu}[^.!?:;()•]*)(?: \([^)]*\))?: /u.exec(text)?.[1];
  if (name === undefined) return undefined;
  if (!name.split(" ").every((w) => /^\p{Lu}/u.test(w) || SMALL_WORD.test(w)))
    return undefined;
  const of = TRAIT_SECTION.exec(heading)?.[1];
  return { name, type: of ? `${of.toLowerCase()} trait` : "trait" };
}

/**
 * The entries of `blocks`, each with all its blocks, also when others stand between them. A definition in a glossary
 * or a trait section and an errata item are entries of their own, apart from the entry around them.
 */
export function entriesOf(blocks: Block[]): CorpusEntry[] {
  const own = new Map<string, Term>();
  /** By glossary or section, the definition that a paragraph without a term continues. */
  const open = new Map<string, string>();
  const idOf = ({ id, entry, headings, kind, text = "" }: Block): string => {
    if (kind === "errata-item") {
      own.set(id, { name: id });
      return id;
    }
    const heading = headings.at(-1) ?? "";
    const isGlossary = kind === "rules" && GLOSSARY.test(heading);
    // A whole section can be printed as a box.
    const isTraits =
      (kind === "rules" || kind === "sidebar") && TRAIT_SECTION.test(heading);
    if (!isGlossary && !isTraits) return entry;
    if (isGlossary && !isProse(text)) {
      open.delete(entry);
      return entry;
    }
    const term = isGlossary ? termOf(text) : traitOf(text, heading);
    if (term) {
      own.set(id, term);
      open.set(entry, id);
    }
    return open.get(entry) ?? entry;
  };
  return [...Map.groupBy(blocks, idOf)].map(([id, of]) => {
    const first = of[0]!;
    return {
      id,
      ...(own.get(id) ?? {
        name: first.headings.at(-1) ?? "",
        ...(first.entryType === undefined ? {} : { type: first.entryType }),
        ...(first.level === undefined ? {} : { level: first.level }),
      }),
      page: first.page ?? "",
      blocks: of,
    };
  });
}

export const headingsOf = (entry: CorpusEntry): string[] =>
  entry.blocks[0]!.headings;

/** Whether the book prints the entry as a box beside its text. */
export const isBoxed = ({ blocks }: CorpusEntry): boolean =>
  blocks.find(({ kind }) => kind !== "heading")?.kind === "sidebar";

/** The printed types, in lowercase, that make up an entity type of another name. */
const ENTITY_TYPES: Readonly<Record<string, string>> = {
  augmentation: "item",
  cantrip: "spell",
  crystal: "item",
  focus: "spell",
  upgrade: "item",
};

/**
 * Whether the entry's printed type is one of `entityType`, the id prefix of an entity such as `class-feature`. An
 * entry without a printed type fits every one.
 */
export function fitsType({ type }: CorpusEntry, entityType: string): boolean {
  if (type === undefined) return true;
  const printed = type.toLowerCase();
  return (
    (ENTITY_TYPES[printed] ?? printed.replaceAll(" ", "-")) === entityType ||
    (entityType === "material" && printed === "item") ||
    (entityType === "trait" && printed.endsWith(" trait"))
  );
}

/** Words that a period follows inside a sentence. A single letter, as in "e.g.", counts too. */
const ABBREVIATIONS: ReadonlySet<string> = new Set(
  "approx dr etc inc jr mr mrs ms pp prof sr st vol vs".split(" "),
);

/** A space after an end mark and before what can start a sentence. */
const BREAK =
  /(?<=[.!?]["'”’)\]]*) (?=["'“‘([]*[\p{Lu}\p{N}•]|\[(?:one-action|two-actions|three-actions|reaction|free-action)\])/gu;

const EMPHASIS =
  /(\*{1,3})(?=\S)([^*]+?)(?<=\S)\1|(?<![\p{L}\p{N}_])(_{1,3})(?=\S)(.+?)(?<=\S)\3(?![\p{L}\p{N}_])/gu;

function withoutEmphasis(text: string): string {
  const plain = text.replace(
    EMPHASIS,
    (_, _star, starred?: string, _line?: string, lined?: string) =>
      starred ?? lined ?? "",
  );
  return plain === text ? text : withoutEmphasis(plain);
}

/**
 * The sentences of `markdown` with whitespace and emphasis normalized and action icons kept as tokens. A blank line
 * ends a sentence. A doubtful end, such as one after an abbreviation, doesn't: it joins two sentences.
 */
export function sentencesOf(markdown: string): string[] {
  return markdown.split(/\n\s*\n/).flatMap((paragraph) => {
    const text = withoutEmphasis(paragraph.replace(/\s+/g, " ").trim());
    if (text === "") return [];
    const sentences: string[] = [];
    let from = 0;
    for (const { index } of text.matchAll(BREAK)) {
      const before = text.slice(from, index);
      const word = /(\p{L}+)\.$/u.exec(before)?.[1]?.toLowerCase();
      if (before.endsWith("..")) continue;
      if (word !== undefined && (word.length === 1 || ABBREVIATIONS.has(word)))
        continue;
      sentences.push(before);
      from = index + 1;
    }
    return [...sentences, text.slice(from)];
  });
}

/**
 * What can be the page numbers after a definition: after a sentence or a bracket, also with a book's abbreviation as in
 * "PC 12", after a number, or after a word that needs no number.
 */
const PAGE_NUMBERS =
  /(?:(?<=[.!?][)\]”’"']*|\))(?: \p{Lu}{2,})?|(?<=\d)|(?<=\p{L})(?<! (?:is|are|at|by|for|from|in|of|than|to|with))) \d+(?:[–-]\d+)?(?:, (?:\p{Lu}{2,} )?\d+(?:[–-]\d+)?)*$/u;

/** `text`, the last of `entry`, without the page numbers that a glossary prints after a definition. */
export function withoutPageNumbers(entry: CorpusEntry, text: string): string {
  const [first] = entry.blocks;
  // A definition has its first paragraph's id.
  if (first?.id !== entry.id || !GLOSSARY.test(first.headings.at(-1) ?? ""))
    return text;
  const isPhrase = !/[.!?]/.test(text);
  return text.replace(PAGE_NUMBERS, (numbers, at: number) =>
    isPhrase || !/\p{L}/u.test(text[at - 1]!) ? "" : numbers,
  );
}
