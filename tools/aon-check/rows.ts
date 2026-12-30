// SPDX-License-Identifier: Apache-2.0
// Finds an item's rows in the shared statistics tables (AON-011, AON-013).
import type { Block } from "../extract/types.ts";
import { normalizeLabel } from "./normalize.ts";
import type {
  BookItem,
  GradedFamily,
  Improvements,
  ItemFamily,
  ItemRows,
  PrintedGrade,
  Statistic,
  TableRow,
} from "./types.ts";

/** What the rows of an item are looked for in. */
export interface RowSource {
  /** Every block of the item's book in printed order: the same array for each item, so what is read from it can be kept. */ blocks: readonly Block[];
  /** The same for Player Core, which prints the improvement tables; empty when the corpus lacks it. */ playerCore: readonly Block[];
  /** The traits of every book, in capitals. */ known: ReadonlySet<string>;
}

/** The grades of equipment, lowest first. */
export const GRADES: readonly string[] = [
  "commercial",
  "tactical",
  "advanced",
  "superior",
  "elite",
  "ultimate",
  "paragon",
];
const isGrade = (word: string): boolean =>
  GRADES.includes(normalizeLabel(word));

/** The entry types that can have a row; an entry without one may be equipment too. */
export const EQUIPMENT: ReadonlySet<string> = new Set([
  "ITEM",
  "UPGRADE",
  "AUGMENTATION",
  "CRYSTAL",
]);
/** The rules of the weapon groups, some of which have the name of a weapon. */
const GROUP_RULES = /\/critical-specialization-effects\b/;

/** The heading of a table's first column, without a grade. */
const FIRST_COLUMNS: [RegExp, ItemFamily][] = [
  [
    /^(?:(?:simple|martial|advanced) )?(?:(?:melee|ranged) )?weapons?$/,
    "weapon",
  ],
  [/^armor$/, "armor"],
  [/^(?:specific )?shields?$/, "shield"],
  [/^grenades?$/, "grenade"],
  [/^ammunition$/, "ammunition"],
  [/^unarmed attacks?$/, "unarmed"],
  [/^items?$/, "gear"],
];

/** What a column or a field means, whatever its label is. */
export type Meaning =
  | "ac bonus"
  | "bt"
  | "bulk"
  | "category"
  | "check penalty"
  | "damage"
  | "dex cap"
  | "expend"
  | "group"
  | "hands"
  | "hardness"
  | "hp"
  | "level"
  | "magazine"
  | "price"
  | "range"
  | "reload"
  | "speed penalty"
  | "strength"
  | "traits"
  | "type"
  | "upgrades";

const COLUMNS: ReadonlyMap<string, Meaning> = new Map([
  ["ac bonus", "ac bonus"],
  ["armor traits", "traits"],
  ["bt", "bt"],
  ["bulk", "bulk"],
  ["category", "category"],
  ["check penalty", "check penalty"],
  ["damage", "damage"],
  ["dex cap", "dex cap"],
  ["expend", "expend"],
  ["group", "group"],
  ["hands", "hands"],
  ["hardness", "hardness"],
  ["hp", "hp"],
  ["item level", "level"],
  ["level", "level"],
  ["magazine", "magazine"],
  ["price", "price"],
  ["range", "range"],
  ["reload", "reload"],
  ["shield traits", "traits"],
  ["speed penalty", "speed penalty"],
  ["strength", "strength"],
  ["traits", "traits"],
  ["type", "type"],
  ["upgrades", "upgrades"],
  ["weapon traits", "traits"],
]);

/** The meaning of a label; undefined for one that isn't known. */
export const meaningOf = (label: string): Meaning | undefined =>
  COLUMNS.get(normalizeLabel(label));

/** A column that holds two statistics. */
const HP_AND_BT = "hp (bt)";

const DASH = /^[-–—]$/;

interface Column {
  /** As printed, mark included. */ cell: string;
  label: string;
  mark?: string;
}
interface Header {
  family: ItemFamily;
  /** The heading of the first column, which may name a category and type. */ first: string;
  grade?: string;
  /** The columns after the name. */ columns: Column[];
}
interface Band {
  category?: string;
  type?: string;
}
interface Note {
  text: string;
  block: Block;
}
/** A row below an equipment header, before anything is matched to an item. */
interface SharedRow {
  block: Block;
  row: number;
  cells: string[];
  header: Header;
  band?: Band;
  notes: ReadonlyMap<string, Note>;
}

/** A trailing footnote mark. A digit or capital is one only next to a small letter or a parenthesis. */
const markAtEnd = (
  text: string,
): { text: string; mark: string } | undefined => {
  const match =
    /^(.*[^\s*†‡§])\s*([*†‡§]+)$/u.exec(text) ??
    /^(.*[\p{Ll})])([\dA-Z])$/u.exec(text);
  return match === null ? undefined : { text: match[1]!, mark: match[2]! };
};

const isKnown = (label: string): boolean =>
  meaningOf(label) !== undefined || normalizeLabel(label) === HP_AND_BT;
const columnOf = (cell: string): Column => {
  const text = cell.trim();
  if (isKnown(text)) return { cell: text, label: text };
  const marked = markAtEnd(text);
  return marked === undefined
    ? { cell: text, label: text }
    : { cell: text, label: marked.text, mark: marked.mark };
};

function headerOf(cells: readonly string[]): Header | undefined {
  const [cell = "", ...rest] = cells;
  const match = /^(.+?)(?:\s*\(([^()]+)\))?$/.exec(cell.trim());
  const first = match?.[1] ?? "";
  const grade = match?.[2];
  const label = normalizeLabel(first);
  const family = FIRST_COLUMNS.find(([name]) => name.test(label))?.[1];
  const columns = rest.map(columnOf);
  if (
    family === undefined ||
    columns.filter(({ label }) => isKnown(label)).length < 2
  )
    return undefined;
  if (grade !== undefined && !isGrade(grade)) return undefined;
  return { family, first, ...(grade === undefined ? {} : { grade }), columns };
}

/** Where a note starts: its mark, then a capital. "A" and "I" are words. */
const NOTE = /(^|[.!?)]\s+)(?:([*†‡§]+)\s*|([\dB-HJ-Z])\s+)(?=\p{Lu})/gu;

/** The notes in a text that starts with a mark, by mark. */
function notesIn(text: string): [string, string][] {
  const starts = [...text.trim().matchAll(NOTE)];
  if (starts[0]?.index !== 0) return [];
  return starts.map((start, i) => [
    start[2] ?? start[3] ?? "",
    text
      .trim()
      .slice(start.index + start[0].length, starts[i + 1]?.index)
      .concat(i + 1 < starts.length ? "." : "")
      .trim(),
  ]);
}

/** The text of a row that has only one filled cell. */
function onlyCell(cells: readonly string[]): string | undefined {
  const filled = cells.filter((cell) => cell.trim() !== "");
  return filled.length === 1 ? filled[0]!.trim() : undefined;
}

function notesOf(block: Block): [string, Note][] {
  const texts =
    block.cells === undefined
      ? [block.text ?? ""]
      : block.cells.flatMap((cells) => onlyCell(cells) ?? []);
  return texts.flatMap(notesIn).map(([mark, text]) => [mark, { text, block }]);
}

const sameSection = (a: Block, b: Block | undefined): b is Block =>
  b !== undefined && JSON.stringify(a.headings) === JSON.stringify(b.headings);

/** What a band row or a heading says of a weapon or armor. */
function bandOf(text: string, family: ItemFamily): Band {
  const label = text.trim();
  if (family === "armor") {
    const match = /^(unarmored|light|medium|heavy)(?: armor)?s?$/i.exec(label);
    return match === null ? {} : { category: match[1]! };
  }
  const match =
    /^(simple|martial|advanced)?\s*(melee|ranged)?\s*(?:starship )?weapons?$/i.exec(
      label,
    );
  return {
    ...(match?.[1] === undefined ? {} : { category: match[1] }),
    ...(match?.[2] === undefined ? {} : { type: match[2] }),
  };
}

function readRows(blocks: readonly Block[]): SharedRow[] {
  return blocks.flatMap((block, at) => {
    if (block.cells === undefined) return [];
    const next = blocks[at + 1];
    let notes: Map<string, Note> | undefined;
    const rows: SharedRow[] = [];
    let header: Header | undefined;
    let band: string | undefined;
    for (const [row, cells] of block.cells.entries()) {
      const only = onlyCell(cells);
      if (only !== undefined) {
        if (notesIn(only).length === 0) band = only;
        continue;
      }
      const found = headerOf(cells);
      if (found !== undefined) header = found;
      // Another kind of table starts here.
      else if (normalizeLabel(cells[0] ?? "") === "grade") header = undefined;
      else if (header !== undefined) {
        // The table's own notes come before those of the next block.
        notes ??= new Map([
          ...(sameSection(block, next) ? notesOf(next) : []),
          ...notesOf(block),
        ]);
        rows.push({
          block,
          row,
          cells,
          header,
          ...(band === undefined ? {} : { band: bandOf(band, header.family) }),
          notes,
        });
      }
    }
    return rows;
  });
}

/** Keeps what is read from an array of blocks as long as the array. */
function cached<T>(
  read: (blocks: readonly Block[]) => T,
): (blocks: readonly Block[]) => T {
  const known = new WeakMap<readonly Block[], { value: T }>();
  return (blocks) => {
    let entry = known.get(blocks);
    if (entry === undefined)
      known.set(blocks, (entry = { value: read(blocks) }));
    return entry.value;
  };
}
const sharedRows = cached(readRows);

interface NameParts {
  grade?: string;
  variant?: string;
  /** The row names the item in a form that isn't one of the accepted ones. */ other?: true;
}

/** The words of a name without grades and order, each cut to a stem that its singular and plural share. */
const wordsOf = (name: string): string =>
  (normalizeLabel(name).match(/[\p{L}\d]+/gu) ?? [])
    .filter((word) => !GRADES.includes(word))
    .map((word) =>
      word
        .replace(/(?<=..)[es]+$/, "")
        .replace(/y$/, "i")
        .replace(/v$/, "f"),
    )
    .toSorted()
    .join(" ");

/** How a row's name names the item; undefined when it names something else. */
function nameParts(
  cell: string,
  name: string,
  types: ReadonlySet<string>,
): NameParts | undefined {
  const wanted = normalizeLabel(name);
  if (normalizeLabel(cell) === wanted) return {};
  const grade = (word: string): boolean =>
    isGrade(word) || types.has(normalizeLabel(word));
  const paren = /^(.+?)\s*\(([^()]+)\)$/.exec(cell);
  const [, before = cell, inside] = paren ?? [];
  if (inside !== undefined && normalizeLabel(before) === wanted)
    return grade(inside) ? { grade: inside } : { variant: inside };
  const [, base = "", word = ""] = /^(.+?)\s*,\s*([^,()]+)$/.exec(before) ?? [];
  if (normalizeLabel(base) === wanted) {
    if (!grade(word)) return { variant: word, other: true };
    if (inside === undefined) return { grade: word };
    return {
      grade: word,
      variant: inside,
      ...(grade(inside) ? { other: true } : {}),
    };
  }
  const label = normalizeLabel(cell);
  const continued =
    label.startsWith(wanted) &&
    /^(?:\s*[,:;(/+]|\s+[-–—])/.test(label.slice(wanted.length));
  const words = wordsOf(cell);
  const start = wordsOf(/^(.+?)(?:\s*[,:;(/+]|\s+[-–—])/.exec(cell)?.[1] ?? "");
  const type = [...types].some(
    (one) => /\s/.test(one) && wordsOf(one) === words,
  );
  const own = wordsOf(name);
  return continued || type || words === own || (start !== "" && start === own)
    ? { other: true }
    : undefined;
}

/** The name without its marks, tried first as it stands: a capital or digit at its end may belong to the name. */
function readName(
  { cells, notes }: SharedRow,
  name: string,
  types: ReadonlySet<string>,
): { name: string; marks: string[]; parts: NameParts } | undefined {
  const cell = (cells[0] ?? "").trim();
  const plain = nameParts(cell, name, types);
  if (plain !== undefined && plain.other !== true)
    return { name: cell, marks: [], parts: plain };
  let other =
    plain === undefined
      ? undefined
      : { name: cell, marks: [] as string[], parts: plain };
  let text = cell;
  const marks: string[] = [];
  for (;;) {
    const attached = markAtEnd(text);
    const spaced = /^(.*\S)\s+([B-HJ-Z])$/u.exec(text);
    if (attached === undefined && spaced === null) break;
    const mark = attached?.mark ?? spaced?.[2] ?? "";
    text = attached?.text ?? spaced?.[1] ?? "";
    marks.unshift(mark);
    const parts = nameParts(text, name, types);
    // A capital that stands apart may be a word, unless a note or the grade before it tells.
    if (
      attached === undefined &&
      !notes.has(mark) &&
      parts?.grade === undefined
    )
      return parts === undefined
        ? other
        : { name: cell, marks: [], parts: { other: true } };
    if (parts !== undefined && parts.other !== true)
      return { name: text, marks, parts };
    if (parts !== undefined) other ??= { name: text, marks: [...marks], parts };
  }
  return other;
}

/** The cell without its marks. */
function readCell(cell: string, label: string): Statistic {
  const text = cell.trim();
  const bonus =
    normalizeLabel(label) === "ac bonus"
      ? /^(\+\d\/\+\d)(\d)$/.exec(text)
      : null;
  const [, value, mark] =
    bonus ?? /^(.*[^\s*†‡§])\s*([*†‡§]+)$/u.exec(text) ?? [];
  return value === undefined || mark === undefined
    ? { label, value: text }
    : { label, value, marks: [mark] };
}

/** Whether a text has the name of a known trait as whole words. */
function namesTrait(text: string, known: ReadonlySet<string>): boolean {
  const words = text.toUpperCase().match(/[\p{L}\d]+(?:['’-][\p{L}\d]+)*/gu);
  return (words ?? []).some((_, i, all) =>
    [1, 2, 3].some((n) => known.has(all.slice(i, i + n).join(" "))),
  );
}

const isTraits = ({ label }: Statistic): boolean =>
  meaningOf(label) === "traits";
const isLevel = ({ label }: Statistic): boolean => meaningOf(label) === "level";

function rowOf(
  shared: SharedRow,
  read: NonNullable<ReturnType<typeof readName>>,
  known: ReadonlySet<string>,
): TableRow {
  const { block, row, cells, header, notes } = shared;
  const problems: string[] = [];
  const others = new Set<Block>();
  const traits: { value: string; mark: string }[] = [];
  /** Looks the mark's note up; `states` when it can give the row a trait. */
  const use = (mark: string, of: string, states: boolean): void => {
    const note = notes.get(mark);
    if (note === undefined) {
      problems.push(`the mark "${mark}" of "${of}" has no note`);
      return;
    }
    if (note.block !== block) others.add(note.block);
    if (!/\btraits?\b/i.test(note.text) && !namesTrait(note.text, known))
      return;
    const value = /^this \w+ has the ([^.]+?) trait\.?$/i.exec(note.text)?.[1];
    if (states && value !== undefined && known.has(value.toUpperCase()))
      traits.push({ value, mark });
    else problems.push(`the note of the mark "${mark}" may state a trait`);
  };

  const cell = (cells[0] ?? "").trim();
  if (read.parts.other === true)
    problems.push("the row names the item in another form");
  for (const mark of read.marks) use(mark, cell, true);

  const { band } = shared;
  const wantsType = header.family === "weapon" || header.family === "unarmed";
  const section = block.headings.at(-1) ?? "";
  const from = band === undefined ? [header.first, section] : [];
  const bands = [
    band ?? {},
    ...from.map((text) => bandOf(text, header.family)),
  ];
  const category = bands.find((b) => b.category !== undefined)?.category;
  const type = bands.find((b) => b.type !== undefined)?.type;
  if (category === undefined && (wantsType || header.family === "armor"))
    problems.push("nothing gives the row's category");
  if (type === undefined && wantsType)
    problems.push("nothing gives the row's type");

  const statistics: Statistic[] = [];
  if (cells.length !== header.columns.length + 1)
    problems.push(
      `the row has ${cells.length} cells and its header ${header.columns.length + 1}`,
    );
  else
    header.columns.forEach((column, i) => {
      if (column.mark !== undefined) use(column.mark, column.cell, false);
      if (!isKnown(column.label))
        problems.push(`the column "${column.label}" isn't known`);
      const statistic = readCell(cells[i + 1] ?? "", column.label);
      const { label, value, marks = [] } = statistic;
      if (value === "") {
        problems.push(`the cell under "${label}" is empty`);
        return;
      }
      for (const mark of marks) use(mark, label, true);
      if (normalizeLabel(label) !== HP_AND_BT) {
        statistics.push(statistic);
        return;
      }
      const pair = /^(\S+) \((\S+)\)$/.exec(value);
      const [hp, bt] = DASH.test(value)
        ? [value, value]
        : (pair?.slice(1) ?? []);
      if (hp === undefined || bt === undefined)
        problems.push(`the cell under "${label}" doesn't hold two values`);
      else
        statistics.push(
          { ...statistic, label: "HP", value: hp },
          { ...statistic, label: "BT", value: bt },
        );
    });
  for (const { value, mark } of traits) {
    const at = statistics.findIndex(isTraits);
    const column = statistics[at];
    if (column === undefined) {
      statistics.push({
        label: "Traits",
        value,
        marks: [mark],
        fromMarks: true,
      });
      continue;
    }
    const printed = DASH.test(column.value) ? [] : column.value.split(/,\s*/);
    const stated = printed.some(
      (t) => normalizeLabel(t) === normalizeLabel(value),
    );
    statistics[at] = {
      ...column,
      value: (stated ? printed : [...printed, value]).join(", "),
      marks: [...new Set([...(column.marks ?? []), mark])],
      ...(printed.length === 0 ? { fromMarks: true as const } : {}),
    };
  }

  const grade = read.parts.grade ?? header.grade;
  const { variant } = read.parts;
  return {
    block,
    row,
    cell: cells[0] ?? "",
    name: read.name,
    ...(grade === undefined ? {} : { grade }),
    ...(variant === undefined ? {} : { variant }),
    ...(category === undefined ? {} : { category }),
    ...(type === undefined ? {} : { type }),
    statistics,
    ...(others.size === 0 ? {} : { notes: [...others] }),
    problems,
  };
}

/**
 * Rows equal in every cell count as one, which depends on every table and has the problems of all; rows for the same
 * thing that aren't equal get a problem.
 */
function distinct(rows: TableRow[]): TableRow[] {
  const contents = new Map<string, TableRow>();
  for (const row of rows) {
    const content = JSON.stringify([
      row.block.cells?.[row.row],
      row.statistics,
      row.category,
      row.type,
      row.grade,
    ]);
    const known = contents.get(content);
    if (known === undefined) {
      contents.set(content, row);
      continue;
    }
    const others = new Set([
      ...(known.notes ?? []),
      row.block,
      ...(row.notes ?? []),
    ]);
    others.delete(known.block);
    contents.set(content, {
      ...known,
      ...(others.size === 0 ? {} : { notes: [...others] }),
      problems: [...new Set([...known.problems, ...row.problems])],
    });
  }
  const kept = [...contents.values()];
  const keyOf = ({ name, grade, variant }: TableRow): string =>
    grade === undefined && variant === undefined
      ? normalizeLabel(name)
      : normalizeLabel(`${grade ?? ""} (${variant ?? ""})`);
  const counts = new Map<string, number>();
  for (const row of kept)
    counts.set(keyOf(row), (counts.get(keyOf(row)) ?? 0) + 1);
  return kept.map((row) =>
    counts.get(keyOf(row)) === 1
      ? row
      : {
          ...row,
          problems: [...row.problems, "two rows with this name disagree"],
        },
  );
}

/** The item's own paragraphs, each with its text. */
const paragraphsOf = (item: Omit<BookItem, "rows">): [string, string][] =>
  item.blocks
    .filter(
      ({ block }) => block.cells === undefined && block.kind !== "heading",
    )
    .map(({ block, text }) => [block.id, text.replace(/\s+/g, " ").trim()]);

const LEVEL_FIELD = /^level \D?\d/i;

/** The grade lines with their values: "Type …; Level …; Price …". */
function printedGrades(item: Omit<BookItem, "rows">): PrintedGrade[] {
  return paragraphsOf(item).flatMap(([block, text]): PrintedGrade[] => {
    if (!/^type \S/i.test(text)) return [];
    const line = text.replace(/^(type \S+) (?=level \d)/i, "$1; ");
    const split = (at: RegExp): string[] | undefined => {
      const fields = line.split(at);
      return fields.some((field) => LEVEL_FIELD.test(field))
        ? fields
        : undefined;
    };
    const fields = split(/;\s*/) ?? split(/[;,]\s+/);
    if (fields === undefined) return [];
    const statistics: Statistic[] = [];
    for (const field of fields.slice(1)) {
      if (field === "") continue;
      const [, label, value] =
        /^(Craft Requirements|\p{Lu}\S*) (.+)$/u.exec(field) ?? [];
      const last = statistics.at(-1);
      if (label !== undefined && value !== undefined)
        statistics.push({ label, value });
      // A semicolon inside the value of the field before.
      else if (last !== undefined) last.value += `; ${field}`;
      else statistics.push({ label: "", value: field });
    }
    return [
      { block, grade: (fields[0] ?? "").slice("type ".length), statistics },
    ];
  });
}

/** What the "Grade" lines name: "Grade superior knife" the grade and the base item. */
const gradeLines = (
  item: Omit<BookItem, "rows">,
): { grade: string; base: string }[] =>
  paragraphsOf(item).flatMap(([, text]) =>
    text.split(/;\s*/).flatMap((field) => {
      const [, grade = "", base = ""] =
        /^grade (\p{L}+)(?: ([^.]+))?$/iu.exec(field) ?? [];
      return isGrade(grade) ? [{ grade, base }] : [];
    }),
  );

/** Whether the item's higher grades come from an improvement table. */
export const isGraded = (
  family: ItemFamily | undefined,
): family is GradedFamily =>
  family === "weapon" || family === "armor" || family === "shield";

/** Player Core's tables that hold every grade in order, by what they improve. */
const improvementTables = cached((blocks) => {
  const tables = new Map<string, Improvements>();
  for (const block of blocks) {
    let title = block.headings.at(-1) ?? "";
    let columns: string[] | undefined;
    const rows: Improvements["rows"] = [];
    const notes = new Map(block.cells === undefined ? [] : notesOf(block));
    for (const [row, cells] of (block.cells ?? []).entries()) {
      const only = onlyCell(cells);
      if (only !== undefined) {
        if (notesIn(only).length === 0) title = only;
      } else if (normalizeLabel(cells[0] ?? "") === "grade")
        columns = cells.slice(1).map((cell) => {
          const marked = markAtEnd(cell.trim());
          return marked !== undefined && notes.has(marked.mark)
            ? marked.text
            : cell.trim();
        });
      else if (columns !== undefined && cells.length === columns.length + 1)
        rows.push({
          row,
          grade: (cells[0] ?? "").trim(),
          statistics: columns.map((label, i) => ({
            label,
            value: (cells[i + 1] ?? "").trim(),
          })),
        });
    }
    const kind = /^(weapon|armor|shield) improvements$/i.exec(title)?.[1];
    if (
      kind !== undefined &&
      rows.map(({ grade }) => normalizeLabel(grade)).join() === GRADES.join() &&
      rows.every(
        ({ statistics }) =>
          statistics.every(({ value }) => value !== "") &&
          /^\d+$/.test(statistics.find(isLevel)?.value ?? ""),
      )
    )
      tables.set(kind.toLowerCase(), { block, rows });
  }
  return tables;
});

const valueOf = (
  statistics: Statistic[],
  is: (statistic: Statistic) => boolean,
): string => statistics.find(is)?.value ?? "";

/** Whether the row's level lies between the grade's and the next one's, with the grade's tracking or resilient value. */
function fits(
  { statistics }: TableRow,
  grade: string,
  family: GradedFamily,
  { rows }: Improvements,
): boolean {
  const at = GRADES.indexOf(grade);
  const own = rows[at];
  const level = valueOf(statistics, isLevel);
  if (own === undefined || !/^\d+$/.test(level)) return false;
  const next = rows[at + 1];
  if (
    Number(level) < Number(valueOf(own.statistics, isLevel)) ||
    (next !== undefined &&
      Number(level) >= Number(valueOf(next.statistics, isLevel)))
  )
    return false;
  if (family === "shield") return true;
  const trait = family === "weapon" ? "tracking" : "resilient";
  const inTable = /\+\d/.exec(valueOf(own.statistics, isTraits))?.[0] ?? "";
  const traits = normalizeLabel(valueOf(statistics, isTraits));
  return inTable === ""
    ? !traits.includes(trait)
    : traits.split(/,\s*/).includes(`${trait} ${inTable}`);
}

const LACKING: Record<GradedFamily, string> = {
  weapon: "a weapon",
  armor: "armor",
  shield: "a shield",
};

/** The starting grade and the table for the others, of a weapon, armor or shield. */
function gradesOf(
  rows: TableRow[],
  family: GradedFamily,
  source: RowSource,
  lines: { grade: string }[],
  printed: PrintedGrade[],
): Pick<ItemRows, "start" | "improvements" | "problems"> {
  const tables = rows.flatMap(({ block, notes = [] }) => [block, ...notes]);
  if (tables.some(({ headings }) => /starship/i.test(headings.at(-1) ?? "")))
    return { problems: ["a starship weapon's layout on AoN isn't known"] };
  const specific = tables.some(({ cells = [] }) =>
    cells.some((c) => /^specific shields/i.test(c[0] ?? "")),
  );
  const improvements =
    printed.length > 0 && !specific
      ? undefined
      : improvementTables(source.playerCore).get(family);
  if (improvements === undefined && (printed.length === 0 || specific))
    return {
      problems: [
        `the corpus lacks Player Core's improvement table for ${LACKING[family]}`,
      ],
    };
  const found = improvements === undefined ? {} : { improvements };
  const stated = [...rows, ...lines].flatMap(({ grade }) =>
    grade === undefined ? [] : [normalizeLabel(grade)],
  );
  if (
    stated.length === 0 &&
    rows.every(({ statistics }) => valueOf(statistics, isLevel) === "0")
  )
    stated.push("commercial");
  const [start, ...different] = new Set(stated);
  if (start === undefined)
    return { ...found, problems: ["nothing states the starting grade"] };
  if (different.length > 0)
    return {
      ...found,
      problems: [
        `the book states different starting grades: ${[start, ...different].join(", ")}`,
      ],
    };
  if (
    improvements !== undefined &&
    !rows.every((row) => fits(row, start, family, improvements))
  )
    return {
      ...found,
      problems: [
        `the starting grade ${start} doesn't fit the level and traits`,
      ],
    };
  return { ...found, start, problems: [] };
}

const ITEM_FIELD =
  /^(?:Access|Activate|Bulk|Craft Requirements|Grade|Level|Price|Type|Usage)\b/;

/**
 * Whether an entry is prose about a kind of thing: the introduction before the item, or a setting's text. It has no
 * type in its heading, no traits and none of an item's fields. A paragraph named by its block id is never one, because
 * most gear is printed that way.
 */
const isProse = (item: Omit<BookItem, "rows">): boolean =>
  item.entryType === undefined &&
  !item.byBlock &&
  !item.blocks.some(
    ({ block, traits }) => traits !== undefined || block.kind === "trait-line",
  ) &&
  !paragraphsOf(item).some(([, text]) => ITEM_FIELD.test(text));

/**
 * The item's rows with everything that keeps them from matching; undefined when no equipment table names the item and
 * nothing is wrong. It never throws for what a table holds, and leaves nothing out silently: a cell, mark or name that
 * it can't read is a problem of the row, and an uncertain grade one of the item.
 */
export function findRows(
  item: Omit<BookItem, "rows">,
  source: RowSource,
): ItemRows | undefined {
  if (
    GROUP_RULES.test(item.id) ||
    (item.entryType !== undefined &&
      !EQUIPMENT.has(item.entryType.toUpperCase()))
  )
    return undefined;
  const shared = sharedRows(source.blocks);
  const printed = printedGrades(item);
  const types = new Set(printed.map(({ grade }) => normalizeLabel(grade)));
  const prose = isProse(item);
  const found = shared.flatMap((row) => {
    const read = readName(row, item.name, types);
    // "Lamp, tactical" is a row of the item Lamp, not of the text about lamps.
    return read === undefined || (prose && read.parts.other === true)
      ? []
      : [{ row, read }];
  });
  const rows = distinct(
    found.map(({ row, read }) => rowOf(row, read, source.known)),
  );

  const lines = gradeLines(item);
  const problems = lines
    .filter(
      ({ base }) =>
        base !== "" &&
        normalizeLabel(base) !== normalizeLabel(item.name) &&
        !shared.some((row) => {
          const read = readName(row, base, new Set());
          return read !== undefined && read.parts.other !== true;
        }),
    )
    .map(({ base }) => `the base weapon ${base} isn't in the item's book`);
  if (rows.length === 0)
    return problems.length === 0 ? undefined : { rows, problems };

  const families = new Set(found.map(({ row }) => row.header.family));
  const [family] = families.size === 1 ? families : [];
  if (family === undefined)
    problems.push("tables of different kinds name the item");
  const grades = isGraded(family)
    ? gradesOf(rows, family, source, lines, printed)
    : { problems: [] };
  return {
    ...(family === undefined ? {} : { family }),
    rows,
    ...(printed.length === 0 ? {} : { printed }),
    ...grades,
    problems: [...problems, ...grades.problems],
  };
}

/** Every block that the rows depend on, each once: the tables, the notes of their marks, the improvement table. */
export function sourcesOf(rows: ItemRows | undefined): Block[] {
  if (rows === undefined) return [];
  return [
    ...new Set([
      ...rows.rows.flatMap(({ block, notes = [] }) => [block, ...notes]),
      ...(rows.improvements === undefined ? [] : [rows.improvements.block]),
    ]),
  ];
}

/** The row's own text, with and without marks, for finding Reserved terms: one line per cell and statistic. */
export function rowText(row: TableRow): string {
  return [
    ...(row.block.cells?.[row.row] ?? []),
    row.name,
    ...row.statistics.map(({ value }) => value),
  ].join("\n");
}
