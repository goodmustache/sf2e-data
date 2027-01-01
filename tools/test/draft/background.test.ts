// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { checkMessage } from "../../schema.ts";
import { BACKGROUND } from "../../draft/background.ts";
import { entityLocalErrors } from "../../refs.ts";
import { draftOf, printed, recordsOf, rules } from "./helpers-draft.ts";

const BOOSTS =
  "Choose two attribute boosts. One must be to Dexterity or Charisma, and one is a free attribute boost.";
const TRAINED =
  "You’re trained in the Baking skill and the Bread Lore skill. You gain the Quick Oven skill feat.";
const baker = (...texts: string[]) =>
  printed(["Backgrounds", "Baker Background"], {}, ...rules(...texts));
const effectsOf = (...texts: string[]) =>
  recordsOf(BACKGROUND, baker(...texts))[0]!["effects"];
const todoOf = (...texts: string[]) =>
  [...draftOf(BACKGROUND, baker(...texts)).files.values()][0]!
    .split("\n")
    .filter((line) => line.startsWith("# TODO"));

const PASSIVE = { activation: "ACTIVATION_PASSIVE" };
const trained = (id: string, { key, ...source }: Record<string, unknown>) => ({
  id,
  ...PASSIVE,
  grantProficiency: {
    selector: { target: "SELECTOR_TARGET_SKILL", ...(key ? { key } : {}) },
    rank: "PROFICIENCY_RANK_TRAINED",
    onRedundant: "ON_REDUNDANT_CHOOSE_SKILL",
    ...source,
  },
});
const loreChoice = (...loreTopics: string[]) => ({
  id: "lore-choice",
  ...PASSIVE,
  choiceSet: {
    id: "lore",
    prompt: "Lore skill",
    count: { constant: 1 },
    allowLoreTopic: true,
    ...(loreTopics.length === 0 ? {} : { loreTopics }),
    explicit: { ids: ["skill.lore"] },
  },
});
const LORE = trained("lore-training", { choiceId: "lore" });
const FEAT = {
  id: "feat",
  ...PASSIVE,
  grantEntity: { entityId: "feat.quick-oven", ignorePrerequisites: true },
};

describe("background", () => {
  it.each([
    ["one skill", TRAINED],
    [
      "a choice of skills",
      "You’re trained in your choice of either the Baking or Dough Work skill, and the Bread Lore skill. You gain the Quick Oven skill feat.",
    ],
    [
      "the deity's skill",
      "You’re trained in the deity’s listed divine skill, and the Bread Lore skill. You gain the Quick Oven skill feat.",
    ],
  ])("[DATA-052] drafts a valid record for %s", (_, training) => {
    const [record] = recordsOf(BACKGROUND, baker(BOOSTS, training));
    expect((record!["effects"] as unknown[]).length).toBeGreaterThan(4);
    expect(checkMessage("Entity", record)).toEqual([]);
  });

  it("[DATA-052] drafts its boosts, skills and feat", () => {
    expect(recordsOf(BACKGROUND, baker("You bake.", BOOSTS, TRAINED))).toEqual([
      {
        id: "background.baker",
        name: "Baker",
        background: {},
        rarity: "RARITY_COMMON",
        effects: [
          {
            id: "boosts",
            ...PASSIVE,
            attributeBoosts: {
              chooseOneOf: [
                { attributes: ["ATTRIBUTE_DEXTERITY", "ATTRIBUTE_CHARISMA"] },
              ],
              freeCount: 1,
            },
          },
          trained("skill", { key: "skill.baking" }),
          loreChoice("Bread"),
          LORE,
          FEAT,
        ],
        text: [
          {
            origin: "TEXT_ORIGIN_VERBATIM_ORC",
            markdown: `You bake.\n\n${BOOSTS}\n\n${TRAINED}`,
            page: 3,
          },
        ],
        provenance: { sourceId: "test-book", page: 3 },
      },
    ]);
    expect(todoOf("You bake.", BOOSTS, TRAINED)).toEqual([]);
  });

  it("[DATA-052] drafts two free boosts", () => {
    expect(effectsOf("You gain two free attribute boosts.")).toEqual([
      { id: "boosts", ...PASSIVE, attributeBoosts: { freeCount: 2 } },
    ]);
  });

  it.each([
    "Divine Attribute entry, and one",
    "divine attribute entry, and the other",
  ])("[DATA-052] drafts a boost of the deity's attributes (%s)", (words) => {
    expect(
      effectsOf(
        `Choose two attribute boosts. One must be an attribute specified in your deity’s ${words} is a free attribute boost.`,
      ),
    ).toEqual([
      {
        id: "boosts",
        ...PASSIVE,
        attributeBoosts: { chooseOneOf: [{ fromDeity: true }], freeCount: 1 },
      },
    ]);
  });

  it.each([
    ["the Baking skill and Bread Lore skill", ["Bread"]],
    [
      "the Baking skill and the Bread or Hot Pie Lore skill",
      ["Bread", "Hot Pie"],
    ],
    ["the Baking skill and a Lore skill about one oven", []],
    ["the Baking skill and one Lore skill for an oven of your choosing", []],
  ])("[DATA-052] drafts %s", (skills, topics) => {
    const text = `You’re trained in ${skills}.`;
    expect(effectsOf(BOOSTS, text)).toEqual([
      expect.anything(),
      trained("skill", { key: "skill.baking" }),
      loreChoice(...topics),
      LORE,
    ]);
    expect(
      todoOf(BOOSTS, `${text} You gain the Quick Oven skill feat.`),
    ).toEqual([]);
  });

  it("[DATA-052] drafts the deity's skill", () => {
    expect(
      effectsOf(
        BOOSTS,
        "You’re trained in the deity’s listed divine skill and a Lore skill related to your deity (Oven Lore, for example).",
      ),
    ).toEqual([
      expect.anything(),
      trained("skill", { deityDivineSkill: true }),
      loreChoice(),
      LORE,
    ]);
  });

  it("[DATA-053] drafts trainings whose ids no choice has", () => {
    const either =
      "You’re trained in your choice of either the Baking or Dough Work skill, as well as the Bread Lore skill. You gain the Quick Oven or Slow Oven skill feat.";
    const effects = effectsOf(BOOSTS, either);
    expect(effects).toHaveLength(7);
    expect(entityLocalErrors({ id: "background.baker", effects })).toEqual([]);
  });

  it("[DATA-052] drafts a choice of two skills", () => {
    expect(
      effectsOf(
        BOOSTS,
        "You’re trained in your choice of either the Baking or Dough Work skill, as well as the Bread Lore skill.",
      ),
    ).toEqual([
      expect.anything(),
      {
        id: "skill-choice",
        ...PASSIVE,
        choiceSet: {
          id: "skill",
          prompt: "Skill",
          count: { constant: 1 },
          explicit: { ids: ["skill.baking", "skill.dough-work"] },
        },
      },
      trained("skill-training", { choiceId: "skill" }),
      loreChoice("Bread"),
      LORE,
    ]);
  });

  it("[DATA-052] drafts a feat that isn't a skill feat, or is given in spite of its prerequisites", () => {
    for (const feat of [
      "Quick Oven feat.",
      "Quick Oven skill feat even if you do not meet the feat’s prerequisites.",
    ])
      expect(effectsOf(BOOSTS, `You gain the ${feat}`)).toEqual([
        expect.anything(),
        FEAT,
      ]);
  });

  it("[DATA-052] drafts a choice of two feats, which waives nothing", () => {
    expect(
      effectsOf(BOOSTS, "You gain the Quick Oven or Hot Hands skill feat."),
    ).toEqual([
      expect.anything(),
      {
        id: "feat-choice",
        ...PASSIVE,
        choiceSet: {
          id: "feat",
          prompt: "Skill feat",
          count: { constant: 1 },
          explicit: { ids: ["feat.quick-oven", "feat.hot-hands"] },
        },
      },
      { id: "feat", ...PASSIVE, grantEntity: { choiceId: "feat" } },
    ]);
  });

  it("[DATA-052] names the line of a feat that comes with more", () => {
    const text = TRAINED.replace(/\.$/, " with that Lore skill.");
    expect(effectsOf(BOOSTS, text)).toContainEqual(FEAT);
    expect(todoOf(BOOSTS, text)).toEqual([
      "# TODO by hand: b/backgrounds/baker-background@p3#rules-2",
    ]);
  });

  it("[DATA-052] names a line that it can't read once", () => {
    expect(
      todoOf(
        BOOSTS,
        "You’re trained in all you know. You are also trained in a Lore skill.",
      ),
    ).toEqual([
      "# TODO by hand: b/backgrounds/baker-background@p3#rules-2",
      "# TODO feat",
    ]);
    expect(
      todoOf(
        "Choose two attribute boosts. One must be to Quickness, and one is a free attribute boost.",
        TRAINED,
      ),
    ).toEqual(["# TODO by hand: b/backgrounds/baker-background@p3#rules-1"]);
    expect(todoOf("Choose two boosts as you like.", TRAINED)).toEqual([
      "# TODO by hand: b/backgrounds/baker-background@p3#rules-1",
    ]);
  });

  it("[DATA-052] names what isn't printed", () => {
    expect(todoOf("You bake.")).toEqual([
      "# TODO attribute boosts",
      "# TODO skills",
      "# TODO feat",
    ]);
    const [skills, feat] = TRAINED.split(/(?<=\.) /) as [string, string];
    expect(todoOf(BOOSTS, skills)).toEqual(["# TODO feat"]);
    expect(todoOf(BOOSTS, feat)).toEqual(["# TODO skills"]);
    expect(todoOf(BOOSTS, feat, skills)).toEqual([]);
  });

  it("[DATA-045] takes no box", () => {
    const box = printed(
      ["Backgrounds", "Baker Background"],
      {},
      { kind: "sidebar", text: "Bakers vary." },
    );
    expect(recordsOf(BACKGROUND, box)).toEqual([]);
  });

  it("[DATA-052] takes only the headings directly in the section", () => {
    const names = [
      ["Backgrounds", "How to Choose"],
      ["Backgrounds", "Baker Background", "Oven Background"],
      ["Trades", "Smith Background"],
    ];
    expect(
      recordsOf(
        BACKGROUND,
        ...names.map((path) => printed(path, {}, ...rules("You choose."))),
      ),
    ).toEqual([]);
  });
});
