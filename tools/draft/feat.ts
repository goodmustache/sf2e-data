// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf } from "../corpus-text.ts";
import {
  actionCostOf,
  type DraftType,
  fail,
  isPrintedAs,
  labelled,
  type Reading,
  withOwnAction,
} from "./record.ts";

const REPEATABLE =
  /\bYou can (?:take|select) this feat (?:multiple times|more than once|(?:up to )?(twice|a second time(?: as\b)?|\w+ times|the number of\b))/i;

/** The printed limits that give a number. */
const LIMITS = new Map([
  ["twice", 2],
  ["a second time", 2],
  ["two times", 2],
  ["three times", 3],
  ["four times", 4],
  ["five times", 5],
  ["six times", 6],
  ["seven times", 7],
  ["eight times", 8],
  ["nine times", 9],
  ["ten times", 10],
]);

/** `{ repeatable }` with the printed limit as `maxTimes`, or a line in `todo` for a limit it can't read. */
function repeatableOf(
  text: string,
  todo: string[],
): { repeatable?: true; maxTimes?: number } {
  const match = REPEATABLE.exec(text);
  if (match === null) return {};
  const limit = match[1];
  if (limit === undefined) return { repeatable: true };
  const maxTimes = LIMITS.get(limit.toLowerCase());
  if (maxTimes !== undefined) return { repeatable: true, maxTimes };
  todo.push("maxTimes: a printed limit");
  return { repeatable: true };
}

/** A feat has its category in its traits or in the chapter that prints it. */
function categoryOf({ entry, traits }: Reading): string {
  if (traits.includes("general"))
    return traits.includes("skill") ? "SKILL" : "GENERAL";
  const path = headingsOf(entry);
  if (traits.includes("archetype") || path.includes("Archetypes"))
    return "ARCHETYPE";
  if (path.some((heading) => /\bAncestr(?:y|ies)\b/.test(heading)))
    return "ANCESTRY";
  if (path.some((heading) => /\bClasses$/.test(heading))) return "CLASS";
  return fail(entry, "no feat category");
}

/** The archetype, or the class or ancestry above the headed list of its feats. */
function ownerOf(entry: CorpusEntry): string | undefined {
  const path = headingsOf(entry);
  const archetypes = path.indexOf("Archetypes");
  if (archetypes >= 0) return path[archetypes + 1];
  const list = path.findIndex((heading) => /\bFeats$/.test(heading));
  return path[list - 1];
}

export const FEAT: DraftType = {
  name: "feat",
  field: "feat",
  labels: {
    Prerequisites: "field",
    Frequency: "field",
    Trigger: "field",
    Requirements: "field",
    Access: "text",
    Cost: "text",
    Target: "text",
  },
  select: (entries) =>
    entries
      .filter((entry) => isPrintedAs(entry, "feat"))
      .map((entry) => withOwnAction(entry, entries)),
  owner: ownerOf,
  body: (feat, context) => ({
    level: Number(feat.entry.level),
    category: `FEAT_CATEGORY_${categoryOf(feat)}`,
    ...actionCostOf(context),
    ...labelled(context, "prerequisitesText", "Prerequisites"),
    ...labelled(context, "frequency", "Frequency"),
    ...labelled(context, "trigger", "Trigger"),
    ...labelled(context, "requirements", "Requirements"),
    ...repeatableOf(feat.markdown, context.todo),
  }),
};
