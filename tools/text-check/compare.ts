// SPDX-License-Identifier: Apache-2.0
// Compares the verbatim text of an entity with the entries of a book (DATA-044, DATA-049, DATA-051, DATA-055).
import { createHash } from "node:crypto";
import { escapeRegExp } from "../../scripts/cli.mjs";
import {
  type CorpusEntry,
  fitsType,
  headingsOf,
  sentencesOf,
  withoutPageNumbers,
} from "../corpus-text.ts";
import { benefitsIn, FEATURE, isAction } from "../draft/feature.ts";
import { startsWith } from "../extract/entries.ts";
import {
  clericSpellsIn,
  furtherEntries,
  belongsToAction,
  isActionOrFeat,
  isTermOf,
  separatorIn,
  separatorsIn,
  typesIn,
} from "../entity-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { slug } from "../extract/config.ts";
import type { Block } from "../extract/types.ts";
import { heldIn } from "./held.ts";

/** A verbatim block of an entity. */
export interface StoredBlock {
  /** Its JSON path, for the report. */
  path: string;
  /** The name of the proto field that holds it, such as `prerequisites_text`. */
  field: string;
  markdown: string;
  /** The printed page it states; empty where the book prints none. */
  page: string;
  /** For the note on a deity's spell, the spell's id. */
  spell?: string;
}

export interface Entity {
  id: string;
  name: string;
  /** Its verbatim blocks. */
  blocks: StoredBlock[];
  /** The labels of the lines that its fields hold. */
  fields?: ReadonlySet<string>;
  /** The same for each grade of an item that has a variant. */
  grades?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The data's entities of its type. */
  peers?: readonly Pick<Entity, "id" | "name">[];
  /** The keys (`keyOf`) of its blocks on the reviewed list. */
  reviewed?: ReadonlySet<string>;
}

export type Reason =
  | "no text"
  | "malformed table"
  | "no entry"
  | "not in the entry"
  | "cut sentence"
  | "sentence of another entry"
  | "row not in a table"
  | "wrong order"
  | "wrong page"
  | "text of another entity"
  | "no line with its label"
  | "differs from its label's line"
  | "not in the errata";

export interface Mismatch {
  path: string;
  page: string;
  reason: Reason;
  /** The sentences and rows at fault; the whole block when each of them is in the entry. */
  texts: string[];
  /** For text of another entity, its entry. */
  entry?: string;
  /** For the same and for what isn't in the entry, the hash that the reviewed list names it by. */
  hash?: string;
}

export interface Changed {
  path: string;
  /** The closest text of the book; empty when `to` is new. */
  from: string;
  to: string;
  /** The words of `to` that the closest text lacks. */
  adds: string[];
  /** The words of `from` that `to` lacks. */
  drops: string[];
  /** Those of `drops` that no errata item has. */
  lost: string[];
  /** Set when no errata item has `to` whole, apart from its end mark. */
  unquoted?: true;
  /** The text of the book that a new `to` is like, when the block still has it. */
  beside?: string;
}

/** Where a block's text stands when no candidate has it. */
export interface Elsewhere {
  path: string;
  page: string;
  entry: string;
  headings: string[];
}

/** What the check found for one entity. All text in it is book text. */
export interface EntityReport {
  id: string;
  /** How many verbatim blocks were compared. */
  blocks: number;
  mismatches: Mismatch[];
  /** The blocks that hold a table or statistics of another entry. */
  borrowed: { path: string; entry: string }[];
  /** The blocks that hold text of a single other entry on their page. */
  elsewhere: Elsewhere[];
  /** The blocks that aren't in their entry and that the reviewed list confirms on the page. */
  confirmed: { path: string; page: string }[];
  /** The keys of the blocks that only the reviewed list passes. */
  reviewed: string[];
  /** The blocks that an errata moves from another entry. */
  moved: { path: string; entry: string }[];
  /** The sentences that an errata changes. */
  changed: Changed[];
  notStored: { entry: string; page: string; text: string }[];
  /** The labels on the lines that are left out of `notStored`, because a field holds them. */
  held: string[];
  /** The candidates that no block uses. */
  unused: { entry: string; page: string }[];
  /** How many candidates there are when the id names an owner that none of them has; else 0. */
  untied: number;
}

/** A unit that an errata can have changed into a token. */
export interface Near {
  /** How many units it stands for: two when the corpus cuts the sentence. */
  length: number;
  /** How many of its words the token keeps, and how many it has. */
  kept: number;
  words: number;
  change: Changed;
}

/** A stored sentence, or one row of a stored table. */
export interface Token {
  text: string;
  row?: string[];
  /** Which table of the block the row is in. */
  table?: number;
  /** Whether that table lacks the line under its header row. */
  malformed?: boolean;
  /** For a text that an errata changes: the units it can stand for, by index. None when it is new. */
  near?: Map<number, Near>;
}

/** A sentence of an entry, or one row of a table in it. */
export interface Unit {
  /** Its text, then what may be stored in its place, such as a definition without its term. */
  forms: string[];
  /** The printed pages on which it can start. */
  page: number;
  end: number;
  row?: string[];
  table?: number;
  /** Whether it starts a list item, which is a paragraph of its own. */
  item: boolean;
  /** Whether nobody misses it: a heading, a trait line or a banner row. */
  silent: boolean;
  /** For a sentence of a note below a table, the index of the note's row. */
  note?: number;
  /** Whether another entity may hold it: text of a table or of statistics. */
  shared: boolean;
  /** Whether the next unit can be the rest of its sentence, which the corpus cuts into two paragraphs. */
  cut?: boolean;
}

/** What an entry prints after a label, with the units it stands in. */
export interface Field {
  label: string;
  value: string;
  page: number;
  end: number;
  units: number[];
}

export interface Text {
  units: Unit[];
  fields: Field[];
}

/** The label that a proto field's text is printed after. */
export const LABELS: Readonly<Record<string, string>> = {
  prerequisites_text: "Prerequisites",
  frequency: "Frequency",
  trigger: "Trigger",
  requirements: "Requirements",
  edicts: "Edicts",
  anathema: "Anathema",
  cost: "Cost",
  secondary_casters: "Secondary Casters",
  primary_check: "Primary Check",
  secondary_checks: "Secondary Checks",
};
const SPELLS = "Cleric Spells";

/** The fields that have one block for each act of their label's line. */
export const hasActs = ({ field }: StoredBlock): boolean =>
  field === "edicts" || field === "anathema";

// Private-use characters stand for characters that aren't Markdown marks.
const SHIELD = 0xe000;
const shield = (c: string): string =>
  String.fromCharCode(SHIELD + c.charCodeAt(0));
const unshield = (text: string): string =>
  text.replace(/[\uE000-\uE07F]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - SHIELD),
  );
/** As `unshield`, but emphasis marks stay shielded for `sentencesOf`. */
const unshieldText = (text: string): string =>
  text.replace(/[\uE000-\uE07F]/g, (c) =>
    c === shield("*") || c === shield("_") ? c : unshield(c),
  );

/** `text` with straight quotes and apostrophes, which count as equal to curly ones. */
export const straight = (text: string): string =>
  text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

/** The text of a corpus block, in which no character is a Markdown mark. */
const printed = (text: string): string =>
  straight(text).replace(/[*_]/g, shield);

const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/** `text` with its raised digits, such as the marks of footnotes, as plain ones. */
const lowered = (text: string): string =>
  text.replace(/[⁰¹²³⁴-⁹]/g, (digit) => String(SUPERSCRIPTS.indexOf(digit)));

/** The marks of footnotes: asterisks directly after a word. */
const MARKS = /(?<=[\p{L}\p{N})])\*+(?![\p{L}\p{N}])/gu;

const split = (text: string): string[] =>
  sentencesOf(text).map((sentence) => unshield(sentence).replace(MARKS, ""));

const cellOf = (text: string): string =>
  lowered(split(unshieldText(text)).join(" "));

export const rowText = (row: string[]): string => `| ${row.join(" | ")} |`;

export const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, i) => from + i);

/** The list items in a paragraph, without their bullets, and the text before them. */
const itemsIn = (text: string): string[] => text.split(/\s*(?:^|\s)•\s+/);

const cellsIn = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|");

/** Whether `line` is the line under a table's header row. */
const isDelimiter = (line: string, header: string): boolean => {
  const cells = cellsIn(line);
  return (
    cells.length === cellsIn(header).length &&
    cells.every((cell) => /^:?-+:?$/.test(cell.trim()))
  );
};

/** The sentences and table rows of a stored block, in order. */
export function tokensOf(markdown: string): Token[] {
  const lines = straight(markdown)
    .replace(/\\\n/g, " ")
    .replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => shield(c))
    .split("\n");
  const tokens: Token[] = [];
  let paragraph: string[] = [];
  let rows: string[] = [];
  let tables = 0;
  const flush = (): void => {
    for (const item of itemsIn(unshieldText(paragraph.join("\n"))))
      for (const text of split(item)) tokens.push({ text });
    const [header = "", second] = rows;
    const malformed = second === undefined || !isDelimiter(second, header);
    for (const line of malformed ? rows : rows.toSpliced(1, 1)) {
      const row = cellsIn(line).map(cellOf);
      tokens.push({
        text: rowText(row),
        row,
        table: tables,
        ...(malformed ? { malformed } : {}),
      });
    }
    tables++;
    paragraph = [];
    rows = [];
  };
  for (const line of lines) {
    const isRow = /^\s*\|/.test(line);
    const item = /^\s*(?:[-*+•]\s+|(?=\d+[.)]\s))(.*)/.exec(line);
    if (item || line.trim() === "" || isRow !== rows.length > 0) flush();
    if (isRow) rows.push(line);
    else paragraph.push(item?.[1] ?? line);
  }
  flush();
  return tokens;
}

const pageNumber = (page: string | null): number => Number(page ?? "");

const pagesOf = ({ page, pdfPage, pageEnd = pdfPage }: Block) => ({
  page: pageNumber(page),
  end: pageNumber(page) + pageEnd - pdfPage,
});

/** A label at the start of a line, after a semicolon, or after an action's icon and traits. */
const LABEL =
  /(?:^|(?<=; )|(?<=\[[a-z-]+\] (?:\([^)]*\) )?))(?=(?:Prerequisites|Frequency|Trigger|Requirements|Cost|Secondary Casters|Primary Check|Secondary Checks|Effect|Edicts|Anathema|Cleric Spells) )/;

/** A word before a colon that names a part of an entry, not an entity. */
const PART =
  /^(?:Prerequisites|Frequency|Trigger|Requirements|Effect|Edicts|Anathema|(?:Critical )?(?:Success|Failure))$/;

/** `Name: text`, as a list prints an entity. */
const NAMED = /^([^.:!?•]{1,60}): (.*)$/s;

interface Piece {
  block: Block;
  text: string;
  page: number;
  end: number;
  /** Whether the next piece can continue its last sentence. */
  cut: boolean;
}

const isProse = ({ kind, cells }: Block): boolean =>
  !cells && !["stat-block", "heading", "trait-line"].includes(kind);

const isCaption = ({ kind }: Block): boolean =>
  kind === "caption" || kind === "map-label";

/** The words with which a paragraph of eight or more words reads as a sentence, also after an outcome's label. */
const SENTENCE_START =
  /^(?:(?:Critical )?(?:Success|Failure) )?(?:The|An?|You|Your|When|If|As|This|These|Each|Once|While|With|In|On|At|For|It|Its|They|Their|To|Some|Many|Any|All|Most|Until|After|Before|By|From|One|Unless)\b/;

/** Whether a paragraph without an end mark reads as sentences, unlike a list item, a name or a labelled value. */
const isOpen = (text: string): boolean =>
  !/[.!?:;…]["')\]]*$/.test(text) &&
  !text.includes("•") &&
  text.search(LABEL) !== 0 &&
  (split(text).length > 1 ||
    (text.split(/\s+/).length >= 8 && SENTENCE_START.test(text)));

/** Whether a paragraph starts with nothing that begins another part of the entry. */
const isPlain = (text: string): boolean =>
  !/^(?:[•\p{Ll}]|(?:Critical )?(?:Success|Failure)\b|Heightened\b)/u.test(
    text,
  ) &&
  text.search(LABEL) !== 0 &&
  !NAMED.test(text);

/**
 * The blocks of an entry with their text and pages. Of two paragraphs that the corpus cuts from one sentence, the
 * second is joined to the first when it starts in lowercase. Else the book may lack a period, so it only follows the
 * first, before any caption between them.
 */
function piecesOf(entry: CorpusEntry): Piece[] {
  const pieces: Piece[] = [];
  for (const block of entry.blocks) {
    const text = printed(block.text ?? "");
    const piece = { block, text, ...pagesOf(block), cut: false };
    const at = pieces.findLastIndex((p) => !isCaption(p.block));
    const last = pieces[at];
    if (!last || isCaption(block) || !isProse(last.block) || !isProse(block))
      pieces.push(piece);
    else if (/^\p{Ll}/u.test(text) && !/[.!?:;]["')\]]*$/.test(last.text)) {
      last.text += ` ${text}`;
      last.end = piece.end;
    } else if (isOpen(last.text) && isPlain(text)) {
      last.cut = true;
      pieces.splice(at + 1, 0, piece);
    } else pieces.push(piece);
  }
  return pieces;
}

/** The mark of a note below a table. */
const NOTE_MARK = /^(?:\* ?|[\d⁰¹²³⁴-⁹] )/;

/**
 * The forms of a note's sentence: with its mark as a plain and as a raised digit, and of the `first` one also without
 * it. The last is the form that errata change.
 */
function noteForms(sentence: string, first: boolean): string[] {
  const [mark = ""] = NOTE_MARK.exec(sentence) ?? [];
  const rest = sentence.slice(mark.length);
  const plain = lowered(mark);
  const raised = plain.replace(/\d/, (digit) => SUPERSCRIPTS[Number(digit)]!);
  return [plain, raised, first ? "" : plain].map((start) => start + rest);
}

/** What stands before a definition's text: its term, the action icons and the brackets after it. */
function termBefore(entry: CorpusEntry): RegExp | undefined {
  const first = entry.blocks[0]!;
  if (first.id !== entry.id || first.kind === "errata-item") return undefined;
  const name = printed(entry.name);
  return new RegExp(
    `^${escapeRegExp(name)}(?: \\[[a-z-]+\\]| \\([^)]*\\))*:? `,
  );
}

/** The sentences of the notes below a table, whose rows are the `units` after `start`: of the rows of one cell after its last row of several. */
function notesOf(units: Unit[], cells: string[][]): Unit[] {
  const start = units.length - cells.length;
  const last = units.findLastIndex(
    ({ row }, i) => i >= start && row?.[1] !== undefined,
  );
  if (last === -1) return [];
  return units.slice(last + 1).flatMap(({ page, end }, i) =>
    split(unshieldText(printed(cells[last + 1 - start + i]![0]!))).map(
      (sentence, j) => ({
        forms: noteForms(sentence, j === 0),
        page,
        end,
        item: j === 0,
        silent: false,
        note: last + 1 + i,
        shared: false,
      }),
    ),
  );
}

function readText(entry: CorpusEntry): Text {
  const units: Unit[] = [];
  const fields: Field[] = [];
  const hasStatistics = entry.blocks.some((b) => b.kind === "stat-block");
  const term = termBefore(entry);
  const pieces = piecesOf(entry);
  const last = pieces.at(-1);
  if (last) last.text = withoutPageNumbers(entry, last.text);
  for (const [table, { block, text, page, end, cut }] of pieces.entries()) {
    const { kind, cells = [] } = block;
    const isBanner = (row: string[]) =>
      row.length === 1 && cells.some((r) => r.length > 1);
    for (const [i, cell] of cells.entries()) {
      const row = cell.map((c) => cellOf(printed(c)));
      units.push({
        forms: [rowText(row)],
        page,
        end: i === 0 ? page : end,
        row,
        table,
        item: false,
        silent: isBanner(row),
        shared: true,
      });
    }
    if (block.cells) {
      units.push(...notesOf(units, cells));
      continue;
    }
    const isHead = kind === "heading" || kind === "trait-line";
    const start = units.length;
    const add = (part: string, item: boolean, before?: RegExp): number[] => {
      const from = units.length;
      for (const [i, sentence] of split(part).entries()) {
        const rest =
          before && i === 0 ? sentence.replace(before, "") : sentence;
        units.push({
          forms: rest === sentence ? [sentence] : [sentence, rest],
          page,
          end: units.length === start ? page : end,
          item: item && i === 0,
          silent: isHead,
          shared: kind === "stat-block" || (isHead && hasStatistics),
        });
      }
      return range(from, units.length);
    };
    for (const [i, line] of itemsIn(text).entries())
      for (const [j, part] of line.split(LABEL).entries()) {
        const isItem = i > 0 && j === 0;
        const [, label, value = ""] =
          (part.search(LABEL) === 0 &&
            /^(Cleric Spells|Secondary Casters|Primary Check|Secondary Checks|\w+) (.*?);? ?$/s.exec(
              part,
            )) ||
          [];
        if (label === undefined || label === "Effect") {
          add(part, isItem, label ? /^Effect / : term);
          continue;
        }
        const own = add(part, isItem);
        const { page: from, end: to } = units[own[0]!]!;
        fields.push({
          label,
          value: split(value).join(" "),
          page: from,
          end: to,
          units: own,
        });
      }
    if (cut) units.at(-1)!.cut = true;
  }
  return { units, fields };
}

const read = new WeakMap<CorpusEntry, Text>();

/** The sentences, table rows and labelled fields of an entry, in the book's order. */
export function textOf(entry: CorpusEntry): Text {
  const text = read.get(entry) ?? readText(entry);
  read.set(entry, text);
  return text;
}

/** A name to compare: without case, and without a closing bracket such as "(Dex)" or "[Reaction]". */
export function nameKey(name: string): string {
  const [key = ""] = straight(name).split(/\s*(?:\([^()]*\)|\[[^[\]]*\])\s*$/);
  return key.toLowerCase();
}

/** The sections that print entities as paragraphs `Name: text`, with the entity type as an entry's type is printed. */
const LISTS: [RegExp, string][] = [
  [
    /^(?:Adventuring Gear|(?:Armor|Shield|(?:Installed |Starship )?Weapon) Descriptions|(?:Simple|Martial|Advanced) (?:Melee|Ranged) Weapons)$/i,
    "item",
  ],
  [/^Critical Specialization Effects$/i, "weapon group"],
  [/^Armor Specialization Effects$/i, "armor group"],
  [/^Key Terms$/i, "trait"],
];

function listedIn(entry: CorpusEntry): CorpusEntry[] {
  const found: CorpusEntry[] = [];
  let section = "";
  let current: CorpusEntry | undefined;
  for (const block of entry.blocks) {
    const heading = block.headings.at(-1) ?? "";
    if (heading !== section) current = undefined;
    section = heading;
    const type = LISTS.find(([name]) => name.test(heading))?.[1];
    if (type === undefined || !["rules", "sidebar"].includes(block.kind))
      continue;
    const [, name, text] = NAMED.exec(block.text ?? "") ?? [];
    if (name === undefined || PART.test(name)) {
      current?.blocks.push(block);
      continue;
    }
    current = {
      id: `${block.id}:${slug(name)}`,
      name,
      type,
      page: block.page ?? "",
      blocks: [{ ...block, text: text! }],
    };
    found.push(current);
  }
  return found;
}

const allListed = new WeakMap<CorpusEntry[], CorpusEntry[]>();
/** The entities that a list section prints as paragraphs, each as an entry. */
function listedOf(entries: CorpusEntry[]): CorpusEntry[] {
  const listed = allListed.get(entries) ?? entries.flatMap(listedIn);
  allListed.set(entries, listed);
  return listed;
}

const allSplit = new WeakMap<CorpusEntry[], CorpusEntry[]>();

/** The entries with each entity of a list section as an entry of its own, whose paragraphs the section doesn't keep. */
function splitLists(entries: CorpusEntry[]): CorpusEntry[] {
  const known = allSplit.get(entries);
  if (known) return known;
  const listed = listedOf(entries);
  const taken = new Set(listed.flatMap((e) => e.blocks.map(({ id }) => id)));
  const sections = entries.flatMap((entry) => {
    const blocks = entry.blocks.filter(({ id }) => !taken.has(id));
    if (blocks.length === entry.blocks.length) return [entry];
    return blocks.length > 0 ? [{ ...entry, blocks }] : [];
  });
  const split = [...sections, ...listed];
  allSplit.set(entries, split);
  return split;
}

/** What the entity's id has after the slug of its name; empty when that is all. */
function ownerOf({ id, name }: Pick<Entity, "id" | "name">): string {
  const rest = id.slice(id.indexOf(".") + 1);
  const names = [straight(name), nameKey(name)].map(entitySlug);
  if (names.includes(rest)) return "";
  const own = names.find((n) => rest.startsWith(`${n}-`));
  return own === undefined ? "" : rest.slice(own.length + 1);
}

const isUnder = ({ id }: Pick<CorpusEntry, "id">, owner: string): boolean =>
  id
    .split("/")
    .slice(1)
    .some((level) => level.replace(/[@#].*$/, "") === owner);

/** What a book can print after the name of an entity of a type. */
const NAME_ENDS: Readonly<Record<string, string>> = {
  background: "background",
  material: "ammunition",
};

/** The entries that print an entity of this name. */
function namedOf(
  type: string,
  name: string,
  entries: CorpusEntry[],
): CorpusEntry[] {
  const key = nameKey(name);
  const names = [key, `${key} ${NAME_ENDS[type] ?? ""}`];
  const fitting = [...entries, ...listedOf(entries)].filter((e) =>
    fitsType(e, type),
  );
  // One type of an item has only what the entry prints for all types and for its own.
  const typesOf = (entry: CorpusEntry): CorpusEntry[] =>
    type === "item"
      ? typesIn(entry)
          .filter((t) => entitySlug(t.name) === entitySlug(name))
          .map(({ blocks }) => ({ ...entry, blocks }))
      : [];
  const named = fitting.flatMap((e) => {
    const types = typesOf(e);
    return types.length > 0
      ? types
      : names.includes(nameKey(e.name))
        ? [e]
        : [];
  });
  return named.length > 0 || type !== "item"
    ? named
    : listedOf(entries).filter(
        (e) => fitsType(e, type) && isTermOf(e.name, name),
      );
}

/**
 * The entries that can be the entity's: its name, a type that fits its own, and its owner if any has that. Then those
 * whose text is the entity's too.
 */
export function candidatesOf(
  entity: Pick<Entity, "id" | "name">,
  entries: CorpusEntry[],
): CorpusEntry[] {
  const type = entity.id.split(".")[0]!;
  const named = namedOf(type, entity.name, entries);
  const owner = ownerOf(entity);
  const own = named.filter((e) => isUnder(e, owner));
  const main = own.length > 0 ? own : named;
  return [
    ...new Set([
      ...main,
      ...main.flatMap((e) => furtherEntries(type, e, entries)),
    ]),
  ];
}

/** Whether a stored row is the unit's. Markdown pads the one cell of a banner row to the table's width. */
const isRow = (stored: string[], { row = [], silent }: Unit): boolean =>
  (stored.length === row.length || silent) &&
  stored.every((cell, i) => cell === (row[i] ?? ""));

/**
 * How many units from `at` on are the token; 0 when they aren't. It is more than one when a doubtful end, which
 * joins two sentences of a stored paragraph, is the end of a corpus block.
 */
function lengthAt(token: Token, units: Unit[], at: number): number {
  const unit = units[at]!;
  if (token.near) return token.near.get(at)?.length ?? 0;
  if (token.row || unit.row)
    return token.row && unit.row && isRow(token.row, unit) ? 1 : 0;
  // Headings and trait lines are often printed in capitals.
  if (unit.silent)
    return unit.forms[0]!.toLowerCase() === token.text.toLowerCase() ? 1 : 0;
  for (const form of unit.forms) {
    let text = form;
    let next = at + 1;
    while (token.text.startsWith(`${text} `)) {
      const more = units[next];
      if (!more || more.row || more.item) break;
      text += ` ${more.forms[0]}`;
      next++;
    }
    if (text === token.text) return next - at;
  }
  return 0;
}

/** Whether the token is anywhere in `units`. */
export const isIn = (token: Token, units: Unit[]): boolean =>
  units.some((_, i) => lengthAt(token, units, i) > 0);

type Fits = (unit: Unit) => boolean;

/** A unit that the tokens before share, and how many of its words they keep. */
interface Shared {
  at: number;
  kept: number;
}

/**
 * The indexes of the units that each of `tokens` is, in order; none when they aren't. `starts` says whether the first
 * token may start at a unit, `follows` whether a later one may. A new text is no unit and may stand anywhere. Changed
 * texts in a row may be the same unit, as long as they keep no more words than it has.
 */
export function place(
  tokens: Token[],
  units: Unit[],
  starts: Fits = () => true,
  follows: Fits = () => true,
): number[][] | undefined {
  const step = (
    k: number,
    from: number,
    shared?: Shared,
  ): number[][] | undefined => {
    const token = tokens[k];
    if (!token) return [];
    const { near } = token;
    if (near?.size === 0) {
      const rest = step(k + 1, from);
      return rest && [[], ...rest];
    }
    const at = (i: number, before = 0): number[][] | undefined => {
      const end = i + lengthAt(token, units, i);
      const kept = before + (near?.get(i)?.kept ?? 0);
      const rest = step(k + 1, end, near && { at: i, kept });
      return rest && [range(i, end), ...rest];
    };
    const isLaterRow =
      k > 0 && token.row && token.table === tokens[k - 1]!.table;
    const table = isLaterRow ? units[from - 1]!.table : undefined;
    const tried = new Set<number>();
    for (const i of range(from, units.length)) {
      const unit = units[i]!;
      if (isLaterRow && unit.table !== table) break;
      if (tried.has(unit.table ?? -1)) continue;
      if (lengthAt(token, units, i) === 0) continue;
      if (!(k === 0 ? starts : follows)(unit)) continue;
      const found = at(i);
      if (found) return found;
      // The first match leaves the most text for the rest, but another table can hold rows that this one lacks.
      if (isLaterRow || unit.table === undefined) break;
      tried.add(unit.table);
    }
    const same = shared && !token.row && near?.get(shared.at);
    return same && shared.kept + same.kept <= same.words
      ? at(shared.at, shared.kept)
      : undefined;
  };
  return step(0, 0);
}

export const canStartOn =
  (page: string) =>
  (unit: Pick<Unit, "page" | "end">): boolean =>
    unit.page <= pageNumber(page) && pageNumber(page) <= unit.end;
export const isNotBefore =
  (page: string) =>
  (unit: Unit): boolean =>
    unit.end >= pageNumber(page);

/** Where `tokens` stand in the text of an entry whose units hold each of them, by the rules, or why they don't. */
export function locate(
  tokens: Token[],
  units: Unit[],
  page: string,
): number[][] | Reason {
  const onPage = canStartOn(page);
  const placed = place(tokens, units, onPage, isNotBefore(page));
  if (!placed || !units.some(onPage))
    return place(tokens, units) ? "wrong page" : "wrong order";
  const used = new Set(placed.flat());
  return units.some(({ cut }, i) => cut && used.has(i) !== used.has(i + 1))
    ? "cut sentence"
    : placed;
}

const allForms = new WeakMap<CorpusEntry[], Set<string>>();
function formsOf(entries: CorpusEntry[]): Set<string> {
  const forms =
    allForms.get(entries) ??
    new Set(entries.flatMap((e) => textOf(e).units.flatMap((u) => u.forms)));
  allForms.set(entries, forms);
  return forms;
}

/** Whether `text`, without its end mark, is whole words of a longer sentence. */
function isCut(text: string, units: Unit[]): boolean {
  const core = text.replace(/[.!?;]$/, "");
  const isWord = (c = "") => /[\p{L}\p{N}]/u.test(c);
  return units.some(({ forms: [form = ""] }) => {
    const at = form.indexOf(core);
    return at >= 0 && !isWord(form[at - 1]) && !isWord(form[at + core.length]);
  });
}

function reasonFor(
  token: Token,
  units: Unit[],
  entries: CorpusEntry[],
): Reason {
  if (token.row) return "row not in a table";
  if (formsOf(entries).has(token.text)) return "sentence of another entry";
  return isCut(token.text, units) ? "cut sentence" : "not in the entry";
}

/** What a block uses of a candidate. */
export interface Use {
  entry: CorpusEntry;
  units: number[];
  changed: Changed[];
}

export const isMismatch = (found: Use | Mismatch): found is Mismatch =>
  "reason" in found;

/** What the candidates print after the label of the block's field. */
export const fieldsFor = (
  { field }: StoredBlock,
  candidates: CorpusEntry[],
): (Field & { entry: CorpusEntry })[] =>
  candidates.flatMap((entry) =>
    textOf(entry)
      .fields.filter((f) => f.label === LABELS[field])
      .map((f) => ({ ...f, entry })),
  );

/** The index of the first of `acts` at which they aren't the whole `line`; none when they are. */
function differenceIn(acts: string[], line: string): number | undefined {
  const separator = separatorIn(line);
  let rest = line;
  for (const [i, act] of acts.entries()) {
    if (rest === "" || !rest.startsWith(act)) return i;
    rest = rest.slice(act.length);
    if (i === acts.length - 1) return rest === "" ? undefined : i;
    if (rest === "") continue;
    const found = separator.exec(rest);
    if (found?.index !== 0) return i;
    rest = rest.slice(found[0].length);
  }
  return undefined;
}

/** A labelled field: its value, or its acts, which are the whole of a label's line. */
function findField(
  blocks: StoredBlock[],
  values: string[],
  candidates: CorpusEntry[],
): Use | Mismatch {
  const lines = fieldsFor(blocks[0]!, candidates).map((line) => ({
    ...line,
    differs: differenceIn(values, line.value),
    elsewhere: blocks.findIndex(({ page }) => !canStartOn(page)(line)),
  }));
  const whole = lines.filter(({ differs }) => differs === undefined);
  const use = whole.find(({ elsewhere }) => elsewhere === -1);
  if (use) return { entry: use.entry, units: use.units, changed: [] };
  const [at, reason]: [number, Reason] = whole[0]
    ? [whole[0].elsewhere, "wrong page"]
    : lines.length > 0
      ? [
          Math.max(...lines.map(({ differs }) => differs!)),
          "differs from its label's line",
        ]
      : [0, "no line with its label"];
  const { path, page } = blocks[at]!;
  return { path, page, reason, texts: [values[at]!] };
}

/** The note of a deity's spell: the whole of the brackets at that spell. */
function findNote(
  { path, page, spell }: StoredBlock,
  note: string,
  candidates: CorpusEntry[],
): Use | Mismatch {
  const lines = candidates.flatMap((entry) =>
    textOf(entry)
      .fields.filter(({ label }) => label === SPELLS)
      .map((line) => ({ ...line, entry })),
  );
  const same = lines.filter(({ value }) =>
    clericSpellsIn(value)?.some(
      (s) => `spell.${entitySlug(s.name)}` === spell && s.note === note,
    ),
  );
  const use = same.find(canStartOn(page));
  if (use) return { entry: use.entry, units: [], changed: [] };
  let reason: Reason = "no line with its label";
  if (same.length > 0) reason = "wrong page";
  else if (lines.length > 0) reason = "differs from its label's line";
  return { path, page, reason, texts: [note] };
}

/** The entries with text on `page`; a paragraph `Name: text` with the entity's name is only its text. */
const othersOn = (
  page: string,
  name: string,
  entries: CorpusEntry[],
): CorpusEntry[] =>
  entries
    .filter((entry) => textOf(entry).units.some(canStartOn(page)))
    .map((entry) => ({
      ...entry,
      blocks: entry.blocks.map((block) => {
        const [, term = "", text] = NAMED.exec(block.text ?? "") ?? [];
        return nameKey(term) === nameKey(name) ? { ...block, text } : block;
      }),
    }));

/** The texts that the closest entry of the page lacks; all of them when none is close or it lacks none. */
function missingOnPage(tokens: Token[], others: CorpusEntry[]): string[] {
  const [least = []] = others
    .map((e) => tokens.filter((t) => !isIn(t, textOf(e).units)))
    .sort((a, b) => a.length - b.length);
  return (least.length > 0 ? least : tokens).map((t) => t.text);
}

/** The candidate that holds the block's text by the rules, or why none does. */
function find(
  name: string,
  block: StoredBlock,
  tokens: Token[],
  candidates: CorpusEntry[],
  entries: CorpusEntry[],
): Use | Mismatch {
  const { path, page } = block;
  const all = tokens.map((t) => t.text);
  if (candidates.length === 0)
    return {
      path,
      page,
      reason: "no entry",
      texts: missingOnPage(tokens, othersOn(page, name, entries)),
    };
  if (LABELS[block.field])
    return findField([block], [all.join(" ")], candidates);
  if (block.spell !== undefined)
    return findNote(block, all.join(" "), candidates);
  const located = candidates.map((entry) => {
    const { units } = textOf(entry);
    return { entry, units, at: locate(tokens, units, page) };
  });
  for (const { entry, at } of located)
    if (typeof at !== "string") return { entry, units: at.flat(), changed: [] };
  // The candidate that lacks the fewest sentences is the one that was meant.
  const lacking = located
    .map(({ units, at }) => ({
      units,
      at: at as Reason,
      missing: tokens.filter((t) => !isIn(t, units)),
    }))
    .sort((a, b) => a.missing.length - b.missing.length);
  const { units, missing } = lacking[0]!;
  if (missing[0])
    return {
      path,
      page,
      reason: reasonFor(missing[0], units, entries),
      texts: missing.map((t) => t.text),
    };
  const whole = lacking.filter((c) => c.missing.length === 0).map((c) => c.at);
  // The first of these is the closest to a match.
  const reason = (["cut sentence", "wrong page", "wrong order"] as const).find(
    (r) => whole.includes(r),
  )!;
  return { path, page, reason, texts: all };
}

/** What an errata changes in a block whose text `units` hold; none when they don't hold it. */
type Holds = (units: Unit[]) => Changed[] | undefined;

/** An entry that isn't the entity's and holds a block, with what an errata changes in it. */
interface Holder {
  entry: CorpusEntry;
  changed: Changed[];
}

/** The other entries of the page whose tables and statistics are all of a block's text. */
const lendersOf = (
  page: string,
  candidates: CorpusEntry[],
  entries: CorpusEntry[],
  holds: Holds,
): Holder[] =>
  entries.flatMap((entry) => {
    if (candidates.includes(entry)) return [];
    const units = textOf(entry).units.filter((u) => u.shared);
    const changed = units.some(canStartOn(page)) ? holds(units) : undefined;
    return changed ? [{ entry, changed }] : [];
  });

/** The types whose entities a book also describes in general sections. */
const DESCRIBED_ELSEWHERE: ReadonlySet<string> = new Set([
  "action",
  "armor-group",
  "class",
  "class-feature",
  "damage-type",
  "feat",
  "heritage",
  "item",
  "movement",
  "progression",
  "ritual",
  "sense",
  "skill",
  "spell",
  "subclass",
  "tradition",
  "trait",
  "weapon-group",
]);

const allFeatures = new WeakMap<CorpusEntry[], ReadonlySet<string>>();
/** The ids of the entries that are a class feature or a printed action. */
function featuresOf(entries: CorpusEntry[]): ReadonlySet<string> {
  const features =
    allFeatures.get(entries) ??
    new Set(FEATURE.select(entries).flatMap((all) => all.map(({ id }) => id)));
  allFeatures.set(entries, features);
  return features;
}

/** The heading of a skill ends in its attribute, such as "Stealth (Dex)". */
const SKILL_HEADING = / \((?:Str|Dex|Con|Int|Wis|Cha)\)$/i;

const VERSATILE = " (Heritage)";

/** Whether `entry` is about every heritage of a section that holds one of `own`, a heritage's entries. */
function isAboutHeritages(
  entry: CorpusEntry,
  own: CorpusEntry[],
  entries: CorpusEntry[],
): boolean {
  const headings = headingsOf(entry);
  if (own.some((heritage) => startsWith(headingsOf(heritage), headings)))
    return true;
  return (
    headings.at(-2) === "Versatile Heritages" &&
    own.some(({ name }) => name.endsWith(VERSATILE)) &&
    !entries.some(({ name }) => name === `${entry.name}${VERSATILE}`)
  );
}

/** Whether `entry` is a printed action that follows one of `own`, a subclass's entries, before the next subclass's. */
function isActionOf(
  entry: CorpusEntry,
  own: CorpusEntry[],
  entries: CorpusEntry[],
): boolean {
  if (!isAction(entry)) return false;
  const section = headingsOf(entry).slice(0, -1).join("\n");
  const around = entries
    .slice(
      0,
      entries.findIndex(({ id }) => id === entry.id),
    )
    .findLast(
      (other) =>
        !isAction(other) &&
        headingsOf(other).slice(0, -1).join("\n") === section,
    );
  return around !== undefined && own.includes(around);
}

/** Whether `entry` introduces a section of items that holds none of `own`, the entries of the item `name`, and isn't headed with the kind that ends the name. */
function isAboutOtherItems(
  entry: CorpusEntry,
  name: string,
  own: CorpusEntry[],
  entries: CorpusEntry[],
): boolean {
  const headings = headingsOf(entry);
  const isBelow = (item: CorpusEntry) => startsWith(headingsOf(item), headings);
  const kind = headings.at(-1)?.replace(/s$/i, "").toLowerCase();
  return (
    !own.some(isBelow) &&
    !(kind && ` ${name.toLowerCase()}`.endsWith(` ${kind}`)) &&
    entries.some(
      (item) =>
        item.type !== undefined && fitsType(item, "item") && isBelow(item),
    )
  );
}

/** Whether `entry` is about an archetype that holds one of `own`, a feat's entries, or about all archetypes. */
function isAboutArchetype(
  entry: CorpusEntry,
  own: CorpusEntry[],
  entries: CorpusEntry[],
): boolean {
  const headings = headingsOf(entry);
  const end = headings.indexOf("Archetypes") + 1;
  if (end === 0) return false;
  const holdsOwn = (section: string[]) =>
    own.some((feat) => startsWith(headingsOf(feat), section));
  if (holdsOwn(headings)) return true;
  // A section of the chapter that holds a printed type is an archetype; the others are general.
  const section = headings.slice(0, end + 1);
  return (
    holdsOwn(headings.slice(0, end)) &&
    !entries.some(
      (other) =>
        other.type !== undefined && startsWith(headingsOf(other), section),
    )
  );
}

/**
 * Whether `entry` prints an entity of `type`, for a class's text one of its features, for an action's, a ritual's or a
 * spell's what an action or a feat prints, for a progression's any entity, or for a feat's, a heritage's, an item's or a skill's what isn't
 * about it.
 */
function printsAnother(
  type: string,
  name: string,
  entry: CorpusEntry,
  candidates: CorpusEntry[],
  entries: CorpusEntry[],
): boolean {
  if (type === "heritage")
    return (
      entry.type !== undefined || !isAboutHeritages(entry, candidates, entries)
    );
  if (type === "feat") return !isAboutArchetype(entry, candidates, entries);
  if (type === "skill")
    return (
      isActionOrFeat(entry) ||
      SKILL_HEADING.test(headingsOf(entry).at(-1) ?? "")
    );
  if (["action", "ritual", "spell"].includes(type))
    return belongsToAction(entry, entries);
  if (type === "progression") return entry.type !== undefined;
  if (entry.type !== undefined) return fitsType(entry, type);
  if (type === "item")
    return isAboutOtherItems(entry, name, candidates, entries);
  if (type === "trait")
    return /\bTraits$/i.test(headingsOf(entry).at(-2) ?? "");
  return (
    (type === "class" || type === "class-feature") &&
    featuresOf(entries).has(entry.id)
  );
}

/** The single other entry on the block's page that holds its text by the rules, when it can describe the entity. */
function elsewhereOf(
  { id, name }: Pick<Entity, "id" | "name">,
  block: StoredBlock,
  candidates: CorpusEntry[],
  entries: CorpusEntry[],
  holds: Holds,
): { elsewhere: Elsewhere; changed: Changed[] } | undefined {
  const type = id.split(".")[0]!;
  if (
    !DESCRIBED_ELSEWHERE.has(type) ||
    LABELS[block.field] ||
    hasActs(block) ||
    block.spell !== undefined
  )
    return undefined;
  const { path, page } = block;
  const [found, ...others] = othersOn(
    page,
    name,
    splitLists(entries).filter((e) => !candidates.includes(e)),
  ).flatMap((entry) => {
    const changed = holds(textOf(entry).units);
    return changed ? [{ entry, changed }] : [];
  });
  if (!found || others.length > 0) return undefined;
  const { entry, changed } = found;
  const describes =
    type === "subclass"
      ? isActionOf(entry, candidates, entries) &&
        holds(textOf({ ...entry, blocks: benefitsIn(entry) }).units) !==
          undefined
      : !printsAnother(type, name, entry, candidates, entries);
  return describes
    ? {
        elsewhere: { path, page, entry: entry.id, headings: headingsOf(entry) },
        changed,
      }
    : undefined;
}

/** The hash of a stored text, which doesn't depend on its line breaks or its kind of quotation marks. */
export const hashOf = (markdown: string): string =>
  createHash("sha256")
    .update(straight(markdown).replace(/\s+/g, " ").trim())
    .digest("hex");

/** What the reviewed list knows a block by. */
export const keyOf = (page: string, hash: string): string => `${page} ${hash}`;

/** The types whose entities a book may define only in general sections. */
const DEFINED_ELSEWHERE: ReadonlySet<string> = new Set([
  "armor-group",
  "damage-type",
  "movement",
  "sense",
  "tradition",
  "weapon-group",
]);

/** The other types whose every block has to name its entity or stand under its name. */
const TIED_EACH: ReadonlySet<string> = new Set(["skill", "trait"]);

/** The words of a text, each after a space and the last before one. */
const wordsIn = (text: string): string =>
  ` ${straight(text)
    .toLowerCase()
    .replace(/'s\b/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** The blocks of `listed` whose text isn't tied to the entity, so it may be another's (DATA-055). */
function untiedOf(
  entity: Entity,
  listed: Elsewhere[],
  candidates: CorpusEntry[],
  hasOwn: boolean,
): Elsewhere[] {
  const { id, name, blocks, peers = [] } = entity;
  const own = wordsIn(nameKey(name));
  const owners = peers
    .filter((peer) => wordsIn(nameKey(peer.name)) === own)
    .map(ownerOf);
  /** Whether a block stands where the book has another entity of the same name. */
  const isNamesakes = ({ entry }: Elsewhere): boolean =>
    !isUnder({ id: entry }, ownerOf(entity)) &&
    owners.some((owner) => isUnder({ id: entry }, owner));
  const others = new Set(peers.map((peer) => wordsIn(nameKey(peer.name))));
  others.delete(own);
  const all = [own, ...others].sort((a, b) => b.length - a.length);
  /** Whether a text names the entity, and whether it names another; of two names that overlap, the longer. */
  const namesIn = (text: string): { own: boolean; other: boolean } => {
    const found = { own: false, other: false };
    let words = wordsIn(text);
    for (const key of all) {
      if (!words.includes(key)) continue;
      found[key === own ? "own" : "other"] = true;
      words = words.replaceAll(key, " | ");
    }
    return found;
  };
  const isHeaded = ({ headings }: Elsewhere): boolean => {
    const heading = headings.at(-1) ?? "";
    const key = wordsIn(heading);
    return (
      namesIn(heading).own ||
      (own.includes(key) && ![...others].some((other) => other.includes(key)))
    );
  };
  const textAt = (path: string): string =>
    blocks.find((block) => block.path === path)!.markdown;
  const type = id.split(".")[0]!;
  if (!DEFINED_ELSEWHERE.has(type)) {
    /** Whether only another entity is named, so that no other block can tie this one. */
    const isOthers = (e: Elsewhere): boolean =>
      isNamesakes(e) ||
      (!isHeaded(e) &&
        namesIn(e.headings.at(-1) ?? "").other &&
        !namesIn(textAt(e.path)).own);
    const isNamed = (e: Elsewhere): boolean =>
      isHeaded(e) ||
      [textAt(e.path), ...e.headings].some((text) => namesIn(text).own);
    const left = listed.filter((e) => !isOthers(e));
    const isEnough =
      others.size === 0 ||
      (!TIED_EACH.has(type) && (hasOwn || left.some(isNamed)));
    const tied = isEnough ? left : left.filter(isNamed);
    return listed.filter((e) => !tied.includes(e));
  }
  const verdicts = listed.map((e) => {
    if (isNamesakes(e)) return false;
    if (others.size === 0 || isHeaded(e)) return true;
    const isOther = (text: string): boolean => {
      const named = namesIn(text);
      return named.other && !named.own;
    };
    const text = textAt(e.path);
    if (
      isOther(e.headings.at(-1) ?? "") ||
      tokensOf(text).some((token) => isOther(token.text))
    )
      return false;
    return namesIn(text).own || undefined;
  });
  const sections = [
    ...candidates.map(headingsOf),
    ...listed.filter((_, i) => verdicts[i]).map((e) => e.headings),
  ];
  return listed.filter(
    (e, i) =>
      !(
        verdicts[i] ??
        sections.some((section) => startsWith(section, e.headings))
      ),
  );
}

/** A second look at a block that the book doesn't print as it is. */
export interface SecondLook {
  /** What the block uses of a candidate. */
  own: (
    block: StoredBlock,
    tokens: Token[],
    candidates: CorpusEntry[],
    mismatch: Mismatch,
  ) => Use | Mismatch;
  /** What is changed in the block when `units`, text of another entry, hold it. */
  other: (
    block: StoredBlock,
    tokens: Token[],
    units: Unit[],
  ) => Changed[] | undefined;
  /** The id of the entry from which an errata moves the block to the entity. */
  movedFrom: (block: StoredBlock, tokens: Token[]) => string | undefined;
}

/** The acts as one block with one text, with the separators of the line. */
function joined(
  blocks: StoredBlock[],
  acts: string[],
  candidates: CorpusEntry[],
): { block: StoredBlock; tokens: Token[] } {
  const [line = ""] = fieldsFor(blocks[0]!, candidates).map((f) => f.value);
  const printed = separatorsIn(line);
  const plain = line.includes("; ") ? "; " : ", ";
  const markdown = acts.reduce(
    (text, act, i) => `${text}${printed[i - 1] ?? plain}${act}`,
  );
  return { block: { ...blocks[0]!, markdown }, tokens: [{ text: markdown }] };
}

/** Compares an entity with `entries`, the entries of its book. */
export function checkEntity(
  entity: Entity,
  entries: CorpusEntry[],
  secondLook?: SecondLook,
): EntityReport {
  const candidates = candidatesOf(entity, entries);
  const owner = ownerOf(entity);
  const used = new Map<CorpusEntry, Set<number>>();
  const report: EntityReport = {
    id: entity.id,
    blocks: entity.blocks.length,
    mismatches: [],
    borrowed: [],
    elsewhere: [],
    confirmed: [],
    reviewed: [],
    moved: [],
    changed: [],
    notStored: [],
    held: [],
    unused: [],
    untied:
      owner !== "" &&
      candidates.length > 1 &&
      !candidates.some((e) => isUnder(e, owner))
        ? candidates.length
        : 0,
  };
  const use = (found: Use | Mismatch): void => {
    if (isMismatch(found)) {
      report.mismatches.push(found);
      return;
    }
    report.changed.push(...found.changed);
    const units = used.get(found.entry) ?? new Set();
    used.set(found.entry, units.union(new Set(found.units)));
  };
  /** Whether the block is another entry's table or statistics, which lists it. With a correction, only one may fit. */
  const isLent = ({ path, page }: StoredBlock, holds: Holds): boolean => {
    const [lender, ...others] = lendersOf(page, candidates, entries, holds);
    if (!lender || (lender.changed.length > 0 && others.length > 0))
      return false;
    report.borrowed.push({ path, entry: lender.entry.id });
    report.changed.push(...lender.changed);
    return true;
  };
  /** Whether the block is text under another heading, which lists it. */
  const isElsewhere = (block: StoredBlock, holds: Holds): boolean => {
    const found = elsewhereOf(entity, block, candidates, entries, holds);
    if (!found) return false;
    report.elsewhere.push(found.elsewhere);
    report.changed.push(...found.changed);
    return true;
  };
  /** Whether an errata moves the block to the entity from another entry, which lists it. */
  const isMoved = (block: StoredBlock, tokens: Token[]): boolean => {
    const entry = secondLook?.movedFrom(block, tokens);
    if (entry === undefined) return false;
    report.moved.push({ path: block.path, entry });
    return true;
  };
  const acts = new Map<string, { block: StoredBlock; text: string }[]>();
  for (const block of entity.blocks) {
    const tokens = tokensOf(block.markdown);
    const malformed = tokens.filter((t) => t.malformed);
    if (tokens.length === 0 || malformed.length > 0) {
      report.mismatches.push({
        path: block.path,
        page: block.page,
        reason: tokens.length === 0 ? "no text" : "malformed table",
        texts: malformed.map((t) => t.text),
      });
      continue;
    }
    if (hasActs(block) && candidates.length > 0) {
      const text = tokens.map((t) => t.text).join(" ");
      const before = acts.get(block.field) ?? [];
      acts.set(block.field, [...before, { block, text }]);
      continue;
    }
    const found = find(entity.name, block, tokens, candidates, entries);
    if (!isMismatch(found)) {
      use(found);
      continue;
    }
    const { page } = block;
    const onPage = [canStartOn(page), isNotBefore(page)] as const;
    if (isLent(block, (units) => place(tokens, units, ...onPage) && []))
      continue;
    const own = secondLook?.own(block, tokens, candidates, found) ?? found;
    const printed: Holds = (units) =>
      typeof locate(tokens, units, page) === "string" ? undefined : [];
    const corrected: Holds = (units) => secondLook?.other(block, tokens, units);
    if (
      isMismatch(own) &&
      (isElsewhere(block, printed) ||
        isLent(block, corrected) ||
        isElsewhere(block, corrected) ||
        isMoved(block, tokens))
    )
      continue;
    if (!isMismatch(own) || own.reason !== "not in the entry") {
      use(own);
      continue;
    }
    const hash = hashOf(block.markdown);
    const key = keyOf(page, hash);
    if (entity.reviewed?.has(key)) {
      report.confirmed.push({ path: block.path, page });
      report.reviewed.push(key);
    } else use({ ...own, hash });
  }
  for (const all of acts.values()) {
    const blocks = all.map(({ block }) => block);
    const texts = all.map(({ text }) => text);
    const found = findField(blocks, texts, candidates);
    if (!isMismatch(found)) {
      use(found);
      continue;
    }
    const { block, tokens } = joined(blocks, texts, candidates);
    use(secondLook?.own(block, tokens, candidates, found) ?? found);
  }
  const untied = untiedOf(entity, report.elsewhere, candidates, used.size > 0);
  for (const { path, page, entry } of untied) {
    const { markdown } = entity.blocks.find((block) => block.path === path)!;
    const hash = hashOf(markdown);
    const key = keyOf(page, hash);
    if (entity.reviewed?.has(key)) {
      report.reviewed.push(key);
      continue;
    }
    report.elsewhere = report.elsewhere.filter((e) => e.path !== path);
    report.mismatches.push({
      path,
      page,
      reason: "text of another entity",
      texts: tokensOf(markdown).map((token) => token.text),
      entry,
      hash,
    });
  }
  const taken = new Set<string>();
  for (const entry of candidates) {
    const units = used.get(entry);
    if (!units) {
      report.unused.push({ entry: entry.id, page: entry.page });
      continue;
    }
    const held = heldIn(entity, entry, units, taken);
    report.held.push(...held.labels);
    for (const [i, unit] of textOf(entry).units.entries())
      if (
        !unit.silent &&
        !units.has(i) &&
        !units.has(unit.note ?? -1) &&
        !held.units.has(i)
      )
        report.notStored.push({
          entry: entry.id,
          page: unit.page === 0 ? "" : String(unit.page),
          text: unit.forms[0]!,
        });
  }
  return report;
}
