// SPDX-License-Identifier: Apache-2.0
// A made-up book for the text check's tests.
import { type CorpusEntry, entriesOf } from "../../corpus-text.ts";
import type { Block } from "../../extract/types.ts";
import type { Entity, StoredBlock } from "../../text-check/compare.ts";
import { block } from "../extract/helpers-corpus.ts";

export type Line = Partial<Block> & { text?: string };

/** The blocks of one entry: a heading and `lines`, all on `page` unless a line says otherwise. */
export function entryBlocks(
  id: string,
  name: string,
  type: string | undefined,
  page: string,
  lines: (string | Line)[],
): Block[] {
  const all: Line[] = [
    { kind: "heading", text: name.toUpperCase() },
    ...lines.map((l) => (typeof l === "string" ? { text: l } : l)),
  ];
  return all.map((line, i) =>
    block({
      id: `${id}#${i}`,
      entry: id,
      kind: "rules",
      headings: ["Chapter", name],
      page,
      ...(type === undefined ? {} : { entryType: type }),
      ...line,
    }),
  );
}

const trait = (section: string, page: string, texts: string[]): Block[] =>
  texts.map((text, i) =>
    block({
      id: `tb/${section}#rules-${i}`,
      entry: `tb/${section}`,
      kind: "rules",
      headings: ["Equipment", `${section} Traits`],
      page,
      text,
    }),
  );

export const BLOCKS: Block[] = [
  ...entryBlocks("tb/hum", "Loud Hum", "FEAT", "7", [
    { kind: "trait-line", text: "SONIC" },
    "Prerequisites trained in Humming, Wisdom +2",
    "Your people love to hum. They do it all day long.",
    "You hum at one foe within 30 feet. The foe is dazed until your next turn.",
    {
      text: "If the foe hums too, it isn’t dazed. It gains “verve” instead.",
      page: "8",
    },
  ]),
  ...entryBlocks("tb/whisper", "Soft Whisper", "FEAT", "8", [
    "You whisper to a friend. The friend gains a +1 circumstance bonus to Humming.",
  ]),
  ...entryBlocks("tb/lamp", "Lamp Hymn", "SPELL", "9", [
    "Traditions arcane, primal",
    "Every lamp in the area goes out.",
  ]),
  ...entryBlocks("tb/dodge", "Hymn Dodge", "FEAT", "10", [
    "Quick Verse [reaction] (sonic) Frequency once per day; Trigger A foe hums at you; Effect You step 5 feet. The foe is dazed.",
    "Pick one of these.",
    "• Alto",
    "• Bass • Tenor",
  ]),
  ...entryBlocks("tb/kit", "Choir Kit", undefined, "11", [
    "Pick a robe from the table.",
    {
      kind: "table",
      cells: [
        ["ROBES"],
        ["Robe", "Bulk", "Price"],
        ["Plain", "1", ""],
        ["Bright", "L", "20"],
        ["Heavy | lined", "2", "35"],
      ],
    },
  ]),
  ...entryBlocks("tb/moth", "Hymn Moth", "CREATURE", "12", [
    { kind: "trait-line", text: "TINY INSECT" },
    { kind: "stat-block", text: "Perception +4; darkvision" },
    { kind: "stat-block", text: "Speed 5 feet, fly 30 feet" },
    "The moth follows your hum.",
  ]),
  ...entryBlocks("tb/dazed", "Dazed (Con)", undefined, "13", [
    "You can’t think. You lose your next action.",
  ]),
  ...trait("Weapon", "20", [
    "Echo: A weapon with this trait hits twice. Its second hit deals half damage.",
  ]),
  ...trait("Armor", "30", [
    "Echo: Armor with this trait repeats your words. You take a -1 penalty to hide.",
  ]),
];

export const ENTRIES: CorpusEntry[] = entriesOf(BLOCKS);

export const ERRATA: CorpusEntry[] = entriesOf(
  [
    ["heading", "Test Book Errata"],
    [
      "errata-item",
      'Loud Hum (page 7): change "within 30 feet" to "within 60 feet" and add "A deaf foe is immune."',
    ],
    [
      "errata-item",
      "On pages 9-11, a robe costs 25 credits and every candle goes out.",
    ],
    ["errata-item", "Soft Whisper now shouts."],
  ].map(([kind, text], i) =>
    block({
      id: `te/doc#${kind}-${i}`,
      entry: "te/doc",
      kind: kind as Block["kind"],
      headings: ["Test Book Errata"],
      page: null,
      text: text!,
    }),
  ),
);

export const stored = (
  markdown: string,
  page = "7",
  field = "text",
): StoredBlock => ({ path: field, field, markdown, page });

export const entity = (
  id: string,
  name: string,
  ...blocks: StoredBlock[]
): Entity => ({ id, name, blocks });

export const hum = (...blocks: StoredBlock[]): Entity =>
  entity("feat.loud-hum", "Loud Hum", ...blocks);
