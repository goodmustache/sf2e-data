// SPDX-License-Identifier: Apache-2.0
import {
  isBonus,
  isTypeLine,
  type Part,
  partsOf,
  type Version,
  versionOf,
  typesIn,
} from "../entity-text.ts";
import { type CorpusEntry, headingsOf } from "../corpus-text.ts";
import { entitySlug } from "../entity-slug.ts";
import type { Block } from "../extract/types.ts";
import {
  columnsOf,
  hasGrades,
  isRowEntry,
  readName,
  rowBody,
  rowEntriesOf,
  rowTraits,
} from "./item-row.ts";
import { gradeOf, isAreaFire, launcherOf } from "./launcher.ts";
import {
  type Context,
  type DraftType,
  isPrintedAs,
  type Reading,
} from "./record.ts";
import { enumOf, isBlank, numberOf, unlessEmpty } from "./tokens.ts";

const PLAIN = ["Type", "Level", "Price", "Bulk"];
const extrasOf = ({ values }: Version): string[] =>
  [...values.keys()].filter((label) => !PLAIN.includes(label));

/** `blocks` without the lines of the grades, when they say nothing that the variants don't hold. */
function withoutPlainLines(blocks: Block[]): Block[] {
  const lines = blocks.filter(isTypeLine);
  const versions = lines.map(({ text }) => versionOf(text!));
  const from = blocks.indexOf(lines[0]!);
  const isPlain = versions.every(
    (version) => extrasOf(version).length === 0 && !isBonus(version),
  );
  const isAll = blocks
    .slice(from)
    .every((block) => isTypeLine(block) || block.kind === "caption");
  if (!isPlain || (lines.length > 1 && !isAll)) return blocks;
  return blocks.map((block) =>
    isTypeLine(block) ? { ...block, kind: "caption" } : block,
  );
}

/** The entry, or one for each of its types when those are no grades. */
function typesOf(entry: CorpusEntry): CorpusEntry[] {
  const types = typesIn(entry);
  if (types.length === 0)
    return entry.blocks.some(isTypeLine)
      ? [{ ...entry, blocks: withoutPlainLines(entry.blocks) }]
      : [entry];
  return types.map(({ type, name, blocks }) => ({
    ...entry,
    id: `${entry.id}:${entitySlug(type)}`,
    name,
    level: undefined,
    blocks: withoutPlainLines(blocks),
  }));
}

function select(entries: CorpusEntry[]): CorpusEntry[][] {
  const items = entries.filter((entry) => isPrintedAs(entry, "item"));
  const own = items
    // What a precious material makes of other items is a choice for them, not an item.
    .filter(
      (entry) =>
        !headingsOf(entry).some((heading) =>
          /^precious .*(?:ammunition|weapons)/i.test(heading),
        ),
    )
    .flatMap(typesOf);
  const taken = new Set([...items, ...own].map(({ name }) => entitySlug(name)));
  return [...own, ...rowEntriesOf(entries, taken)].map((entry) => [entry]);
}

function bulkOf(
  text: string | undefined,
  what: string,
  todo: string[],
): Record<string, unknown> {
  if (text === undefined) return {};
  if (isBlank(text)) return { bulk: { kind: "BULK_KIND_NEGLIGIBLE" } };
  if (text === "L") return { bulk: { kind: "BULK_KIND_LIGHT" } };
  if (/^\d+$/.test(text))
    return { bulk: { kind: "BULK_KIND_VALUE", value: Number(text) } };
  todo.push(what);
  return {};
}

function priceOf(
  text: string | undefined,
  what: string,
  todo: string[],
): Record<string, unknown> {
  if (text === undefined || isBlank(text)) return {};
  if (/^[\d,]+(?: credits?)?$/.test(text))
    return { price: { credits: numberOf(text) } };
  todo.push(what);
  return {};
}

const HOSTS: Readonly<Record<string, string>> = {
  armor: "ITEM_KIND_ARMOR",
  weapon: "ITEM_KIND_WEAPON",
};

/** The kind of slot that a usage names, and the items that have it. */
function slotOf(
  usage: string,
  name: string,
  todo: string[],
): Record<string, unknown> {
  const [, rest, group] =
    /^installed (?:in|on) (.*?)(?: \((.+)\))?$/.exec(usage) ?? [];
  if (rest !== undefined) {
    const words = rest.split(/\W+/);
    const kinds = Object.keys(HOSTS).filter(
      (word) => words.includes(word) || words.includes(`${word}s`),
    );
    if (kinds.length !== 1 || !/^(?:an? )?(?:armor|weapon)$/.test(rest))
      todo.push("install host: more than the kind of item");
    return {
      installsInto: ["SLOT_KIND_UPGRADE"],
      ...(kinds.length > 0 && {
        installHost: [{ kinds: kinds.map((word) => HOSTS[word]) }],
      }),
      ...(group && { exclusiveGroups: [group] }),
    };
  }
  if (!/^added to .*\bsolar\b/.test(usage)) return {};
  todo.push("install host");
  // Rules: Starfinder Player Core › Equipment › Weapon Upgrades › Weapon Upgrades › Solarian Crystals
  const kind = /potency/i.test(name)
    ? "POTENCY"
    : /striking/i.test(name)
      ? "STRIKING"
      : "ORBITAL";
  return { installsInto: [`SLOT_KIND_${kind}_CRYSTAL`] };
}

function usageOf(
  { fields, entry }: Reading,
  todo: string[],
): Record<string, unknown> {
  const usage = fields.get("Usage")?.text;
  if (usage === undefined) return {};
  const hands = /\bheld in (\d) hands?\b/.exec(usage)?.[1];
  if (hands === undefined && /\bheld\b/.test(usage)) todo.push("hands");
  return {
    ...(hands && { hands: Number(hands) }),
    usage,
    ...slotOf(usage, entry.name, todo),
  };
}

/** The grades that a table lists as rows, read like the lines of an entry. */
const versionsOfRows = (entry: CorpusEntry): Version[] =>
  columnsOf(entry).map((columns, i) => ({
    name: "",
    grade: readName(entry.blocks[0]!.cells![i + 1]![0]!).grade,
    values: new Map(
      ["Level", "Price", "Bulk"]
        .filter((label) => entry.blocks[0]!.cells![0]!.includes(label))
        .map((label) => [label, columns(label) ?? "—"]),
    ),
  }));

const levelOf = ({ values }: Version): number | undefined =>
  numberOf(values.get("Level") ?? "");

/** Whether no level can be read where the book doesn't print a dash for it. */
const lacksLevel = (version: Version | undefined): boolean =>
  version === undefined ||
  (levelOf(version) === undefined &&
    !isBlank(version.values.get("Level") ?? "?"));

/** Rules: Starfinder Player Core › Equipment › Augmentations › Implantation › Implant Limit */
const IS_EXEMPT =
  /doesn[’']t count (?:toward|against) your (?:total )?implant limit/;

const isActivation = ({ text = "" }: Block): boolean =>
  /^Activate\b/.test(text);

/** The paragraphs of `blocks` that no field took. */
function leftOf(blocks: Block[], { fields }: Reading): Block[] {
  const read = new Set([...fields.values()].map(({ id }) => id));
  return blocks.filter(
    (block) =>
      !["heading", "trait-line", "caption"].includes(block.kind) &&
      !isTypeLine(block) &&
      !isActivation(block) &&
      !read.has(block.id),
  );
}

const LAUNCHER_FIELDS = {
  category: "weapon category",
  reload: "reload",
  range: "range",
  magazine: "magazine",
};

/** A launcher's own statistics, and by the line of each grade what it makes of them. */
function launcherParts(
  shared: Block[],
  parts: Part[],
  main: Reading,
  todo: string[],
) {
  const base = launcherOf(shared, main.traits);
  if (base === undefined) return undefined;
  const grades = parts.map(({ version, blocks }) => {
    const grade = gradeOf(
      leftOf(blocks, main)
        .map(({ text }) => text)
        .join(" "),
    );
    return {
      version,
      weapon: { ...base, ...grade.stats },
      isRead: grade.isRead,
      ...(grade.tracking && {
        // The traits of a grade take the place of the item's.
        traits: [
          ...main.traits.map((name) => ({ name })),
          { name: "tracking", value: grade.tracking },
        ],
      }),
    };
  });
  for (const [field, what] of Object.entries(LAUNCHER_FIELDS)) {
    const lacking = grades.filter(({ weapon }) => !(field in weapon));
    const isWhole = lacking.length === grades.length;
    if (isWhole && !(field in base)) todo.push(what);
    else if (!isWhole && lacking.length > 0)
      todo.push(
        `${what}: ${lacking.map(({ version }) => version.grade ?? version.name).join(", ")}`,
      );
  }
  return { base, grades };
}

function body(main: Reading, context: Context): Record<string, unknown> {
  const { entry, fields, traits, markdown } = main;
  const { todo } = context;
  const isRow = isRowEntry(entry);
  const { shared, parts } = partsOf(
    isRow ? entry.blocks.slice(1) : entry.blocks,
  );
  const versions = isRow
    ? versionsOfRows(entry)
    : parts.map(({ version }) => version);
  const sorted = versions.toSorted(
    (a, b) => (levelOf(a) ?? 0) - (levelOf(b) ?? 0),
  );
  const lowest = sorted[0];
  const heading = Number.parseInt(entry.level ?? "", 10);
  const level = Number.isNaN(heading) ? lowest && levelOf(lowest) : heading;
  if (!isRow && lowest && level !== levelOf(lowest))
    todo.push("level: the heading and the lowest grade differ");
  const labelled = (label: string) =>
    fields.get(label)?.text ?? lowest?.values.get(label);
  // A Bulk of the lowest grade has its line below.
  const isShared = fields.has("Bulk") || lowest?.grade === undefined;
  const { bulk } = bulkOf(labelled("Bulk"), "bulk", isShared ? todo : []);
  const held = isRow ? rowBody(entry, context) : usageOf(main, todo);
  const launcher = launcherParts(shared, parts, main, todo);
  const launcherAt = (version: Version | undefined) =>
    launcher?.grades.find((of) => of.version === version);
  const weapon = launcherAt(lowest)?.weapon ?? launcher?.base;
  const graded = isRow && !hasGrades(entry) ? [] : sorted;
  const variants = graded.flatMap((version) => {
    const { grade, values } = version;
    if (grade === undefined) return [];
    const own = bulkOf(values.get("Bulk"), `bulk: ${grade}`, todo).bulk;
    if (lacksLevel(version)) todo.push(`level: ${grade}`);
    if (!values.has("Price")) todo.push(`price: ${grade}`);
    const launching = launcherAt(version);
    return {
      grade: enumOf("ITEM_GRADE", grade),
      ...unlessEmpty("level", levelOf(version)),
      ...priceOf(values.get("Price"), `price: ${grade}`, todo),
      ...(own !== undefined &&
        JSON.stringify(own) !== JSON.stringify(bulk) && { bulk: own }),
      ...(launching &&
        version !== lowest && {
          weapon: launching.weapon,
        }),
      ...(launching?.traits && { traits: launching.traits }),
    };
  });
  if (level === undefined && variants.length === 0 && lacksLevel(lowest))
    todo.push("level");
  const printedPrice = labelled("Price");
  if (printedPrice === undefined && lowest?.grade === undefined)
    todo.push("price");
  // The price of the lowest grade has its line above.
  const price = priceOf(printedPrice, "price", variants.length > 0 ? [] : todo);
  const isByGrade = ({ version, blocks }: Part): boolean =>
    (parts.length > 1 || version.grade !== undefined) &&
    leftOf(blocks, main).length > 0;
  const extras = [
    ...new Set(versions.flatMap(extrasOf)),
    ...(parts.some(
      (part) => isByGrade(part) && launcherAt(part.version)?.isRead !== true,
    )
      ? ["text"]
      : []),
  ];
  if (extras.length > 0) todo.push(`by grade: ${extras.join(", ")}`);
  const ungraded = versions.filter(({ grade }) => grade === undefined).length;
  if (versions.length > 1 && ungraded > 0)
    todo.push(`types without a grade: ${ungraded}`);
  if (traits.includes("grenade")) todo.push("weapon statistics");
  for (const block of entry.blocks)
    if (isActivation(block) && !(launcher && isAreaFire(block)))
      todo.push(`by hand: ${block.id}`);
  const others = parts.filter((part) => !isByGrade(part));
  if (
    leftOf([...shared, ...others.flatMap(({ blocks }) => blocks)], main)
      .length > 0
  )
    todo.push("text: flavor or mechanics");
  return {
    ...unlessEmpty("level", level),
    ...price,
    ...(bulk !== undefined && { bulk }),
    ...held,
    ...(weapon && { weapon }),
    ...(entry.type === "AUGMENTATION" && {
      augmentation: true,
      ...(IS_EXEMPT.test(markdown) && { implantExemption: {} }),
    }),
    ...(variants.length > 0 && { variants }),
  };
}

export const ITEM: DraftType = {
  name: "item",
  field: "item",
  labels: { Price: "field", Usage: "field", Bulk: "field", Activate: "text" },
  select,
  body,
  beside: ({ entry }) => {
    const traits = isRowEntry(entry) ? rowTraits(entry) : [];
    return traits.length === 0 ? {} : { traits };
  },
};
