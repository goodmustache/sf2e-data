// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf, isBoxed } from "../corpus-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { furtherEntries, isActionOrFeat } from "../entity-text.ts";
import type { Glyph } from "../extract/types.ts";
import {
  actionCostOf,
  type Context,
  type DraftType,
  labelled,
} from "./record.ts";
import { idOf, listOf, unlessEmpty } from "./tokens.ts";

/** Sections that print actions directly under their heading. */
const SECTIONS = [
  "Basic Actions",
  "Specialty Basic Actions",
  "Exploration Activities",
];

/** Actions that the book prints outside every section for them. */
const ON_THEIR_OWN = ["Refocus", "Invest an Item", "Reactive Strike"].map(
  entitySlug,
);

/** Rules: Starfinder Player Core › Skills › Skills */
const SKILL = /^(.+) \(\p{L}{3}\)$/u;

/** Rules: Starfinder Player Core › Skills › General Skill Actions */
const TRAINED = /\(Trained\)$|\bTrained Actions?$/;

/** An icon that the book prints as a word of the heading. */
const ICON = / *\[([a-z-]+)\]$/i;
const SAMPLE_TASKS = /^(?:Sample )?(.+) Tasks$/;

/**
 * Boxes and tables with a rule for an action that the draft can't find by the action's name in a box's heading, by the
 * end of their heading path. The corpus holds one of them as running text.
 *
 * Modelling choice: a list, since the text of a box also names actions that it has no rule for.
 */
const BOXES: Readonly<Record<string, readonly string[]>> = {
  "income-earned": ["earn-income"],
  "extra-preparation": ["earn-income"],
  "ending-or-interrupting-tasks": ["earn-income"],
  "magical-traditions-and-skills": ["identify-magic", "learn-a-spell"],
  "skipping-grades-in-crafting": ["craft"],
  "reactions-to-movement": ["reactive-strike"],
  "using-stealth-with-other-senses": ["hide", "sneak", "avoid-notice"],
  "changing-the-initiative-order": ["ready"],
  "downtime-mode/cost-of-living": ["subsist"],
  "strike-statistics": ["strike"],
};

const listedFor = (entry: CorpusEntry): readonly string[] => {
  const path = `/${headingsOf(entry).map(entitySlug).join("/")}`;
  return Object.entries(BOXES).flatMap(([end, actions]) =>
    path.endsWith(`/${end}`) ? actions : [],
  );
};

const slugOf = ({ name }: CorpusEntry): string =>
  entitySlug(name.replace(ICON, ""));

const isInSkills = (headings: string[]): boolean =>
  headings.includes("General Skill Actions") ||
  (headings[0] === "Skills" && headings[1] === "Skills");

const isAction = (entry: CorpusEntry): boolean => {
  if (entry.type !== undefined) return false;
  if (ON_THEIR_OWN.includes(slugOf(entry))) return true;
  const headings = headingsOf(entry);
  return (
    !isBoxed(entry) &&
    (entry.blocks[0]!.actions !== undefined || isActionOrFeat(entry)) &&
    (isInSkills(headings) || SECTIONS.includes(headings.at(-2) ?? ""))
  );
};

/** A boxed action as one of the running text, with its icon as the cost and its labelled lines as lines. */
function plainOf(entry: CorpusEntry): CorpusEntry {
  const icon = ICON.exec(entry.name)?.[1]?.toLowerCase() as Glyph | undefined;
  return {
    ...entry,
    name: entry.name.replace(ICON, ""),
    blocks: entry.blocks.map((block, i) => ({
      ...block,
      ...(block.kind === "sidebar" ? { kind: "rules" } : {}),
      ...(i === 0 && icon !== undefined ? { actions: [icon] } : {}),
    })),
  };
}

/** The entry of `actions` that `entry` has sample tasks for. Its heading can have the first words of the name only. */
function sampledIn(
  entry: CorpusEntry,
  actions: CorpusEntry[],
): CorpusEntry | undefined {
  const name = SAMPLE_TASKS.exec(entry.name)?.[1];
  if (name === undefined || !isInSkills(headingsOf(entry))) return undefined;
  const slug = entitySlug(name);
  return (
    actions.find((action) => slugOf(action) === slug) ??
    actions.find((action) => slugOf(action).startsWith(`${slug}-`))
  );
}

function select(entries: CorpusEntry[]): CorpusEntry[][] {
  const actions = entries.filter(isAction);
  const samples = Map.groupBy(entries, (entry) => sampledIn(entry, actions));
  return actions.map((entry) => {
    const further = furtherEntries("action", entry, entries);
    return [
      isBoxed(entry) ? plainOf(entry) : entry,
      ...(samples.get(entry) ?? []).filter((of) => !further.includes(of)),
    ];
  });
}

/** What the line "Skills" of the section around the action names; none for an action without one. */
function listedSkills(
  path: string[],
  entries: CorpusEntry[],
): string[] | undefined {
  const section = JSON.stringify(path.slice(0, -1));
  const line = entries
    .filter((entry) => JSON.stringify(headingsOf(entry)) === section)
    .flatMap(({ blocks }) => blocks)
    .map(({ text = "" }) => /^Skills:? (.+)$/.exec(text)?.[1])
    .find((skills) => skills !== undefined);
  return line === undefined ? undefined : listOf(line);
}

/**
 * The skill whose heading is the last one before the action, which needn't be above it: the book prints the actions of
 * a skill also beside its heading.
 */
function skillBefore(
  { id, blocks }: CorpusEntry,
  entries: CorpusEntry[],
): string | undefined {
  const [chapter, section] = blocks[0]!.headings;
  if (chapter !== "Skills" || section !== "Skills") return undefined;
  const at = entries.findIndex((entry) => entry.id === id);
  const heading = entries
    .slice(0, at)
    .findLast((entry) => SKILL.test(entry.name));
  return heading && SKILL.exec(heading.name)![1];
}

function skillIdsOf(entry: CorpusEntry, { entries, todo }: Context): string[] {
  const names =
    listedSkills(headingsOf(entry), entries) ??
    [skillBefore(entry, entries)].filter((name) => name !== undefined);
  if (names.at(-1) === "others") todo.push("skills: others");
  return names
    .filter((name) => name !== "others")
    .map((name) => idOf("skill", name));
}

const isBoxOrTable = (entry: CorpusEntry): boolean => {
  const kinds = entry.blocks
    .map(({ kind }) => kind)
    .filter((kind) => kind !== "heading");
  return (
    isBoxed(entry) ||
    (kinds.length > 0 && kinds.every((kind) => kind === "table"))
  );
};

/** Notes what the book prints about the action elsewhere, by the id of its first block. */
function noteElsewhere(
  action: CorpusEntry,
  { all, entries, todo }: Context,
): void {
  const slug = slugOf(action);
  const own = new Set(all.map(({ entry }) => entry.id));
  for (const entry of entries) {
    const { id, name, type, blocks } = entry;
    // A definition of a glossary has no heading of its own, and a heading alone has no text.
    if (
      type !== undefined ||
      own.has(id) ||
      headingsOf(entry).at(-1) !== name ||
      blocks.every(({ kind }) => kind === "heading")
    )
      continue;
    const of = slugOf(entry);
    if (of === slug) todo.push(`printed again: ${blocks[0]!.id}`);
    else if (
      listedFor(entry).includes(slug) ||
      (isBoxOrTable(entry) &&
        !isAction(entry) &&
        `-${of}-`.includes(`-${slug}-`))
    )
      todo.push(`box or table: ${blocks[0]!.id}`);
  }
}

export const ACTION: DraftType = {
  name: "action",
  field: "action",
  labels: {
    Prerequisites: "field",
    Trigger: "field",
    Requirements: "field",
    // The ranks that start the lines of sample tasks.
    Untrained: "text",
    Trained: "text",
    Expert: "text",
    Master: "text",
    Legendary: "text",
  },
  select,
  body: ({ entry, actions }, context) => {
    if (actions.length === 0) context.todo.push("no action icon");
    const skillIds = skillIdsOf(entry, context);
    noteElsewhere(entry, context);
    return {
      ...actionCostOf(context),
      ...unlessEmpty("skillIds", skillIds),
      ...(TRAINED.test(headingsOf(entry).at(-2) ?? "")
        ? { trainedOnly: true }
        : {}),
      ...labelled(context, "prerequisitesText", "Prerequisites"),
      ...labelled(context, "trigger", "Trigger"),
      ...labelled(context, "requirements", "Requirements"),
    };
  },
};
