// SPDX-License-Identifier: Apache-2.0
import { actsIn, clericSpellsIn } from "../entity-text.ts";
import { type CorpusEntry, headingsOf, isBoxed } from "../corpus-text.ts";
import type { Block } from "../extract/types.ts";
import { type DraftType, fail, type Reading, textBlock } from "./record.ts";
import { attributesOf, enumOf, idOf, listOf, unlessEmpty } from "./tokens.ts";

const LABELS = [
  "Areas of Concern",
  "Edicts",
  "Anathema",
  "Divine Attribute",
  "Divine Sanctification",
  "Divine Skill",
  "Cleric Spells",
];

const labelOf = ({ kind, text }: Block): string | undefined =>
  kind === "rules" || kind === "caption"
    ? LABELS.find((label) => text?.startsWith(`${label} `))
    : undefined;

/** The lines that no field of a deity holds. */
const BENEFITS = /^(?:Divine Font|Domains|Favored Weapon) /;
const BENEFITS_HEADING = "DEVOTEE BENEFITS";
const WEAPON = "Favored Weapon ";

/**
 * `entry` with only the blocks that `isText` in its text; the body reads the others from the blocks.
 * The mark of a footnote after a favored weapon is no text of the deity.
 */
const withText = (
  entry: CorpusEntry,
  isText: (block: Block) => boolean,
): CorpusEntry => ({
  ...entry,
  blocks: entry.blocks.map((block) => {
    if (block.kind !== "rules") return block;
    if (!isText(block)) return { ...block, kind: "caption" };
    return block.text?.startsWith(WEAPON)
      ? { ...block, text: block.text.replaceAll("*", "") }
      : block;
  }),
});

/** A TODO for each favored weapon that the book marks with an asterisk, with the box of "Deities" that explains it. */
function footnotesOf(id: string, entries: CorpusEntry[]): string[] {
  const line = entries
    .find((entry) => entry.id === id)
    ?.blocks.find(({ text }) => text?.startsWith(WEAPON));
  const footnote = entries
    .filter((entry) => headingsOf(entry).at(-2) === "Deities")
    .flatMap(({ blocks }) => blocks)
    .find(({ text }) => text?.includes("(*)"));
  return (line?.text ?? "")
    .split(" or ")
    .flatMap((weapon, i) =>
      weapon.endsWith("*")
        ? [
            `asterisk: favored weapon ${i + 1}, ${footnote ? `explained in ${footnote.id}` : "footnote not found"}`,
          ]
        : [],
    );
}

/** What `read` makes of the line of `label`, or a TODO. */
type Read = <T>(
  label: string,
  read: (value: string, page: string) => T | undefined,
) => T | undefined;

function readerOf({ entry }: Reading, todo: string[]): Read {
  const lines = new Map<string, Block>();
  for (const block of entry.blocks) {
    const label = labelOf(block);
    if (label === undefined) continue;
    if (lines.has(label)) fail(entry, `${label} printed twice`);
    lines.set(label, block);
  }
  return (label, read) => {
    const line = lines.get(label);
    if (line === undefined) {
      todo.push(`not printed: ${label.toLowerCase()}`);
      return undefined;
    }
    const value = line.text!.slice(label.length).trim();
    const result = read(value, line.page ?? "");
    if (result === undefined) todo.push(`by hand: ${line.id}`);
    return result;
  };
}

const actsOf = (text: string, page: string): Record<string, unknown>[] =>
  actsIn(text).map((act) => textBlock({ text: act, page }));

const conduct = (read: Read): Record<string, unknown> => ({
  ...unlessEmpty("edicts", read("Edicts", actsOf)),
  ...unlessEmpty("anathema", read("Anathema", actsOf)),
});

/** Rules: Starfinder Player Core › Introduction › Religion › Deities › Sanctification */
const SANCTIFICATIONS: Readonly<Record<string, string>> = {
  none: "NONE",
  "can choose holy": "CAN_HOLY",
  "can choose unholy": "CAN_UNHOLY",
  "can choose holy or unholy": "CAN_EITHER",
  "must choose holy": "MUST_HOLY",
  "must choose unholy": "MUST_UNHOLY",
};

function sanctificationOf(text: string): string | undefined {
  const value = SANCTIFICATIONS[text];
  return value && enumOf("SANCTIFICATION", value);
}

/** Rules: Starfinder Player Core › Introduction › Religion › Deities */
function twoAttributes(text: string): string[] | undefined {
  const attributes = attributesOf(text);
  return attributes?.length === 2 ? attributes : undefined;
}

const spellsOf = (
  text: string,
  page: string,
): Record<string, unknown>[] | undefined =>
  clericSpellsIn(text)?.map(({ rank, name, note }) => ({
    spellId: idOf("spell", name),
    rank,
    ...(note === undefined ? {} : { note: textBlock({ text: note, page }) }),
  }));

/** The entries of "Deities" that print edicts, before or after the heading of the philosophies. */
function select(entries: CorpusEntry[], wantsDeities: boolean) {
  const heading = entries.findIndex(
    ({ name }) => name === "Faiths and Philosophies",
  );
  const end = heading === -1 ? entries.length : heading;
  return (wantsDeities ? entries.slice(0, end) : entries.slice(end))
    .filter(
      (entry) =>
        entry.type === undefined &&
        headingsOf(entry).at(-2) === "Deities" &&
        !isBoxed(entry) &&
        entry.blocks.some((block) => labelOf(block) === "Edicts"),
    )
    .map((entry) => [
      withText(entry, (block) =>
        wantsDeities
          ? BENEFITS.test(block.text ?? "")
          : labelOf(block) === undefined,
      ),
    ]);
}

export const DEITY: DraftType = {
  name: "deity",
  field: "deity",
  labels: { "Divine Font": "text", Domains: "text", "Favored Weapon": "text" },
  select: (entries) => select(entries, true),
  body: (main, { entries, todo }) => {
    todo.push(...footnotesOf(main.entry.id, entries));
    for (const block of main.entry.blocks)
      if (
        block.kind === "caption" &&
        labelOf(block) === undefined &&
        block.text !== BENEFITS_HEADING
      )
        todo.push(`left out: ${block.id}`);
    const read = readerOf(main, todo);
    return {
      ...conduct(read),
      ...unlessEmpty(
        "divineAttributes",
        read("Divine Attribute", twoAttributes),
      ),
      ...unlessEmpty(
        "sanctification",
        read("Divine Sanctification", sanctificationOf),
      ),
      ...unlessEmpty(
        "divineSkillIds",
        read("Divine Skill", (text) =>
          listOf(text).map((name) => idOf("skill", name)),
        ),
      ),
      ...unlessEmpty("spells", read("Cleric Spells", spellsOf)),
    };
  },
};

export const PHILOSOPHY: DraftType = {
  name: "philosophy",
  field: "philosophy",
  labels: {},
  select: (entries) => select(entries, false),
  body: (main, { todo }) => {
    if (main.markdown !== "") todo.push("text: flavor or mechanics");
    return conduct(readerOf(main, todo));
  },
};
