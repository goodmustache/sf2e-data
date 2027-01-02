// SPDX-License-Identifier: Apache-2.0
// What of a book is an entity's text, and how its lines split: one rule for the draft and the text check
// (DATA-045, DATA-048 to DATA-050, DATA-052).
import { type CorpusEntry, headingsOf, isBoxed } from "./corpus-text.ts";
import { splitOutside } from "./draft/tokens.ts";
import { entitySlug } from "./entity-slug.ts";
import { startsWith } from "./extract/entries.ts";
import type { Block } from "./extract/types.ts";

export const GRADES = [
  "commercial",
  "tactical",
  "advanced",
  "superior",
  "elite",
  "ultimate",
  "paragon",
];

/**
 * The grades of a precious material, which aren't those of an item.
 *
 * Rules: Starfinder Player Core › Equipment › Precious Ammunition & Weapons
 */
export const MATERIAL_GRADES = ["low", "standard", "high"];

/** What a line `Type …; Level …; Price …` prints for one grade or type of an item. */
export interface Version {
  grade?: string;
  /** What the type prints beside its grade. */
  name: string;
  values: Map<string, string>;
}

const TYPE = /^Type /;
export const isTypeLine = ({ kind, text = "" }: Block): boolean =>
  kind !== "heading" && TYPE.test(text);

/** The values of a line by their label. A part in lower case goes on with the value before it. */
export function valuesOf(line: string): Map<string, string> {
  const values = new Map<string, string>();
  let last = "";
  for (const part of line.split("; ")) {
    const label = /^(\p{Lu}[\p{L}’-]*)(?: |$)/u.exec(part)?.[1];
    if (label === undefined)
      values.set(last, [values.get(last), part].filter(Boolean).join("; "));
    else {
      last = label;
      values.set(label, part.slice(label.length).trim());
    }
  }
  return values;
}

/** Reads `Type tactical; Level 5; Price 90 credits`. */
export function versionOf(line: string): Version {
  const values = valuesOf(line);
  const type = values.get("Type")!;
  const [first = "", ...rest] = type.split(" ");
  return GRADES.includes(first.toLowerCase())
    ? { grade: first.toLowerCase(), name: rest.join(" "), values }
    : { name: type, values };
}

export const isBonus = ({ name }: Version): boolean => /^\+\d/.test(name);

const wordsOf = (name: string): string[] => entitySlug(name).split("-");

/** A line of a grade or type, and the blocks under it. */
export interface Part {
  version: Version;
  blocks: Block[];
}

/** The blocks that `blocks` print for all grades or types, and those of each one. */
export function partsOf(blocks: Block[]): { shared: Block[]; parts: Part[] } {
  const parts: Part[] = [];
  const shared: Block[] = [];
  for (const block of blocks)
    if (isTypeLine(block))
      parts.push({ version: versionOf(block.text!), blocks: [block] });
    else (parts.at(-1)?.blocks ?? shared).push(block);
  return { shared, parts };
}

/** The entity that one type of a printed item makes. */
interface ItemType {
  type: string;
  /** `<type>` when that shares a word with the item's name, else `<item>, <type>`. */
  name: string;
  /** What the entry prints for all types and for this one. */
  blocks: Block[];
}

/** The types that make entities of their own from one printed item; none for an item with grades or bonuses only. */
export function typesIn(entry: CorpusEntry): ItemType[] {
  const { shared, parts } = partsOf(entry.blocks);
  const versions = parts.map(({ version }) => version);
  if (versions.some((version) => version.name === "" || isBonus(version)))
    return [];
  const words = wordsOf(entry.name);
  return [...new Set(versions.map(({ name }) => name))].map((type) => ({
    type,
    blocks: [
      ...shared,
      ...parts
        .filter(({ version }) => version.name === type)
        .flatMap(({ blocks }) => blocks),
    ],
    name: wordsOf(type).some((word) => words.includes(word))
      ? type
      : `${entry.name}, ${type}`,
  }));
}

/** Whether a paragraph's `term` is the name of a table's row, or one that the row's name says more of. */
export function isTermOf(term: string, name: string): boolean {
  const [base = ""] = name.split(",");
  return [name, base, `${base}s`, `${base}es`].some(
    (form) => entitySlug(form) === entitySlug(term),
  );
}

/**
 * Whether `entry` defines the trait `name` under another heading: the name's plural, or several names joined by "and".
 * It stands directly below a heading on traits and has no printed type.
 */
function isTraitHeading(entry: CorpusEntry, name: string): boolean {
  if (
    entry.type !== undefined ||
    !/\bTraits$/.test(headingsOf(entry).at(-2) ?? "")
  )
    return false;
  const parts = entry.name.split(/, (?:and )?| and /).map(entitySlug);
  const own = entitySlug(name);
  return parts.includes(`${own}s`) || (parts.length > 1 && parts.includes(own));
}

/** Whether an entry stands directly below the heading path. */
export const isBelow = (entry: CorpusEntry, path: string[]): boolean => {
  const headings = headingsOf(entry);
  return headings.length === path.length + 1 && startsWith(headings, path);
};

const hasKind = ({ blocks }: CorpusEntry, kind: Block["kind"]): boolean =>
  blocks.some((block) => block.kind === kind);

/** Whether the entry prints an action, or a feat: one with a printed type, an icon beside its heading, traits or outcomes. */
export const isActionOrFeat = (entry: CorpusEntry): boolean =>
  entry.type !== undefined ||
  entry.blocks[0]?.actions !== undefined ||
  hasKind(entry, "trait-line") ||
  hasKind(entry, "outcome");

/** The boxes on `main` elsewhere in its section, whose headings have its name among their words, and those in them. */
function boxesOn(main: CorpusEntry, entries: CorpusEntry[]): CorpusEntry[] {
  const section = headingsOf(main).slice(0, -1);
  const name = entitySlug(main.name.split(/ *\([^()]*\)$/)[0]!);
  const boxes = entries.filter(isBoxed);
  const on = boxes.filter(
    (entry) =>
      startsWith(headingsOf(entry), section) &&
      `-${entitySlug(entry.name)}-`.includes(`-${name}-`),
  );
  return boxes.filter(
    (entry) =>
      on.includes(entry) || on.some((box) => isBelow(entry, headingsOf(box))),
  );
}

const hasText = ({ blocks }: CorpusEntry): boolean =>
  blocks.some(({ kind }) => kind !== "heading");

/** Whether an ancestry's abilities end at the entry: here the book starts to tell about its people. */
export const endsAbilities = ({ name }: CorpusEntry): boolean =>
  /^You Might\b/.test(name);

/**
 * What the book prints about the action `main` beside its rules: when its heading stands directly below a section of its
 * name, such as "Recall Knowledge (Untrained)", the section's introduction and the other entries directly below it. A box
 * there is about more than the action.
 */
function sectionOf(main: CorpusEntry, entries: CorpusEntry[]): CorpusEntry[] {
  const section = headingsOf(main).slice(0, -1);
  const [name = ""] = (section.at(-1) ?? "").split(/ *\([^()]*\)$/);
  if (entitySlug(name) !== entitySlug(main.name)) return [];
  return entries.filter(
    (entry) =>
      startsWith(headingsOf(entry), section) &&
      headingsOf(entry).length <= section.length + 1 &&
      entry.id !== main.id &&
      hasText(entry) &&
      !isBoxed(entry) &&
      !isActionOrFeat(entry),
  );
}

/** Whether the entry prints an action or a feat, or is part of an action's own section. */
export const belongsToAction = (
  entry: CorpusEntry,
  entries: CorpusEntry[],
): boolean =>
  isActionOrFeat(entry) ||
  entries.some(
    (action) =>
      action.type === undefined &&
      isActionOrFeat(action) &&
      sectionOf(action, entries).some(({ id }) => id === entry.id),
  );

/**
 * The further entries whose text belongs to the entity that `main` prints. For a trait those are its definitions under
 * another heading, for an action the rest of a section of its name. For an ancestry, a skill and a condition they stand
 * directly under its own heading; for the last two they are also the boxes on it elsewhere in its section.
 */
export function furtherEntries(
  type: string,
  main: CorpusEntry,
  entries: CorpusEntry[],
): CorpusEntry[] {
  if (type === "trait")
    return entries.filter(
      (entry) => hasText(entry) && isTraitHeading(entry, main.name),
    );
  // A definition of a glossary has no heading of its own.
  if (
    !["action", "ancestry", "skill", "condition"].includes(type) ||
    headingsOf(main).at(-1) !== main.name
  )
    return [];
  if (type === "action") return sectionOf(main, entries);
  const below = entries.filter((entry) => isBelow(entry, headingsOf(main)));
  if (type === "ancestry") {
    const end = below.findIndex(endsAbilities);
    return below.slice(0, Math.max(end, 0)).filter(hasText);
  }
  const own = new Set([...below, ...boxesOn(main, entries)]);
  return entries.filter(
    (entry) =>
      own.has(entry) &&
      entry.id !== main.id &&
      hasText(entry) &&
      !(type === "skill" && isActionOrFeat(entry)),
  );
}

/** What parts the acts of a deity's line. Semicolons part acts that have commas of their own. */
export const separatorIn = (line: string): RegExp =>
  line.includes("; ") ? /; (?:and )?/ : /, (?:and )?/;

/** The separators of the line, in order. */
export const separatorsIn = (line: string): string[] =>
  (line.includes("; ")
    ? line.match(/; (?:and )?/g)
    : line.match(/, (?:and )?/g)) ?? [];

export const actsIn = (line: string): string[] => line.split(separatorIn(line));

export interface ClericSpell {
  rank: number;
  name: string;
  /** What the line prints in brackets at the spell. */
  note?: string;
}

/** The spells of the line `1st: <spell>, 3rd: <spell> (<note>)`; none when a part of it can't be read. */
export function clericSpellsIn(line: string): ClericSpell[] | undefined {
  const spells = splitOutside(line, /[,;] (?=\d)/).map((part) =>
    /^(\d+)(?:st|nd|rd|th):? ([^(]+?)(?: \((.+)\))?$/.exec(part),
  );
  if (spells.includes(null)) return undefined;
  return spells.map((spell) => ({
    rank: Number(spell![1]),
    name: spell![2]!,
    ...(spell![3] === undefined ? {} : { note: spell![3] }),
  }));
}
