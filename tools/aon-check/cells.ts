// SPDX-License-Identifier: Apache-2.0
// Compares an item's rows in shared tables with its page (AON-012, AON-013).
import {
  normalizeCell,
  normalizeDistance,
  normalizeLabel,
  normalizePrice,
  sameTraits,
  splitTraits,
  VALUE_PIECE,
} from "./normalize.ts";
import type {
  BlockResult,
  BookItem,
  Improvements,
  ItemRows,
  ResultCell,
  Segment,
  Statistic,
  TableRow,
} from "./types.ts";

/** A segment of the entry's part of the page, with what `compare.ts` knows about its place. */
export interface RowPart {
  /** A grade's heading comes as its Type and Level fields. */ segment: Segment;
  /** A block of the item matched it. */ used: boolean;
  /** The caller reports it: with a block that it differs from, or as a repeat of the common part's field. */ reported?: boolean;
  /** Parts with the same group stand under the same heading of a grade; empty for the item's common part. */ group: string;
  /** The grade of the group, in lower case; unset outside grades. Two groups may have the same grade. */ grade?: string;
  /** It stands among the statistics of its group: before the first ability, action or section. */ statistic: boolean;
  /** Another page than the entry's first. */ url?: string;
}

export interface RowComparison {
  /**
   * One for each statistic and grade that was compared or that is missing on one side, and one for each problem of the
   * rows. Whatever keeps the item from being confirmed is a result here: a `differs`, an `aon-only`, or a `book-only`
   * that has no note or is `blocking`.
   */
  results: BlockResult[];
  /** Indexes in `parts` of what was compared, whether or not a block had used it. The caller reports none of them again. */ used: Set<number>;
  /** Indexes in `parts` of the grade table's rows of which every cell was compared with a value of the book. */ gradeRows: Set<number>;
}

/** What a column or a field means, whatever its label is. */
type Meaning =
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

/** A dash says something in these: "negligible", "can't be bought". */
const DASH_COUNTS: ReadonlySet<Meaning | undefined> = new Set<Meaning>([
  "bulk",
  "hands",
  "price",
  "reload",
]);

const meaningOf = (label: string): Meaning | undefined =>
  COLUMNS.get(normalizeLabel(label));
const isDash = (value: string): boolean => normalizeCell(value) === "—";

/** A trait whose value is one number, bonus, distance, die or word in parentheses. */
const SINGLE_VALUE = /^[\p{L}'-]+ (?:[+-]?\d+|\d+ ft\.|\d*d\d+|\(\p{L}+\))$/u;

/** Compares the traits of a row, whose order means nothing unless a piece may belong to another trait's value. */
function sameRowTraits(
  book: string[],
  aon: string[],
): ReturnType<typeof sameTraits> {
  const same = sameTraits(book, aon);
  const all = [...book, ...aon];
  if (
    same.equal ||
    !all.every((trait) => !trait.includes(" ") || SINGLE_VALUE.test(trait)) ||
    all.some(
      (trait) =>
        VALUE_PIECE.test(normalizeLabel(trait)) ||
        /^(?:\P{L}|d\d)/u.test(trait),
    )
  )
    return same;
  // Without the space, a value is part of its trait's name, and no piece can move.
  const whole = (traits: string[]): string[] =>
    traits.map((trait) => trait.replaceAll(" ", ":"));
  return sameTraits(whole(book), whole(aon)).equal ? { equal: true } : same;
}

/** "4" is "+4". */
const normalizeDexCap = (value: string): string =>
  normalizeCell(value).replace(/^\+(?=\d+$)/, "");

function sameValue(meaning: Meaning, book: string, aon: string): boolean {
  if (book.trim() === "" || aon.trim() === "") return false;
  // AoN shows no upgrades as a dash.
  if (meaning === "upgrades" && book.trim() === "0" && isDash(aon)) return true;
  const normalize =
    meaning === "price"
      ? normalizePrice
      : meaning === "range" || meaning === "speed penalty"
        ? normalizeDistance
        : meaning === "dex cap"
          ? normalizeDexCap
          : normalizeCell;
  return normalize(book) === normalize(aon);
}

// ---------------------------------------------------------------------------
// The page

/** What only equipment has, so a page with one of these is about equipment. */
const ONLY_EQUIPMENT: ReadonlySet<Meaning> = new Set<Meaning>([
  "ac bonus",
  "bulk",
  "check penalty",
  "dex cap",
  "expend",
  "hands",
  "magazine",
  "price",
  "reload",
  "speed penalty",
  "upgrades",
]);

/** A statistic of the page. */
interface Field {
  index: number;
  meaning: Meaning;
  value: string;
  part: RowPart;
  /** Its two statistics couldn't be told apart, so it equals nothing. */ unclear?: true;
}

/** Whether a part is the field "Type" that holds the grade of the heading it stands under. */
const namesGrade = ({ segment, grade }: RowPart): boolean =>
  grade !== undefined &&
  normalizeLabel(segment.field?.label ?? "") === "type" &&
  normalizeLabel(segment.field?.value ?? "") === normalizeLabel(grade);

/** A field gives one statistic, except "HP (BT)". */
function fieldsOf(part: RowPart, index: number): Field[] {
  const { segment } = part;
  const one = (meaning: Meaning, value: string): Field => ({
    index,
    meaning,
    value,
    part,
  });
  if (segment.kind === "traits")
    return [one("traits", (segment.traits ?? []).join(", "))];
  if (segment.kind !== "field" || segment.field === undefined) return [];
  const { label, value } = segment.field;
  if (normalizeLabel(label) === "hp (bt)") {
    const [, hp, bt] = /^([^\s()]+) \(([^\s()]+)\)$/.exec(value.trim()) ?? [];
    return hp === undefined || bt === undefined
      ? [
          { ...one("hp", value), unclear: true },
          { ...one("bt", value), unclear: true },
        ]
      : [one("hp", hp), one("bt", bt)];
  }
  const meaning = meaningOf(label);
  return meaning === undefined || namesGrade(part) ? [] : [one(meaning, value)];
}

/** The meaning of a column of the page's grade table. */
type GradeColumn =
  | "ac bonus"
  | "bt"
  | "damage"
  | "grade"
  | "hardness"
  | "hp"
  | "level"
  | "price"
  | "resilient"
  | "step"
  | "tracking"
  | "upgrades";

const GRADE_COLUMNS: ReadonlyMap<string, GradeColumn> = new Map([
  ["ac bonus", "ac bonus"],
  ["bt", "bt"],
  ["damage dice", "damage"],
  ["grade", "grade"],
  ["hardness", "hardness"],
  ["hp", "hp"],
  ["level", "level"],
  ["resilient", "resilient"],
  ["total price", "price"],
  ["tracking", "tracking"],
  ["upgrade price", "step"],
  ["upgrades", "upgrades"],
]);
/** The columns that the page's grade table must have, with their labels for a result about a missing one. */
const NEEDED: Readonly<Record<Graded, readonly string[]>> = {
  weapon: [
    "Level",
    "Upgrade Price",
    "Total Price",
    "Upgrades",
    "Damage Dice",
    "Tracking",
  ],
  armor: [
    "Level",
    "Upgrade Price",
    "Total Price",
    "Upgrades",
    "AC Bonus",
    "Resilient",
  ],
  shield: ["Level", "Upgrade Price", "Total Price", "Hardness", "HP", "BT"],
};
type Graded = "weapon" | "armor" | "shield";

/** Whether a row of the page holds statistics, whatever its table is about. */
const isStatisticsRow = ({ segment }: RowPart): boolean =>
  segment.kind === "table-row" &&
  (segment.row?.columns ?? []).some(
    (column) => meaningOf(column) !== undefined,
  );

const isGradeRow = ({ segment }: RowPart): boolean =>
  segment.kind === "table-row" &&
  normalizeLabel(segment.row?.columns[0] ?? "") === "grade";

// ---------------------------------------------------------------------------
// Improvement tables

const IMPROVEMENT_COLUMNS: ReadonlyMap<string, GradeColumn> = new Map([
  ["ac bonus", "ac bonus"],
  ["ac bonus increase", "ac bonus"],
  ["bt", "bt"],
  ["damage dice", "damage"],
  ["hardness", "hardness"],
  ["hp", "hp"],
  ["improvement price", "step"],
  ["level", "level"],
  ["total price", "price"],
  ["total value", "price"],
  ["upgrade price", "step"],
  ["upgrades", "upgrades"],
]);

type ImprovementRow = Improvements["rows"][number];

const improvementValue = (
  row: ImprovementRow,
  column: GradeColumn,
): string | undefined => {
  const found = row.statistics.filter(
    ({ label }) => IMPROVEMENT_COLUMNS.get(normalizeLabel(label)) === column,
  );
  return found.length === 1 ? found[0]!.value : undefined;
};

/** The whole number in a cell, whose sign may be printed or not. */
function numberIn(value: string | undefined): number | undefined {
  const digits = /^\+?(\d+)$/.exec(normalizePrice(value ?? ""))?.[1];
  return digits === undefined ? undefined : Number(digits);
}

/** How much a statistic grows between two rows of an improvement table. */
function growth(
  from: ImprovementRow,
  to: ImprovementRow,
  column: GradeColumn,
): number | undefined {
  const [a, b] = [from, to].map((row) => {
    const value = improvementValue(row, column);
    return value !== undefined &&
      isDash(value) &&
      normalizeLabel(row.grade) === "commercial"
      ? 0
      : numberIn(value);
  });
  return a === undefined || b === undefined ? undefined : b - a;
}

/** The value of "Tracking +1" in a list of traits: a dash without the trait, undefined for anything unclear. */
function valuedTrait(
  traits: string | undefined,
  name: "tracking" | "resilient",
): string | undefined {
  if (traits === undefined || isDash(traits)) return "—";
  const found = splitTraits(traits)
    .map(normalizeLabel)
    .filter((trait) => trait.split(" ")[0] === name);
  if (found.length === 0) return "—";
  return found.length === 1 ? /^\S+ (\+\d+)$/.exec(found[0]!)?.[1] : undefined;
}

/** What the page's grade table must show for a grade; undefined when no rule gives it. */
function valueAt(
  own: ReadonlyMap<Meaning, string>,
  grades: readonly ImprovementRow[],
  at: number,
  column: GradeColumn,
  family: Graded,
): string | undefined {
  const start = grades[0]!;
  const row = grades[at]!;
  switch (column) {
    case "grade":
      return undefined;
    case "level":
      return at === 0 ? own.get("level") : improvementValue(row, "level");
    case "step":
      return at === 0 ? "—" : improvementValue(row, "step");
    case "damage": {
      const [, count, die] =
        /^(\d+)(d\d+)(?: [\p{L} ]+)?$/u.exec(
          normalizeCell(own.get("damage") ?? ""),
        ) ?? [];
      const dice = at === 0 ? count : improvementValue(row, "damage")?.trim();
      return die === undefined || !/^\d+$/.test(dice ?? "")
        ? undefined
        : `${dice}${die}`;
    }
    case "tracking":
    case "resilient": {
      if (at === 0) return valuedTrait(own.get("traits"), column);
      const traits = row.statistics.filter(
        ({ label }) => normalizeLabel(label) === "traits",
      );
      const value = traits.length === 1 ? traits[0]!.value : undefined;
      if (value === undefined) return undefined;
      const found = valuedTrait(value, column);
      // The cell holds this trait only, so other text in it is unclear.
      return isDash(value) || (found !== "—" && splitTraits(value).length === 1)
        ? found
        : undefined;
    }
    default: {
      const value = own.get(column);
      if (at === 0 || value === undefined) return value;
      // The table's total holds for armor that starts at commercial; no book gives a certain one for other armor.
      if (column === "price" && family === "armor")
        return normalizeLabel(start.grade) === "commercial"
          ? improvementValue(row, "price")
          : undefined;
      const base = numberIn(value);
      const more = growth(start, row, column);
      if (base === undefined || more === undefined) return undefined;
      return `${value.trim().startsWith("+") ? "+" : ""}${base + more}`;
    }
  }
}

// ---------------------------------------------------------------------------
// The comparison

/** The statistics of one grade, or of the whole item when `key` is empty. */
interface Expected {
  /** The grade and the variant, as the page's heading names them, in lower case. */ key: string;
  statistics: Statistic[];
  /** What a result about it says of its source. */
  about: (
    column?: string,
  ) => Pick<BlockResult, "block" | "textSha" | "class" | "cell" | "note">;
  /** The name for a note. */ name: string;
}

const keyOf = (...names: (string | undefined)[]): string =>
  normalizeLabel(names.filter((name) => name !== undefined).join(" "));

const EQUIPMENT: ReadonlySet<string> = new Set([
  "ITEM",
  "UPGRADE",
  "AUGMENTATION",
  "CRYSTAL",
]);
/** Traits that only magic items have. */
const MAGIC: ReadonlySet<string> = new Set([
  "arcane",
  "divine",
  "magical",
  "occult",
  "primal",
]);

const isGraded = (family: ItemRows["family"]): family is Graded =>
  family === "weapon" || family === "armor" || family === "shield";

/** Why the page of an item of this kind may be laid out in a way that isn't known. */
function unknownLayout(
  item: BookItem,
  { family, rows, printed }: ItemRows,
  parts: readonly RowPart[],
): string | undefined {
  if (family === undefined) return "nothing says what kind of item it is";
  const unknown = (kind: string): string =>
    `the page's layout for ${kind} is unknown`;
  if (family === "ammunition") return unknown(family);
  if (family === "unarmed") return unknown("unarmed attacks");
  const type = item.entryType?.toUpperCase();
  if (type === "AUGMENTATION" || type === "CRYSTAL")
    return unknown(`${type.toLowerCase()}s`);
  const traits = [
    ...item.blocks.flatMap((bb) => bb.traits ?? []),
    ...parts.flatMap(({ segment }) => segment.traits ?? []),
    ...rows.flatMap((row) =>
      row.statistics
        .filter(({ label }) => meaningOf(label) === "traits")
        .flatMap(({ value }) => splitTraits(value)),
    ),
  ];
  if (traits.some((trait) => MAGIC.has(normalizeLabel(trait))))
    return unknown("magic items");
  if (isGraded(family) && printed !== undefined)
    return unknown(`a specific ${family}`);
  // Weapons that are installed or part of a shield have neither column.
  const incomplete = rows.some((row) => {
    const has = new Set(row.statistics.map(({ label }) => meaningOf(label)));
    return !has.has("hands") || !has.has("upgrades");
  });
  if (family === "weapon" && incomplete)
    return unknown("a weapon without Hands and Upgrades");
  return undefined;
}

class Comparison {
  readonly results: BlockResult[] = [];
  readonly used = new Set<number>();
  readonly gradeRows = new Set<number>();
  readonly #item: BookItem;
  readonly #parts: readonly RowPart[];
  /** The statistics of the common part and of the grades, which are compared. */ readonly #fields: readonly Field[];
  /** Every statistic of the page, those below an ability or another heading included. */ readonly #shown: readonly Field[];
  readonly #compared = new Set<Field>();

  constructor(item: BookItem, parts: readonly RowPart[]) {
    this.#item = item;
    this.#parts = parts;
    this.#shown = parts.flatMap(fieldsOf);
    this.#fields = this.#shown.filter(({ part }) => part.statistic);
  }

  #add(result: Omit<BlockResult, "item">): void {
    this.results.push({ item: this.#item.id, ...result });
  }

  /** A difference that belongs to no single statistic. */
  differs(note: string, more: Omit<BlockResult, "item" | "result"> = {}): void {
    this.#add({ ...more, result: "differs", note });
  }

  /** Whether an item without rows or a type is one that has them. For a block id nothing else reports its statistics, so the type in the page's heading says it too. */
  looksLikeEquipment(): boolean {
    if (this.#item.byBlock !== true)
      return this.#fields.some(
        ({ meaning }) => meaning === "price" || meaning === "bulk",
      );
    const type = this.#parts.find(
      ({ segment: { heading } }) => heading?.type !== undefined,
    )?.segment.heading?.type;
    return (
      (type !== undefined && EQUIPMENT.has(type.toUpperCase())) ||
      this.#shown.some(({ meaning }) => ONLY_EQUIPMENT.has(meaning))
    );
  }

  withRows(rows: ItemRows): void {
    for (const problem of rows.problems) this.differs(problem);
    for (const row of rows.rows)
      for (const problem of row.problems)
        this.differs(`${row.name}: ${problem}`, {
          block: row.block.id,
          textSha: row.block.textSha,
          class: row.block.class,
          book: row.cell,
        });
    if (rows.rows.length === 0) {
      if (rows.problems.length === 0) this.differs("no row was read");
      return;
    }
    const unknown = unknownLayout(this.#item, rows, this.#parts);
    if (unknown !== undefined) this.differs(unknown);

    const groups = this.#gradeGroups();
    const expected = [
      ...rows.rows.map((row) => this.#expectedRow(row, rows, groups.size > 0)),
      ...this.#expectedLines(rows),
    ];
    if (isGraded(rows.family)) {
      // Its page prints the starting grade's statistics once, and the grades in a table.
      if (rows.rows.length > 1)
        this.differs(
          "several rows, and nothing says which one the page's grade table is for",
        );
      for (const one of expected) this.#statistics(one, []);
      this.#surplusGroups(groups.keys(), groups);
      this.#gradeTable(rows, rows.family);
      return;
    }
    this.#pairGrades(expected, groups);
  }

  /** The page's headings of grades: the groups by grade. */
  #gradeGroups(): Map<string, string[]> {
    const groups = new Map<string, string[]>();
    for (const { grade, group } of this.#parts) {
      if (grade === undefined) continue;
      const key = keyOf(grade);
      const known = groups.get(key) ?? [];
      if (!known.includes(group)) known.push(group);
      groups.set(key, known);
    }
    return groups;
  }

  #expectedRow(row: TableRow, rows: ItemRows, graded: boolean): Expected {
    const start =
      graded && rows.rows.length === 1 && row.variant === undefined
        ? rows.start
        : undefined;
    // In its own family a weapon, armor or shield has its grade from the table's header or its level.
    const grade = isGraded(rows.family) ? undefined : (row.grade ?? start);
    const key = keyOf(grade, row.variant);
    const add = (label: string, value: string | undefined): Statistic[] =>
      value === undefined ? [] : [{ label, value }];
    return {
      key,
      name: row.name,
      statistics: [
        ...row.statistics,
        ...add("Category", row.category),
        ...add("Type", row.type),
      ],
      about: (column) => ({
        ...sourceOf(row),
        ...(column !== undefined && {
          cell: cellOf(row, column, key === "" ? undefined : key),
        }),
      }),
    };
  }

  /** The grade lines of the item's own text. */
  #expectedLines({ printed = [] }: ItemRows): Expected[] {
    return printed.map(({ block, grade, statistics }) => {
      const own = this.#item.blocks.find((bb) => bb.block.id === block)?.block;
      return {
        key: keyOf(grade),
        name: `the grade line of ${grade}`,
        statistics,
        about: (column) => ({
          block,
          ...(own !== undefined && { textSha: own.textSha, class: own.class }),
          note:
            column === undefined
              ? `the grade line of ${grade}`
              : `${column} in the grade line of ${grade}`,
        }),
      };
    });
  }

  #pairGrades(
    expected: readonly Expected[],
    groups: ReadonlyMap<string, string[]>,
  ): void {
    const open = new Set(groups.keys());
    const seen = new Map<string, number>();
    for (const { key, about } of expected) {
      const id = `${about().block} ${key}`;
      seen.set(id, (seen.get(id) ?? 0) + 1);
    }
    const reported = new Set<string>();
    for (const one of expected) {
      const { key, about, name } = one;
      const id = `${about().block} ${key}`;
      const own = groups.get(key) ?? [];
      const source = about();
      const twice = (seen.get(id) ?? 0) > 1;
      open.delete(key);
      if (twice || own.length > 1) {
        this.#useGroups(own);
        if (reported.has(key)) continue;
        reported.add(key);
        this.differs(
          `${twice ? "two rows" : "two headings on the page"} for "${key || name}"`,
          { ...source, book: name },
        );
      } else if (own.length === 1 || key === "") {
        this.#useGroups(own, "heading");
        this.#statistics(one, own);
      } else
        this.differs(`the page has no grade "${key}"`, {
          ...source,
          book: name,
        });
    }
    this.#surplusGroups(open, groups);
    this.#lowestLevel(expected.filter(({ key }) => groups.has(key)));
  }

  #surplusGroups(
    keys: Iterable<string>,
    groups: ReadonlyMap<string, string[]>,
  ): void {
    for (const key of keys) {
      this.#useGroups(groups.get(key) ?? []);
      this.differs(`the page has a grade "${key}" that no row has`);
    }
  }

  /** Marks the fields of a grade's heading, or all statistics under it, as compared. */
  #useGroups(groups: readonly string[], what?: "heading"): void {
    for (const [index, part] of this.#parts.entries())
      if (
        groups.includes(part.group) &&
        part.statistic &&
        (what === undefined || namesGrade(part))
      )
        this.used.add(index);
    if (what === undefined)
      for (const field of this.#fields)
        if (groups.includes(field.part.group)) this.#compared.add(field);
  }

  /** The heading of an item with grades shows the lowest level, as "2+". */
  #lowestLevel(expected: readonly Expected[]): void {
    const shown = this.#headingLevel();
    if (shown === undefined) return;
    const levels = expected.flatMap((one) =>
      one.statistics
        .filter(({ label }) => meaningOf(label) === "level")
        .map(({ label, value }) => ({ one, label, value })),
    );
    if (levels.length === 0) return;
    const lowest = levels.reduce((a, b) =>
      Number(b.value) < Number(a.value) ? b : a,
    );
    const { label, value, one } = lowest;
    if (shown.replace(/\+$/, "") === normalizeCell(value)) return;
    this.#add({
      ...one.about(label),
      result: "differs",
      book: value,
      aon: shown,
    });
  }

  /** The level in the page's heading, which may have a "+". */
  #headingLevel(): string | undefined {
    const name = normalizeLabel(this.#item.name);
    const end = this.#fields[0]?.index ?? this.#parts.length;
    const found = this.#parts
      .slice(0, end)
      .find(
        ({ segment: { heading }, group }) =>
          group === "" &&
          heading?.level !== undefined &&
          normalizeLabel(heading.name) === name,
      );
    const level = found?.segment.heading?.level;
    return level === undefined ? undefined : normalizeCell(level);
  }

  /** Compares each statistic with the fields of the grade's groups and of the common part. */
  #statistics(one: Expected, own: readonly string[]): void {
    for (const { label, value, fromMarks } of one.statistics) {
      const about = one.about(label);
      const meaning = meaningOf(label);
      if (meaning === undefined) {
        this.#add({
          ...about,
          result: "differs",
          book: value,
          note: `the column "${label}" is unknown`,
        });
        continue;
      }
      const fields = this.#fields.filter(
        (field) =>
          field.meaning === meaning &&
          (field.part.group === "" || own.includes(field.part.group)),
      );
      if (fields.length > 0)
        this.#cell(meaning, value, about, fields, fromMarks);
      if (
        meaning === "level" &&
        own.length === 0 &&
        (fields.length === 0 || this.#headingLevel() !== undefined)
      )
        this.#ownLevel(value, about);
      else if (fields.length === 0) this.#missing(meaning, value, about);
    }
  }

  #cell(
    meaning: Meaning,
    value: string,
    about: ReturnType<Expected["about"]>,
    fields: readonly Field[],
    fromMarks = false,
  ): void {
    let mark: BlockResult["mark"];
    const equal = fields.map((field) => {
      this.#compared.add(field);
      this.used.add(field.index);
      if (meaning !== "traits")
        return field.unclear !== true && sameValue(meaning, value, field.value);
      const same = this.#traits(value, field.part, fromMarks);
      mark ??= same.mark;
      return same.equal;
    });
    const shown = fields.filter((_, i) => equal[i] !== true);
    const field = shown[0] ?? fields[0]!;
    const { url, group } = field.part;
    const common =
      shown.length > 0 && group === "" && fields.some((f) => f.part.group);
    const notes = [
      about.note,
      common && "the value in the page's common part, not under the grade",
    ].filter(Boolean);
    this.#add({
      ...about,
      ...(notes.length > 0 && { note: notes.join("; ") }),
      result: shown.length === 0 ? "match" : "differs",
      book: value,
      aon: field.value,
      ...(mark !== undefined && { mark }),
      ...(url !== undefined && { url }),
    });
  }

  #traits(
    value: string,
    part: RowPart,
    fromMarks: boolean,
  ): ReturnType<typeof sameTraits> {
    const book = splitTraits(value).map(normalizeDistance);
    const aon = (part.segment.traits ?? []).map(normalizeDistance);
    const family = this.#item.rows?.family;
    // Marks state a trait or two; the text has them all, and a block of it matched the page's.
    if (fromMarks && part.used && (family === "gear" || family === "grenade")) {
      const has = book.map((trait) =>
        aon.filter((other) => sameTraits([trait], [other]).equal),
      );
      if (
        book.length > 0 &&
        has.every((found) => found.length === 1) &&
        // A piece of another trait's value names no trait.
        sameRowTraits(aon, aon.toReversed()).equal
      )
        return { equal: true };
    }
    return sameRowTraits(book, aon);
  }

  /** The level of the starting grade: AoN prints it in the heading, and leaves out a 0 that its grade table shows. */
  #ownLevel(value: string, about: ReturnType<Expected["about"]>): void {
    const shown = this.#headingLevel();
    const graded =
      isGraded(this.#item.rows?.family) &&
      this.#item.rows?.improvements !== undefined;
    if (shown === undefined) {
      if (!graded || !this.#parts.some(isGradeRow))
        this.#missing("level", value, about);
      return;
    }
    // The heading shows the levels of the higher grades as a "+".
    const level = graded ? shown.replace(/\+$/, "") : shown;
    this.#add({
      ...about,
      result: sameValue("level", value, level) ? "match" : "differs",
      book: value,
      aon: shown,
    });
  }

  /** The page has no field for a cell. */
  #missing(
    meaning: Meaning | undefined,
    value: string,
    about: ReturnType<Expected["about"]>,
  ): void {
    const { note, ...source } = about;
    this.#add({
      ...source,
      result: "book-only",
      book: value,
      ...(isDash(value) && {
        note: `${note === undefined ? "" : `${note}: `}a dash that the page leaves out`,
        ...(DASH_COUNTS.has(meaning) && { blocking: true as const }),
      }),
    });
  }

  /** Compares the page's table of grades with what the improvement table gives. */
  #gradeTable(rows: ItemRows, family: Graded): void {
    const { improvements, start } = rows;
    const row = rows.rows[0]!;
    if (rows.rows.length > 1 || rows.printed !== undefined) return;
    if (improvements === undefined || start === undefined) {
      if (rows.problems.length === 0 && row.problems.length === 0)
        this.differs(
          improvements === undefined
            ? "no improvement table gives its other grades"
            : "its starting grade is uncertain",
        );
      return;
    }
    const at = improvements.rows.findIndex(
      ({ grade }) => keyOf(grade) === keyOf(start),
    );
    if (at < 0) {
      this.differs(`the improvement table has no grade "${start}"`);
      return;
    }
    const grades = improvements.rows.slice(at);
    const own = new Map<Meaning, string>();
    for (const { label, value } of row.statistics) {
      const meaning = meaningOf(label);
      if (meaning !== undefined) own.set(meaning, value);
    }
    for (const [i, { grade }] of grades.entries()) {
      const name = keyOf(grade, this.#item.name);
      const found = [...this.#parts.entries()].filter(
        ([, part]) =>
          isGradeRow(part) &&
          normalizeLabel(part.segment.row?.cells[0] ?? "") === name,
      );
      for (const [index] of found) this.used.add(index);
      if (found.length === 1) {
        const [index, part] = found[0]!;
        const whole = this.#gradeRow(
          row,
          grade,
          NEEDED[family],
          part,
          (column) => valueAt(own, grades, i, column, family),
          improvements,
        );
        if (whole) this.gradeRows.add(index);
      } else
        this.differs(
          found.length === 0
            ? `the page's grade table has no row "${grade}"`
            : `the page's grade table has two rows "${grade}"`,
          { ...sourceOf(row), book: row.name },
        );
    }
  }

  /** Whether the book gives a value for every cell of the row. */
  #gradeRow(
    row: TableRow,
    grade: string,
    needed: readonly string[],
    { segment, url }: RowPart,
    valueOf: (column: GradeColumn) => string | undefined,
    improvements: Improvements,
  ): boolean {
    const { columns, cells } = segment.row!;
    const source = sourceOf(row);
    const page = url !== undefined && { url };
    if (columns.length !== cells.length) {
      this.differs(
        `the page's row "${grade}" has another width than its header`,
        { ...source, book: row.name, aon: segment.text, ...page },
      );
      return false;
    }
    let whole = true;
    const shown = new Set<GradeColumn>();
    for (const [i, label] of columns.entries()) {
      if (i === 0) continue;
      const aon = cells[i]!;
      const column = GRADE_COLUMNS.get(normalizeLabel(label));
      const about = {
        ...source,
        cell: cellOf(row, label, grade),
        aon,
        ...page,
      };
      const value =
        column === undefined || shown.has(column) ? undefined : valueOf(column);
      if (column !== undefined) shown.add(column);
      if (value === undefined) whole = false;
      const equal =
        value !== undefined &&
        sameValue(
          column === "step" || column === "price"
            ? "price"
            : column === "upgrades"
              ? "upgrades"
              : "level",
          value,
          aon,
        );
      this.#add({
        ...about,
        result: equal ? "match" : "differs",
        ...(value !== undefined && { book: value }),
        ...(!equal && {
          note:
            value === undefined
              ? column === "price" && this.#item.rows?.family === "armor"
                ? "the book gives no certain total"
                : "nothing in the book gives this value"
              : `with the improvements of ${improvements.block.id}`,
        }),
      });
    }
    for (const label of needed)
      if (!shown.has(GRADE_COLUMNS.get(normalizeLabel(label))!))
        this.#add({
          ...source,
          cell: cellOf(row, label, grade),
          result: "book-only",
          book: valueOf(GRADE_COLUMNS.get(normalizeLabel(label))!) ?? "",
        });
    return whole;
  }

  /** Reports a level in the page's heading when neither the entry's heading nor a row or grade line has one. */
  headingLevel(): void {
    const { level, rows } = this.#item;
    const aon = this.#headingLevel();
    if (aon === undefined || level !== undefined) return;
    const known = [...(rows?.rows ?? []), ...(rows?.printed ?? [])].some(
      ({ statistics }) =>
        statistics.some(({ label }) => meaningOf(label) === "level"),
    );
    if (!known)
      this.differs(
        "the heading's level: no row or matching block of the item has it",
        {
          aon,
        },
      );
  }

  /**
   * Reports the page's statistics that neither a row nor a block of the item has. For a block id those are all that the
   * page shows; an entry's other fields stay with the caller, which confirms no item that has one left.
   */
  leftovers(): void {
    const all = this.#item.byBlock === true;
    const reported = new Set<number>();
    for (const field of all ? this.#shown : this.#fields) {
      const { index, meaning, value, part } = field;
      if (!all && meaning === "level" && part.grade !== undefined) continue;
      const { segment, url } = part;
      if (part.used || part.reported || this.#compared.has(field)) continue;
      // A field without a value is the caller's.
      if (isDash(value) && !DASH_COUNTS.has(meaning)) continue;
      if (reported.has(index)) continue;
      reported.add(index);
      this.used.add(index);
      const label = segment.field?.label ?? "Traits";
      this.differs(`${label}: no row or matching block of the item has it`, {
        aon: segment.text,
        ...(url !== undefined && { url }),
      });
    }
    for (const [index, part] of this.#parts.entries()) {
      const inGradeTable = isGradeRow(part);
      if (!inGradeTable && !(all && isStatisticsRow(part))) continue;
      if (part.used || part.reported || this.used.has(index)) continue;
      this.used.add(index);
      this.differs(
        inGradeTable
          ? "a row of the page's grade table that the book lacks"
          : "a row of statistics: no matching block of the item has it",
        {
          aon: part.segment.text,
          ...(part.url !== undefined && { url: part.url }),
        },
      );
    }
  }
}

const sourceOf = ({
  block,
}: TableRow): Pick<BlockResult, "block" | "textSha" | "class"> => ({
  block: block.id,
  textSha: block.textSha,
  class: block.class,
});
const cellOf = (
  { row, name }: TableRow,
  column: string,
  grade?: string,
): ResultCell => ({
  row,
  name,
  column,
  ...(grade !== undefined && { grade }),
});

/**
 * Compares every row of the item, in every grade, with the statistics and grade tables among `parts`, which are all parts
 * in page order. It is also called for an item without rows, because a statistic that AoN shows and the book's text and
 * tables lack is `differs`. A value that no rule covers never matches. For an item that isn't equipment it compares
 * nothing.
 */
export function compareRows(
  item: BookItem,
  parts: readonly RowPart[],
): RowComparison {
  const comparison = new Comparison(item, parts);
  const { results, used, gradeRows } = comparison;
  const type = item.entryType?.toUpperCase();
  const equipment =
    item.rows !== undefined ||
    (type === undefined
      ? comparison.looksLikeEquipment()
      : EQUIPMENT.has(type));
  if (!equipment) return { results, used, gradeRows };
  if (item.rows !== undefined) comparison.withRows(item.rows);
  comparison.headingLevel();
  comparison.leftovers();
  return { results, used, gradeRows };
}
