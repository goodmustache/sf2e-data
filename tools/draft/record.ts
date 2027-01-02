// SPDX-License-Identifier: Apache-2.0
import { Document, isScalar, visit } from "yaml";
import {
  type CorpusEntry,
  fitsType,
  withoutPageNumbers,
  headingsOf,
} from "../corpus-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { furtherEntries } from "../entity-text.ts";
import type { BlockKind, Glyph } from "../extract/types.ts";
import { blockLines } from "../extract/write/markdown.ts";

/**
 * What a type does with a label that starts a line at the head of an entry. The value of a `field` label goes to a
 * field of the record, so a line that has only such labels isn't repeated in the text.
 */
export type Labels = Readonly<Record<string, "field" | "text">>;

/** What a type does with the blocks of a kind. A kind that isn't named fails. */
export type Kinds = Readonly<Partial<Record<BlockKind, "text" | "skip">>>;

export interface Passage {
  text: string;
  page: string;
}

/** What follows a label, with the id of the block that has it. */
interface Field extends Passage {
  id: string;
}

/** An entry, read by its type's labels. */
export interface Reading {
  entry: CorpusEntry;
  actions: Glyph[];
  /** In lower case, without the rarity. */
  traits: string[];
  rarity: string;
  /** What follows each label at the head of the entry. */
  fields: Map<string, Field>;
  /** The text of the record, a blank line between paragraphs. */
  markdown: string;
  /** The page that the text starts on. */
  page: string;
  /** The id of a first line without a known label that the type leaves out. */
  leftOut?: string;
}

/** One type of entity that the tool drafts. */
export interface DraftType {
  /** The argument of the command, the folder and the prefix of the ids. */
  name: string;
  /** The field of `Entity` that holds the body. */
  field: string;
  labels: Labels;
  kinds?: Kinds;
  /**
   * What the type does with a first line that has no known label, such as a deity's title: `text` keeps it, `todo`
   * leaves it out and notes its block at the top of the record. Without this, the line fails.
   */
  headLine?: "text" | "todo";
  /** For a type that prints entries which only the brackets in their names tell apart. */
  keepsBrackets?: boolean;
  /**
   * The entries that make each record, the one that gives its name first, without those of `furtherEntries`. For what the book prints without an entry,
   * such as the row of a table, a type makes one with an id and a block of its own.
   */
  select: (entries: CorpusEntry[]) => CorpusEntry[][];
  /** Whose the entry is, such as a class, when the book prints that. Ids of entries with one name end with it. */
  owner?: (entry: CorpusEntry, entries: CorpusEntry[]) => string | undefined;
  body: (main: Reading, context: Context) => Record<string, unknown>;
  /** Fields beside the body, such as `effects`; `traits` here take the place of the entry's. */
  beside?: (main: Reading, context: Context) => Record<string, unknown>;
}

/** What a type's `body` has beside the reading of the record's first entry. */
export interface Context {
  /** The readings of all the record's entries. */
  all: Reading[];
  /** All entries of the book. */
  entries: CorpusEntry[];
  /** Those of them that are in a record of the type. */
  drafted: ReadonlySet<CorpusEntry>;
  /** What the author has to settle, in ids and tokens. */
  todo: string[];
}

export interface Drafts {
  /** The YAML of each record by its id. */
  files: Map<string, string>;
  failures: string[];
}

const DEFAULT_KINDS: Kinds = {
  heading: "skip",
  "trait-line": "skip",
  caption: "skip",
  rules: "text",
  outcome: "text",
  list: "text",
  sidebar: "text",
  table: "text",
};

const RARITIES = ["uncommon", "rare", "unique"];

/** Where a sentence or the introduction of a list ends. */
const END = /[.!?:][)\]”’"']*(?: |$)/u;
/** A capitalised word before the start of a sentence, which no sentence starts with. */
const LABEL_THEN_SENTENCE = /^\p{Lu}[\p{L}’-]+ (?:You|The|A|An|Your) /u;

/** The message has ids and tokens only, so it can be reported. */
export const fail = (entry: CorpusEntry, reason: string): never => {
  throw new Error(`${entry.id}: ${reason}`);
};

/** Whether the book prints a type of the entity type `name` on `entry`, in its heading or as its kind of definition. */
export const isPrintedAs = (entry: CorpusEntry, name: string): boolean =>
  entry.type !== undefined && fitsType(entry, name);

/** `entry` and the action of its name that the book prints inside it. */
export function withOwnAction(
  entry: CorpusEntry,
  entries: CorpusEntry[],
): CorpusEntry[] {
  const path = JSON.stringify([...headingsOf(entry), entry.name]);
  return [
    entry,
    ...entries.filter(
      (other) =>
        other.type === undefined && JSON.stringify(headingsOf(other)) === path,
    ),
  ];
}

/** The parts of a line that starts with a label, each with its label; none when it starts with no known one. */
function partsOf(text: string, labels: Labels): [string, string][] {
  const names = Object.keys(labels);
  const labelOf = (part: string) =>
    names.find((name) => part === name || part.startsWith(`${name} `));
  const parts: [string, string][] = [];
  for (const part of text.split("; ")) {
    const label = labelOf(part);
    if (label !== undefined)
      parts.push([label, part.slice(label.length).trim()]);
    else if (parts.length === 0) return [];
    else parts.at(-1)![1] += `; ${part}`;
  }
  return parts;
}

/** The labels whose value names feats or skills, each after a semicolon. */
const NAMES_AFTER_SEMICOLONS = ["Prerequisites", "Secondary Checks"];

/** `; ` and a capital in another value that is no sentence stand before another label. */
const hidesLabel = ([label, value]: [string, string]): boolean =>
  !NAMES_AFTER_SEMICOLONS.includes(label) &&
  /; \p{Lu}/u.test(value) &&
  !END.test(value);

/** Writes printed bullets (`•`) as a Markdown list. A bullet on its own line belongs to the text below it. */
const withLists = (markdown: string): string =>
  markdown
    .replace(/^•\s*\n(?![|#•\s])/gm, "• ")
    .split("\n")
    .map((line) => {
      if (/^[|#]/.test(line)) return line;
      const [lead = "", ...items] = line.split(/(?:^|\s+)•(?=\s|$)\s*/);
      const list = items
        .filter((item) => item !== "")
        .map((item) => `- ${item}`);
      return [lead, list.join("\n")].filter((part) => part !== "").join("\n\n");
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(- .*)\n\n(?=- )/gm, "$1\n")
    .trim();

/** Reads `entry`: the labelled lines before its first sentence, and the rest as text; without `labels`, all as text. */
export function readEntry(
  entry: CorpusEntry,
  {
    labels,
    kinds,
    headLine,
  }: Pick<DraftType, "kinds" | "headLine"> & { labels?: Labels },
): Reading {
  const uses = { ...DEFAULT_KINDS, ...kinds };
  const fields = new Map<string, Field>();
  const text: Passage[] = [];
  let atHead = labels !== undefined;
  let leftOut: string | undefined;
  for (const block of entry.blocks) {
    const { id, kind, text: raw = "", page: printed } = block;
    const use = uses[kind];
    if (use === undefined) fail(entry, `unknown block kind ${kind} in ${id}`);
    if (use === "skip") continue;
    const page = printed ?? "";
    const parts = atHead && kind === "rules" ? partsOf(raw, labels!) : [];
    if (parts.length === 0) {
      if (
        atHead &&
        kind === "rules" &&
        (!END.test(raw) || LABEL_THEN_SENTENCE.test(raw))
      ) {
        const isFirst =
          text.length === 0 && fields.size === 0 && leftOut === undefined;
        if (!isFirst || headLine === undefined)
          fail(entry, `unknown label in ${id}`);
        if (headLine === "text") text.push({ text: raw, page });
        else leftOut = id;
        continue;
      }
      atHead = false;
    }
    if (parts.some(hidesLabel)) fail(entry, `unknown label in ${id}`);
    for (const [label, value] of parts)
      fields.set(label, { id, text: value, page });
    if (
      parts.length === 0 ||
      parts.some(([label]) => labels![label] === "text")
    )
      text.push({ text: blockLines(block).join("\n"), page });
  }
  const last = text.at(-1);
  if (last) last.text = withoutPageNumbers(entry, last.text);
  const printed = (
    entry.blocks.find((block) => block.traits !== undefined)?.traits ?? []
  ).map((trait) => trait.toLowerCase());
  const rarity = printed.find((trait) => RARITIES.includes(trait)) ?? "common";
  return {
    entry,
    actions: entry.blocks[0]!.actions ?? [],
    traits: printed.filter((trait) => trait !== rarity),
    rarity: `RARITY_${rarity.toUpperCase()}`,
    fields,
    markdown: withLists(text.map((passage) => passage.text).join("\n\n")),
    page: text[0]?.page ?? entry.page,
    ...(leftOut === undefined ? {} : { leftOut }),
  };
}

const COUNTS: Partial<Record<Glyph, number>> = {
  "one-action": 1,
  "two-actions": 2,
  "three-actions": 3,
};

/** The action cost that the icons of a heading print; none for a mix that no cost holds. */
export function costOf(icons: Glyph[]): Record<string, unknown> | undefined {
  const [first, last] = [icons[0], icons.at(-1)];
  if (first === undefined || last === undefined) return undefined;
  if (icons.length === 1 && first === "reaction")
    return { kind: "ACTION_KIND_REACTION" };
  if (icons.length === 1 && first === "free-action")
    return { kind: "ACTION_KIND_FREE" };
  const [actions, maxActions] = [COUNTS[first], COUNTS[last]];
  if (actions === undefined || maxActions === undefined) return undefined;
  return icons.length === 1
    ? { kind: "ACTION_KIND_ACTIONS", actions }
    : { kind: "ACTION_KIND_RANGE", actions, maxActions };
}

export const iconsOf = (icons: Glyph[]): string =>
  icons.map((icon) => `[${icon}]`).join(", ");

/** `{ actionCost }`, or a line in `todo` for icons that no cost holds. */
export function actionCostOf({ all, todo }: Context): Record<string, unknown> {
  const icons = all.find(({ actions }) => actions.length > 0)?.actions ?? [];
  const actionCost = costOf(icons);
  if (actionCost !== undefined) return { actionCost };
  if (icons.length > 0) todo.push(`actions: ${iconsOf(icons)}`);
  return {};
}

const pageField = (page: string): { page?: number } =>
  page === "" ? {} : { page: Number(page) };

export const textBlock = ({
  text,
  page,
}: Passage): Record<string, unknown> => ({
  origin: "TEXT_ORIGIN_VERBATIM_ORC",
  markdown: text,
  ...pageField(page),
});

/** `{ [field]: <text block> }` for what follows `label`, when an entry of the record prints it. */
export function labelled(
  { all }: Context,
  field: string,
  label: string,
): Record<string, unknown> {
  const passage = all.map(({ fields }) => fields.get(label)).find(Boolean);
  return passage === undefined ? {} : { [field]: textBlock(passage) };
}

/** YAML with text as in `sources/`: folded, or literal when a line of it, such as a table row, has to stay one. */
function yamlOf(record: Record<string, unknown>, todo: string[]): string {
  const doc = new Document(record, { aliasDuplicateObjects: false });
  visit(doc, {
    Pair(_, { key, value }) {
      if (!isScalar(key) || key.value !== "markdown" || !isScalar(value))
        return;
      const text = String(value.value);
      if (/[^\n]\n[^\n]/.test(text)) value.type = "BLOCK_LITERAL";
      else if (text.length > 60) value.type = "BLOCK_FOLDED";
    },
  });
  return `${todo.map((line) => `# TODO ${line}\n`).join("")}${doc.toString()}`;
}

/** The name of the record of `entry`: as printed, without what stands in brackets. */
function nameOf(type: DraftType, { name }: CorpusEntry): string {
  if (type.keepsBrackets) return name;
  let left = name;
  // The innermost bracket first, so a bracket in another one leaves nothing behind.
  for (let bracket; (bracket = / *\([^()]*\)/.exec(left));)
    left =
      left.slice(0, bracket.index) +
      left.slice(bracket.index + bracket[0].length);
  return left.trim();
}

/** Reads an entry that isn't the record's own: every line is text, also the traits, after the name and icons of an action. */
function readFurther(entry: CorpusEntry): Reading {
  const reading = readEntry(entry, {
    kinds: { "trait-line": "text" },
  });
  if (reading.actions.length === 0) return reading;
  const heading = `${entry.name} ${iconsOf(reading.actions)}`;
  return { ...reading, markdown: `${heading}\n\n${reading.markdown}` };
}

function draftOf(
  type: DraftType,
  id: string,
  sources: CorpusEntry[],
  book: string,
  context: Pick<Context, "entries" | "drafted">,
): string {
  const further = new Set(
    furtherEntries(type.name, sources[0]!, context.entries),
  );
  const all = sources.map((entry) =>
    further.has(entry) ? readFurther(entry) : readEntry(entry, type),
  );
  const main = all[0]!;
  const { page } = main.entry;
  const name = nameOf(type, main.entry);
  const todo = all.flatMap(({ leftOut }) =>
    leftOut === undefined ? [] : [`left out: ${leftOut}`],
  );
  const reading = { ...context, all, todo };
  const body = type.body(main, reading);
  const beside = type.beside?.(main, reading);
  for (const block of sources.flatMap((entry) => entry.blocks))
    if (block.needsReview !== undefined) todo.push(`needs review: ${block.id}`);
  if (page === "") todo.push("no printed page");
  const traits = [
    ...new Set(
      all.flatMap(({ entry, traits: own }) => (further.has(entry) ? [] : own)),
    ),
  ];
  const text = all
    .filter(({ markdown }) => markdown !== "")
    .map((reading) =>
      textBlock({ text: reading.markdown, page: reading.page }),
    );
  if (text.length === 0) todo.push("no text");
  return yamlOf(
    {
      id,
      name: name.charAt(0).toUpperCase() + name.slice(1),
      [type.field]: body,
      ...(traits.length === 0
        ? {}
        : { traits: traits.map((trait) => ({ name: trait })) }),
      rarity: main.rarity,
      ...beside,
      ...(text.length === 0 ? {} : { text }),
      provenance: { sourceId: book, ...pageField(page) },
    },
    todo,
  );
}

const pagesOf = (sources: CorpusEntry[]): string[] => [
  ...new Set(sources.map(({ page }) => page)),
];

function clash(id: string, groups: CorpusEntry[][]): string {
  const pages = groups.map(([main]) => main!.page || "?");
  return `${id}: ${groups.length === 2 ? "two" : groups.length} entries have this id, on pages ${pages.slice(0, -1).join(", ")} and ${pages.at(-1)}`;
}

/** The entries of each record of `type` by its id. Records that share a name have their owner's name in the id. */
function identified(
  type: DraftType,
  entries: CorpusEntry[],
): Map<string, CorpusEntry[][]> {
  const groups = type
    .select(entries)
    .map((group) => [
      ...group,
      ...furtherEntries(type.name, group[0]!, entries),
    ]);
  const base = ([main]: CorpusEntry[]) =>
    `${type.name}.${entitySlug(nameOf(type, main!))}`;
  const byName = Map.groupBy(groups, base);
  return Map.groupBy(groups, (group) => {
    const id = base(group);
    const owner =
      byName.get(id)!.length === 1
        ? undefined
        : type.owner?.(group[0]!, entries);
    return owner === undefined ? id : `${id}-${entitySlug(owner)}`;
  });
}

/** Drafts each record of `type` in `entries`. A record that fails is left out and reported. */
export function draftType(
  type: DraftType,
  entries: CorpusEntry[],
  book: string,
): Drafts {
  const files = new Map<string, string>();
  const failures: string[] = [];
  const records = identified(type, entries);
  const drafted = new Set([...records.values()].flat(2));
  for (const [id, groups] of records) {
    if (groups.length > 1) {
      failures.push(clash(id, groups));
      continue;
    }
    try {
      files.set(id, draftOf(type, id, groups[0]!, book, { entries, drafted }));
    } catch (error) {
      failures.push((error as Error).message);
    }
  }
  return { files, failures };
}

/** Id, printed name, type and pages of each record of `type`. */
export function idsOf(
  type: DraftType,
  entries: CorpusEntry[],
): { rows: string[][]; failures: string[] } {
  const rows: string[][] = [];
  const failures: string[] = [];
  for (const [id, groups] of identified(type, entries))
    if (groups.length > 1) failures.push(clash(id, groups));
    else {
      const [sources] = groups as [CorpusEntry[]];
      rows.push([id, sources[0]!.name, type.name, pagesOf(sources).join(", ")]);
    }
  return { rows, failures };
}
