// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf, isBoxed } from "../corpus-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { startsWith } from "../extract/entries.ts";
import type { Block } from "../extract/types.ts";
import { type DraftType, iconsOf, withOwnAction } from "./record.ts";

const LIST = "Class Features";

/** Headings below the features that name no feature. Feats, the class table and spell slots are further ones. */
const NO_FEATURE =
  /^(?:Ancestry and Background|Attribute Boosts|Initial Proficiencies|Key Terms|Skill Increases)$|(?: Feats| Advancement| Spells per Day)$/i;

/** A line that only a subclass prints; the book prints some of them beside the features. */
const SUBCLASS = /^Leadership Skill /;

/** The path of the class that `entry` stands in: the headings above a list of features. */
function classPath(
  entry: CorpusEntry,
  entries: CorpusEntry[],
): string[] | undefined {
  const path = headingsOf(entry);
  for (const other of entries) {
    const of = headingsOf(other);
    const above = of.slice(0, Math.max(of.indexOf(LIST), 0));
    if (
      above.length > 0 &&
      above.at(-1) !== "Reading Class Entries" &&
      startsWith(path, above)
    )
      return above;
  }
  return undefined;
}

export const isAction = ({ blocks }: CorpusEntry): boolean =>
  blocks.some(({ kind }) => kind === "trait-line");

/** The features and printed actions of the classes, an action of its feature's name with the feature. */
function select(entries: CorpusEntry[]): CorpusEntry[][] {
  const features = entries.filter((entry) => {
    if (entry.type !== undefined || isBoxed(entry)) return false;
    const above = classPath(entry, entries);
    if (above === undefined) return false;
    const below = headingsOf(entry).slice(above.length);
    if (below.some((heading) => NO_FEATURE.test(heading))) return false;
    return (
      isAction(entry) ||
      (below.length === 2 &&
        below[0] === LIST &&
        !entry.blocks.some(({ text = "" }) => SUBCLASS.test(text)))
    );
  });
  const groups = features.map((entry) => withOwnAction(entry, entries));
  const merged = new Set(groups.flatMap((group) => group.slice(1)));
  return groups.filter(([entry]) => !merged.has(entry!));
}

/** A named benefit, which a subclass lists; one below an action can be of the subclass around it. */
const BENEFIT = /^\p{Lu}[^.:]{1,40}: /u;

/** The blocks of a printed action that can be of the subclass around it. */
export const benefitsIn = ({ blocks }: CorpusEntry): Block[] =>
  blocks.filter(
    ({ kind, text = "" }) => kind === "rules" && BENEFIT.test(text),
  );

/** The printed level; an action has that of the feature that prints it. */
function levelOf(
  entry: CorpusEntry,
  entries: CorpusEntry[],
): string | undefined {
  const path = headingsOf(entry);
  return entries.findLast(
    (other) => other.level !== undefined && startsWith(path, headingsOf(other)),
  )?.level;
}

export const FEATURE: DraftType = {
  name: "class-feature",
  field: "classFeature",
  labels: {
    Frequency: "text",
    Trigger: "text",
    Requirements: "text",
    Cost: "text",
  },
  select,
  owner: (entry, entries) => classPath(entry, entries)?.at(-1),
  body: ({ entry }, { all, entries, drafted, todo }) => {
    for (const { actions } of all)
      if (actions.length > 0) todo.push(`actions: ${iconsOf(actions)}`);
    const level = levelOf(entry, entries);
    if (level === undefined) todo.push(`level 1 assumed: ${entry.id}`);
    for (const { entry: action } of all.filter((of) => isAction(of.entry)))
      for (const { id } of benefitsIn(action))
        todo.push(`of the subclass around it? ${id}`);
    const path = headingsOf(entry);
    for (const other of entries)
      if (
        other.type === undefined &&
        startsWith(headingsOf(other), path) &&
        !drafted.has(other)
      )
        todo.push(`not drafted: ${other.id}`);
    return {
      classId: `class.${entitySlug(classPath(entry, entries)!.at(-1)!)}`,
      level: Number(level ?? 1),
    };
  },
};
