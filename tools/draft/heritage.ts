// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf, isBoxed } from "../corpus-text.ts";
import { type DraftType } from "./record.ts";
import { idOf } from "./tokens.ts";

/** The ancestry whose section of heritages `entry` stands in. */
function ancestryOf(entry: CorpusEntry): string | undefined {
  const [ancestry, section] = headingsOf(entry).slice(-3, -1);
  return section !== undefined && section === `${ancestry} Heritages`
    ? ancestry
    : undefined;
}

/** How a versatile heritage names the trait of the ancestry feats that it opens. */
const FEATS = /\bYou can choose from ([\p{L}-]+) feats and feats from your/u;

export const HERITAGE: DraftType = {
  name: "heritage",
  field: "heritage",
  labels: {},
  select: (entries) =>
    entries
      .filter(
        (entry) =>
          entry.type === undefined &&
          !isBoxed(entry) &&
          (entry.name.endsWith(" (Heritage)") ||
            ancestryOf(entry) !== undefined),
      )
      .map((entry) => [entry]),
  body: ({ entry, markdown }, { todo }) => {
    const ancestry = ancestryOf(entry);
    if (ancestry !== undefined)
      return { ancestryId: idOf("ancestry", ancestry) };
    const trait = FEATS.exec(markdown)?.[1];
    if (trait === undefined) todo.push("feat traits");
    return trait === undefined ? {} : { featTraits: [trait.toLowerCase()] };
  },
};
