// SPDX-License-Identifier: Apache-2.0
import { headingsOf, isBoxed } from "../corpus-text.ts";
import { type Context, type DraftType } from "./record.ts";
import {
  attributesOf,
  constant,
  idOf,
  listOf,
  passive,
  unlessEmpty,
} from "./tokens.ts";

const SUFFIX = / Background$/;

type Effects = Record<string, unknown>[];

const BOOSTS =
  /^Choose two attribute boosts\. One must be (?:to (.+)|an attribute specified in your deity[’']s [Dd]ivine [Aa]ttribute entry), and (?:one|the other) is a free attribute boost\.$/;

/** Rules: Starfinder Player Core › Ancestries & Backgrounds › Backgrounds */
function boostsOf(text: string): Effects | undefined {
  if (text === "You gain two free attribute boosts.")
    return [passive("boosts", { attributeBoosts: { freeCount: 2 } })];
  const match = BOOSTS.exec(text);
  if (match === null) return undefined;
  const attributes = match[1] === undefined ? [] : attributesOf(match[1]);
  if (attributes === undefined) return undefined;
  return [
    passive("boosts", {
      attributeBoosts: {
        chooseOneOf: [
          match[1] === undefined ? { fromDeity: true } : { attributes },
        ],
        freeCount: 1,
      },
    }),
  ];
}

const choice = (id: string, prompt: string, options: object) =>
  passive(`${id}-choice`, {
    choiceSet: { id, prompt, count: constant(1), ...options },
  });

/** Which skill it is: a `key` of the selector, or the choice or deity that names it. */
const trained = (
  id: string,
  {
    key,
    ...source
  }: { key?: string; choiceId?: string; deityDivineSkill?: true },
) =>
  passive(id, {
    grantProficiency: {
      selector: { target: "SELECTOR_TARGET_SKILL", ...(key && { key }) },
      rank: "PROFICIENCY_RANK_TRAINED",
      onRedundant: "ON_REDUNDANT_CHOOSE_SKILL",
      ...source,
    },
  });

const SKILLS =
  /^You[’']re trained in (?:the (?<skill>\p{Lu}[^.,]*?) skill|(?<ofDeity>the deity[’']s listed divine skill)|your choice of either the (?<skills>\p{Lu}[^.,]*?) skill),? (?:and|as well as) (?:(?:the )?(?<topics>\p{Lu}[^.,]*?) Lore skill|(?:a|one) Lore skill (?:about|for|related to) [^.]+)\.$/u;

/** Rules: Starfinder Player Core › Skills › Skills › Lore (Int) */
function skillsOf(text: string): Effects | undefined {
  const match = SKILLS.exec(text)?.groups;
  if (match === undefined) return undefined;
  const { skill, skills, topics } = match;
  const main =
    skill === undefined
      ? { deityDivineSkill: true as const }
      : { key: idOf("skill", skill) };
  return [
    ...(skills === undefined
      ? [trained("skill", main)]
      : [
          choice("skill", "Skill", {
            explicit: { ids: listOf(skills).map((of) => idOf("skill", of)) },
          }),
          trained("skill-training", { choiceId: "skill" }),
        ]),
    choice("lore", "Lore skill", {
      allowLoreTopic: true,
      ...unlessEmpty("loreTopics", topics === undefined ? [] : listOf(topics)),
      explicit: { ids: ["skill.lore"] },
    }),
    trained("lore-training", { choiceId: "lore" }),
  ];
}

const FEAT =
  /^You gain the (.+?) (?:skill )?feat(?: even if you do not meet the feat[’']s prerequisites| (with [^.]+))?\.$/;

function featOf(text: string, notRead: () => void): Effects | undefined {
  const match = FEAT.exec(text);
  if (match === null) return undefined;
  if (match[2] !== undefined) notRead();
  const [first, ...others] = match[1]!
    .split(" or ")
    .map((name) => idOf("feat", name));
  // A background can give a feat before its prerequisites are met; a feat that the player picks needs them.
  return others.length === 0
    ? [
        passive("feat", {
          grantEntity: { entityId: first, ignorePrerequisites: true },
        }),
      ]
    : [
        choice("feat", "Skill feat", { explicit: { ids: [first, ...others] } }),
        passive("feat", { grantEntity: { choiceId: "feat" } }),
      ];
}

const SKILLS_START = /^You[’']re trained in /;
const FEAT_START = /^You gain the /;

function effectsOf({ all, todo }: Context): Effects {
  const effects: Effects = [];
  let [hasBoosts, hasSkills, hasFeat] = [false, false, false];
  for (const { id, kind, text = "" } of all[0]!.entry.blocks) {
    if (kind === "heading") continue;
    const notRead = () => {
      if (!todo.includes(`by hand: ${id}`)) todo.push(`by hand: ${id}`);
    };
    if (/^(?:Choose|You gain) two /.test(text)) {
      hasBoosts = true;
      const boosts = boostsOf(text);
      if (boosts === undefined) notRead();
      effects.push(...(boosts ?? []));
    } else if (SKILLS_START.test(text) || FEAT_START.test(text)) {
      for (const sentence of text.split(/(?<=\.) (?=You )/)) {
        hasSkills ||= SKILLS_START.test(sentence);
        hasFeat ||= FEAT_START.test(sentence);
        const read = skillsOf(sentence) ?? featOf(sentence, notRead);
        if (read === undefined) notRead();
        effects.push(...(read ?? []));
      }
    }
  }
  if (!hasBoosts) todo.push("attribute boosts");
  if (!hasSkills) todo.push("skills");
  if (!hasFeat) todo.push("feat");
  return effects;
}

export const BACKGROUND: DraftType = {
  name: "background",
  field: "background",
  labels: {},
  select: (entries) =>
    entries
      .filter(
        (entry) =>
          entry.type === undefined &&
          !isBoxed(entry) &&
          SUFFIX.test(entry.name) &&
          headingsOf(entry).at(-2) === "Backgrounds",
      )
      .map((entry) => [{ ...entry, name: entry.name.replace(SUFFIX, "") }]),
  body: () => ({}),
  beside: (_, context) => unlessEmpty("effects", effectsOf(context)),
};
