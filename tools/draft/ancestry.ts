// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf, isBoxed } from "../corpus-text.ts";
import { endsAbilities, isBelow } from "../entity-text.ts";
import type { Block } from "../extract/types.ts";
import { type Context, type DraftType, fail, type Reading } from "./record.ts";
import {
  attributeOf,
  constant,
  enumOf,
  idOf,
  listOf,
  passive,
  unlessEmpty,
} from "./tokens.ts";

const SIZE = "SIZE:";
/** What starts a line and has its value on it. */
const INLINE = [SIZE, "SPEED:", "HP"];
/** What has a line of its own, with its values on the lines below. */
const ABOVE = ["ATTRIBUTE BOOSTS", "ATTRIBUTE FLAW", "LANGUAGES", "TRAITS"];

type Line = Pick<Block, "id"> & { text: string };

const isSize = ({ text }: Block): boolean =>
  text?.startsWith(`${SIZE} `) ?? false;

/** `entry` without its statistics and the lore above them in its text; the body reads them from the blocks. */
const withoutStatistics = (entry: CorpusEntry): CorpusEntry => ({
  ...entry,
  blocks: entry.blocks.map((block) =>
    block.kind === "rules" ? { ...block, kind: "caption" } : block,
  ),
});

/** The lines of the statistics by their label, and a TODO for each line above them. */
function linesOf({ entry }: Reading, todo: string[]): Map<string, Line[]> {
  const lines = entry.blocks.filter(({ kind }) => kind === "caption");
  const start = lines.findIndex(isSize);
  if (start === -1) fail(entry, "no statistics");
  for (const { id } of lines.slice(0, start)) todo.push(`left out: ${id}`);
  const byLabel = new Map<string, Line[]>();
  let label = "";
  for (const { id, text = "" } of lines.slice(start)) {
    const inline = INLINE.find((of) => text.startsWith(`${of} `));
    label = inline ?? (ABOVE.includes(text) ? text : label);
    const values = byLabel.get(label) ?? [];
    byLabel.set(label, values);
    if (inline !== undefined)
      values.push({ id, text: text.slice(inline.length).trim() });
    else if (text !== label) values.push({ id, text });
  }
  return byLabel;
}

/** What `read` makes of the lines, and a TODO for each line that it can't read or that `most` leaves over. */
function valuesOf<T>(
  lines: Line[] | undefined,
  read: (text: string) => T | undefined,
  todo: string[],
  most = Infinity,
): T[] {
  return (lines ?? []).flatMap(({ id, text }, i) => {
    const value = i < most ? read(text) : undefined;
    if (value === undefined) todo.push(`by hand: ${id}`);
    return value === undefined ? [] : [value];
  });
}

const SIZES = ["TINY", "SMALL", "MEDIUM", "LARGE", "HUGE", "GARGANTUAN"];

const LINES = new WeakMap<Reading, Map<string, Line[]>>();

function body(
  main: Reading,
  { all, entries, todo }: Context,
): Record<string, unknown> {
  const lines = linesOf(main, todo);
  LINES.set(main, lines);
  const [size] = valuesOf(
    lines.get(SIZE),
    (text) => (SIZES.includes(text) ? enumOf("SIZE", text) : undefined),
    todo,
    1,
  );
  const hp = valuesOf(
    lines.get("HP"),
    (text) => (/^\d+$/.test(text) ? Number(text) : undefined),
    todo,
    1,
  );
  if (!lines.has("HP")) todo.push("hit points");
  const own = main.entry.name.toLowerCase();
  if (!main.traits.includes(own)) todo.push("trait of its feats");
  for (const { entry } of all.slice(1)) todo.push(`ability: ${entry.id}`);
  const headings = headingsOf(main.entry);
  if (!entries.some((e) => isBelow(e, headings) && endsAbilities(e)))
    todo.push('abilities: no "You Might" heading');
  return {
    ...unlessEmpty("hp", hp[0]),
    ...unlessEmpty("size", size),
    ...(main.traits.includes(own) ? { featTraits: [own] } : {}),
  };
}

/** Rules: Starfinder Player Core › Ancestries & Backgrounds › Ancestry Entries › Speed */
function speedsOf(lines: Line[] | undefined, todo: string[]) {
  return (lines ?? []).flatMap(({ id, text }) => {
    const speeds = text
      .split("; ")
      .map((part) => /^(?:([A-Z]+) )?(\d+) FEET( \(.+\))?$/.exec(part));
    if (speeds.some((speed) => speed === null || speed[3] !== undefined))
      todo.push(`by hand: ${id}`);
    return speeds.flatMap((speed) => {
      if (speed === null) return [];
      const movement = speed[1]?.toLowerCase();
      return passive(movement === undefined ? "speed" : `${movement}-speed`, {
        setSpeed: {
          movementId: idOf("movement", movement ?? "land"),
          value: constant(Number(speed[2])),
        },
      });
    });
  });
}

function boostsOf(lines: Map<string, Line[]>, todo: string[]) {
  const printed = lines.get("ATTRIBUTE BOOSTS");
  if (printed === undefined) return [];
  const boosts = valuesOf(
    printed,
    (text) => {
      if (text === "Free") return 1;
      return text === "Two free attribute boosts" ? 2 : attributeOf(text);
    },
    todo,
  );
  const free = boosts.filter((boost) => typeof boost === "number");
  const flaws = valuesOf(lines.get("ATTRIBUTE FLAW"), attributeOf, todo);
  return [
    passive("boosts", {
      attributeBoosts: {
        ...unlessEmpty(
          "fixed",
          boosts.filter((boost) => typeof boost === "string"),
        ),
        ...unlessEmpty(
          "freeCount",
          free.length === 0
            ? undefined
            : free.reduce((sum, count) => sum + count, 0),
        ),
        ...unlessEmpty("flaws", flaws),
      },
    }),
  ];
}

/** Rules: Starfinder Player Core › Ancestries & Backgrounds › Ancestry Entries › Languages */
function choiceCount(more: number): Record<string, unknown> {
  const intelligence = {
    op: {
      operator: "OPERATOR_MAX",
      args: [
        constant(0),
        {
          ref: {
            kind: "REF_KIND_ATTRIBUTE_MODIFIER",
            attribute: "ATTRIBUTE_INTELLIGENCE",
          },
        },
      ],
    },
  };
  return more === 0
    ? intelligence
    : {
        op: { operator: "OPERATOR_ADD", args: [constant(more), intelligence] },
      };
}

const MORE_LANGUAGES =
  /^Additional languages equal to (?:(\d+) \+ )?your Intelligence modifier \(if it[’']s positive\)\./;

function languagesOf(lines: Line[] | undefined, todo: string[]) {
  if (lines === undefined) return [];
  const languages = valuesOf(
    lines,
    (text) => {
      const more = MORE_LANGUAGES.exec(text);
      if (more !== null) return { choiceCount: choiceCount(+(more[1] ?? 0)) };
      const names = listOf(text);
      return names.every((name) => /^\p{Lu}\S*$/u.test(name))
        ? { fixed: names.map((name) => idOf("language", name)) }
        : undefined;
    },
    todo,
  );
  return [
    passive("languages", { grantLanguage: Object.assign({}, ...languages) }),
  ];
}

export const ANCESTRY: DraftType = {
  name: "ancestry",
  field: "ancestry",
  labels: {},
  select: (entries) =>
    entries
      .filter(
        (entry) =>
          entry.type === undefined &&
          !isBoxed(entry) &&
          entries.some(
            (other) =>
              other.name === `${entry.name} Heritages` &&
              isBelow(other, headingsOf(entry)),
          ),
      )
      .map((entry) => [withoutStatistics(entry)]),
  body,
  beside: (main, { todo }) => {
    const lines = LINES.get(main)!;
    if (!lines.has("SPEED:")) todo.push("speed");
    if (!lines.has("ATTRIBUTE BOOSTS")) todo.push("attribute boosts");
    if (!lines.has("LANGUAGES")) todo.push("languages");
    return {
      effects: [
        ...speedsOf(lines.get("SPEED:"), todo),
        ...boostsOf(lines, todo),
        ...languagesOf(lines.get("LANGUAGES"), todo),
      ],
    };
  },
};
