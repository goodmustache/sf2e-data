// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf } from "../corpus-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { GRADES, isTermOf } from "../entity-text.ts";
import { startsWith } from "../extract/entries.ts";
import type { Block } from "../extract/types.ts";
import { type Context } from "./record.ts";
import {
  enumOf,
  idOf,
  isBlank,
  numberOf,
  splitOutside,
  unlessEmpty,
} from "./tokens.ts";

const LISTS =
  /^(?:Item|Armor|Shield|Weapon|Unarmed Attack|Ammunition|Grenade)\b/;
/** The column that this tool adds for the heading that a table prints between its rows. */
const BANNER = "Banner";

/** One row of a table that lists items. */
interface Row {
  /** The table, with the page of the row. It keeps `pageEnd` only when the row can be on any page up to it. */
  block: Block;
  header: string[];
  cells: string[];
  /** The name without what the row prints beside it. */
  name: string;
}

export interface Named {
  name: string;
  grade?: string;
  marks: string[];
  unitSize?: number;
  /** The row prints a size of the item, which no field holds. */
  hasSize: boolean;
}

/** Reads the name cell of a row, such as `Rope, commercial (50 Feet)T`. */
export function readName(cell: string): Named {
  let name = cell.trim();
  const marks: string[] = [];
  for (let mark; (mark = /(?<=[\p{Ll}\d)]) ?([TU])$| ([TU])$/u.exec(name));) {
    marks.push(mark[1] ?? mark[2]!);
    name = name.slice(0, mark.index);
  }
  const bracket = / *\(([^()]*)\)$/.exec(name);
  const inside = bracket?.[1] ?? "";
  if (bracket) name = name.slice(0, bracket.index);
  const suffix = /, *(\p{L}+)$/u.exec(name);
  const grade = GRADES.find((of) => of === suffix?.[1]!.toLowerCase());
  if (grade) name = name.slice(0, suffix!.index);
  if (/^\p{L}/u.test(inside)) name += `, ${inside.toLowerCase()}`;
  return {
    name,
    ...(grade ? { grade } : {}),
    marks,
    ...(/^\d+$/.test(inside) ? { unitSize: Number(inside) } : {}),
    hasSize: /^\d+ /.test(inside),
  };
}

/** `Item Level` and `AC Bonus1` are the columns `Level` and `AC Bonus`. */
const columnOf = (cell: string): string =>
  cell.replace(/^Item Level$/, "Level").replace(/\d$/, "");

const isHeader = ([first = "", ...rest]: string[]): boolean =>
  LISTS.test(first) && rest.includes("Price");

/** The rows of a table that lists items with their prices; none of another table. */
function rowsOf(block: Block): Row[] {
  let header: string[] | undefined;
  let banner = "";
  const rows: Row[] = [];
  const all = block.cells ?? [];
  const { pageEnd, ...table } = block;
  const further = (pageEnd ?? block.pdfPage) - block.pdfPage;
  // Only its column headings, printed again, show where a table goes on to the next page.
  const isKnown = all.filter(isHeader).length === further + 1;
  let at = -1;
  const onPage = (): Block =>
    isKnown && block.page
      ? { ...table, page: String(Number(block.page) + at) }
      : block;
  for (const cells of all) {
    const [first = "", ...rest] = cells;
    if (isHeader(cells)) {
      header = [...cells.map(columnOf), BANNER];
      at += 1;
    } else if (rest.every((cell) => cell.trim() === "")) banner = first;
    else if (header !== undefined && first !== "No armor")
      rows.push({
        block: onPage(),
        header,
        cells: [...cells, banner],
        name: readName(first).name,
      });
  }
  return rows;
}

const TERM = /^([^.:]+): /;

/** The paragraphs that say what the row's item is, without its name. */
function paragraphsOf(
  row: Row,
  entries: CorpusEntry[],
  names: string[],
): Block[] {
  const section = row.block.headings.slice(0, -1);
  const isTerm = ({ kind, text = "" }: Block, of: string[]): boolean => {
    const term = kind === "rules" ? TERM.exec(text)?.[1] : undefined;
    return term !== undefined && of.some((name) => isTermOf(term, name));
  };
  for (const entry of entries) {
    if (!startsWith(headingsOf(entry), section)) continue;
    const at = entry.blocks.findIndex((block) => isTerm(block, [row.name]));
    if (at === -1) continue;
    const [first, ...rest] = entry.blocks.slice(at) as [Block, ...Block[]];
    const end = rest.findIndex(
      (block) => block.kind !== "rules" || isTerm(block, names),
    );
    return [
      { ...first, text: first.text!.replace(TERM, "") },
      ...rest.slice(0, end === -1 ? rest.length : end),
    ];
  }
  return [];
}

/**
 * An entry for each item that only a table prints. Its first block has the item's rows of the table, and the others
 * the paragraphs that name it.
 */
export function rowEntriesOf(
  entries: CorpusEntry[],
  taken: ReadonlySet<string>,
): CorpusEntry[] {
  const tables = entries.flatMap((entry) =>
    entry.blocks.flatMap((block) => {
      const rows = rowsOf(block);
      return rows.length === 0 ? [] : [rows];
    }),
  );
  const names = tables.flatMap((rows) => rows.map(({ name }) => name));
  return tables.flatMap((rows) =>
    [...Map.groupBy(rows, ({ name }) => entitySlug(name))]
      // A row for each bonus of an item belongs to the entry that has the name without the bonus.
      .filter(
        ([, of]) => !taken.has(entitySlug(of[0]!.name.replace(/^\+\d+ /, ""))),
      )
      .map(([key, of]) => {
        const { block, header, name } = of[0]!;
        const marks = of.flatMap(({ cells }) => readName(cells[0]!).marks);
        const id = `${block.id}:${key}`;
        const page = block.page ?? "";
        // A caption is a kind that the frame leaves out of the text.
        const first: Block = {
          ...block,
          id,
          kind: "caption",
          cells: [header, ...of.map(({ cells }) => cells)],
          traits: [
            ...(marks.includes("T") ? ["Tech"] : []),
            ...(marks.includes("U") ? ["Uncommon"] : []),
          ],
        };
        return {
          id,
          name,
          page,
          blocks: [first, ...paragraphsOf(of[0]!, entries, names)],
        };
      }),
  );
}

/** Whether `rowEntriesOf` made the entry. */
export const isRowEntry = ({ blocks }: CorpusEntry): boolean =>
  blocks[0]!.cells !== undefined;

/** A row of an entry that `rowEntriesOf` made, by its columns. */
export type Columns = (column: string) => string | undefined;

export function columnsOf({ blocks }: CorpusEntry): Columns[] {
  const [header, ...rows] = blocks[0]!.cells!;
  return rows.map((cells) => (column) => {
    const cell = cells[header!.indexOf(column)];
    return cell === undefined || isBlank(cell) ? undefined : cell.trim();
  });
}

const DAMAGE_TYPES: Readonly<Record<string, string>> = {
  A: "acid",
  B: "bludgeoning",
  C: "cold",
  E: "electricity",
  F: "fire",
  M: "mental",
  P: "piercing",
  S: "slashing",
  So: "sonic",
  V: "void",
};

interface TraitValue {
  name: string;
  value?: string;
}

const VALUED = /^(.+?) (\+?\d+|\d*d\d+|[A-Z][a-z]?)(?: ft\.)?$/;

/** A trait as a table prints it, such as `Thrown 20 ft.` or `critical (sonic)`. */
function traitOf(printed: string): TraitValue {
  const [, name, value] =
    /^([^(]+?) \((.+)\)$/.exec(printed) ?? VALUED.exec(printed) ?? [];
  if (name === undefined || value === undefined)
    return { name: printed.toLowerCase() };
  const lower = name.toLowerCase();
  const plain = value.replace(/^\+/, "").replace(/ ft\.$/, "");
  return {
    name: lower,
    value:
      lower === "modular"
        ? value
        : lower === "professional"
          ? value.toLowerCase()
          : plain,
  };
}

const traitsOf = (text: string): TraitValue[] =>
  splitOutside(text, /, (?:and )?/).map(traitOf);

/** The traits that the row of `entry` prints with their values. */
export function rowTraits(entry: CorpusEntry): TraitValue[] {
  const columns = columnsOf(entry)[0]!;
  const text = ["Weapon Traits", "Armor Traits", "Traits"]
    .map(columns)
    .find((cell) => cell !== undefined);
  return text === undefined ? [] : traitsOf(text);
}

/** The number in a column, or a TODO for a value that has none. */
const numbers =
  (columns: Columns, todo: string[]) =>
  (column: string): number | undefined => {
    const cell = columns(column);
    const value = cell === undefined ? undefined : numberOf(cell);
    if (cell !== undefined && value === undefined)
      todo.push(column.toLowerCase());
    return value;
  };

const blocksHeader = ({ blocks }: CorpusEntry): string =>
  blocks[0]!.cells![0]![0]!;

/** Rules: Starfinder Player Core › Equipment › Weapons › Weapon Traits */
function modesOf(
  value: string,
  dice: Record<string, unknown>,
  traits: TraitValue[],
): Record<string, unknown>[] {
  return splitOutside(value, /,? or /).map((mode) => {
    const tokens = splitOutside(mode, /, (?:and )?| and /);
    const type = tokens
      .map((token) => DAMAGE_TYPES[token])
      .find((name) => name !== undefined);
    const own = tokens
      .filter((token) => DAMAGE_TYPES[token] === undefined)
      .map(traitOf);
    const name = type ?? own[0]!.name;
    return {
      id: entitySlug(name),
      label: name.charAt(0).toUpperCase() + name.slice(1),
      ...(type && {
        damage: { ...dice, damageTypeId: `damage-type.${type}` },
      }),
      traits: [
        ...traits,
        ...own.filter((trait) => !traits.some((of) => of.name === trait.name)),
      ],
    };
  });
}

function areaOf(
  traits: TraitValue[],
  todo: string[],
): Record<string, unknown> | undefined {
  const area = traits.find(({ name }) => name === "area");
  if (area === undefined) return undefined;
  const [, shape, size] =
    /^(cone|line|burst)(?: (\d+))?$/.exec(area.value ?? "") ?? [];
  if (shape === undefined || (shape === "burst") !== (size !== undefined)) {
    todo.push("area");
    return undefined;
  }
  return {
    shape: enumOf("AREA_SHAPE", shape),
    ...(size && { size: Number(size) }),
  };
}

function weaponOf(
  entry: CorpusEntry,
  columns: Columns,
  todo: string[],
): Record<string, unknown> {
  const numeric = numbers(columns, todo);
  const traits = rowTraits(entry);
  const [, dice, die, letters = ""] =
    /^(\d+)d(\d+)(?: (.+))?$/.exec(columns("Damage") ?? "") ?? [];
  const roll = { dice: Number(dice), die: Number(die) };
  const type = DAMAGE_TYPES[letters];
  const modular = traits.find(({ name }) => name === "modular")?.value;
  const isByMode = letters === "Modular" && modular !== undefined;
  if (dice === undefined) todo.push("damage");
  else if (type === undefined && !isByMode) todo.push("damage type");
  const banner = columns(BANNER) ?? "";
  const category = blocksHeader(entry).startsWith("Unarmed Attack")
    ? "unarmed"
    : /^(?:Simple|Martial|Advanced)(?= .*Weapons$)/.exec(banner)?.[0];
  if (category === undefined) todo.push("weapon category");
  const boost = traits.find(({ name }) => name === "boost")?.value;
  if (boost?.startsWith("d"))
    todo.push(`trait value: boost ${boost}, the number of dice isn't printed`);
  if (/^\d+ /.test(columns("Magazine") ?? ""))
    todo.push("magazine: the kind of ammunition has no field");
  const area = areaOf(traits, todo);
  const group = columns("Group");
  return {
    ...(dice !== undefined &&
      !isByMode && {
        damage: {
          ...roll,
          ...(type && { damageTypeId: `damage-type.${type}` }),
        },
      }),
    ...(group && { groupId: idOf("weapon-group", group) }),
    ...unlessEmpty("range", numeric("Range")),
    ...unlessEmpty("reload", numeric("Reload")),
    ...unlessEmpty("magazine", numeric("Magazine")),
    ...unlessEmpty("expend", numeric("Expend")),
    ...unlessEmpty("upgradeSlots", numeric("Upgrades")),
    ...(category && { category: enumOf("WEAPON_CATEGORY", category) }),
    ...(modular !== undefined && { modes: modesOf(modular, roll, traits) }),
    ...(area && { area }),
  };
}

function armorOf(
  entry: CorpusEntry,
  columns: Columns,
  todo: string[],
): Record<string, unknown> {
  const numeric = numbers(columns, todo);
  const category = /^(?:Unarmored|Light|Medium|Heavy)(?=$| )/.exec(
    headingsOf(entry).at(-1) ?? "",
  )?.[0];
  if (category === undefined) todo.push("armor category");
  const group = columns("Group");
  return {
    ...unlessEmpty("acBonus", numeric("AC Bonus")),
    ...unlessEmpty("dexCap", numeric("Dex Cap")),
    ...unlessEmpty("checkPenalty", numeric("Check Penalty")),
    ...unlessEmpty("speedPenalty", numeric("Speed Penalty")),
    ...unlessEmpty("upgradeSlots", numeric("Upgrades")),
    ...(category && { category: enumOf("ARMOR_CATEGORY", category) }),
    ...unlessEmpty("strengthRequirement", numeric("Strength")),
    ...(group && { groupId: idOf("armor-group", group) }),
  };
}

function shieldOf(columns: Columns, todo: string[]): Record<string, unknown> {
  const numeric = numbers(columns, todo);
  // A second bonus counts while taking cover, and the number of a footnote can follow it.
  const cover = /\/\+(\d)\d?$/.exec(columns("AC Bonus") ?? "")?.[1];
  const [, hp, threshold] =
    /^(\d+) \((\d+)\)$/.exec(columns("HP (BT)") ?? "") ?? [];
  if (hp === undefined) todo.push("hit points and broken threshold");
  return {
    ...unlessEmpty("acBonus", numeric("AC Bonus")),
    ...unlessEmpty("hardness", numeric("Hardness")),
    ...(hp && { hp: Number(hp), brokenThreshold: Number(threshold) }),
    ...unlessEmpty("speedPenalty", numeric("Speed Penalty")),
    ...(cover && { coverAcBonus: Number(cover) }),
  };
}

/** What a row prints about the hands that hold its item. */
function handsOf(
  entry: CorpusEntry,
  columns: Columns,
  todo: string[],
): Record<string, unknown> {
  const names = rowTraits(entry).map(({ name }) => name);
  if (blocksHeader(entry).startsWith("Shield")) {
    // Rules: Starfinder Player Core › Equipment › Shields › Attacking with a Shield › Shield Traits
    todo.push("hands: not printed, set by the traits");
    return { hands: names.includes("installed") ? 0 : 1 };
  }
  const cell = columns("Hands");
  if (cell === undefined) return {};
  const [, few, many] = /^(\d)(?: or (\d))?\*?$/.exec(cell) ?? [];
  if (few !== undefined && many === undefined) return { hands: Number(few) };
  todo.push(many === undefined ? "hands" : `hands: ${few} or ${many}`);
  return {};
}

/** The pages that the row can be on, when the book's text doesn't show which. */
function pagesOf({ blocks }: CorpusEntry): string | undefined {
  const { page, pdfPage, pageEnd } = blocks[0]!;
  if (!page || pageEnd === undefined) return undefined;
  const further = pageEnd - pdfPage;
  return `${page} ${further === 1 ? "or" : "to"} ${Number(page) + further}`;
}

/** What the row of `entry` prints beside its level, price and Bulk. */
export function rowBody(
  entry: CorpusEntry,
  { todo }: Context,
): Record<string, unknown> {
  const rows = columnsOf(entry);
  const columns = rows[0]!;
  const table = blocksHeader(entry);
  const named = readName(entry.blocks[0]!.cells![1]![0]!);
  const hands = handsOf(entry, columns, todo);
  const pages = pagesOf(entry);
  if (pages) todo.push(`page: ${pages}`);
  if (new Set(rows.map((row) => row("Hands"))).size > 1)
    todo.push("hands: by grade");
  if (named.hasSize) todo.push("name: a size in brackets");
  if (named.grade && !hasGrades(entry))
    todo.push(`grade: ${named.grade}, not a variant`);
  const isWeapon = /^(?:Weapon|Unarmed Attack)/.test(table);
  const isArmor = table.startsWith("Armor");
  const isShield = table.startsWith("Shield");
  if (!isWeapon && columns("Magazine") !== undefined)
    todo.push("capacity of its magazine");
  return {
    ...hands,
    ...unlessEmpty("unitSize", named.unitSize),
    ...(isWeapon && { weapon: weaponOf(entry, columns, todo) }),
    ...(isArmor && { armor: armorOf(entry, columns, todo) }),
    ...(isShield && { shield: shieldOf(columns, todo) }),
  };
}

/** Whether the grades of the row's item are listed; weapons, armor and shields improve by a table of their own. */
export const hasGrades = (entry: CorpusEntry): boolean =>
  !/^(?:Weapon|Armor|Shield)/.test(blocksHeader(entry));
