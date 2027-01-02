// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ACTION } from "../../draft/action.ts";
import type { Block } from "../../extract/types.ts";
import {
  draftOf,
  type Line,
  printed,
  recordsOf,
  rules,
  traits,
} from "./helpers-draft.ts";

const SKILLS = ["Skills", "Skills"];
const GENERAL = ["Skills", "General Skill Actions"];
const BASIC = ["Playing", "Basic Actions", "Basic Actions"];
const BAKING = [...SKILLS, "Baking (Con)"];

const outcome = (text: string): Line => ({ kind: "outcome", text });
const box = (...texts: string[]): Line[] =>
  texts.map((text) => ({ kind: "sidebar", text }));
const table: Line = { kind: "table", cells: [["Loaf", "DC"]], text: "Loaf DC" };
const icon = (...actions: Block["actions"] & object): Partial<Block> => ({
  actions,
});
const act = (headings: string[], over: Partial<Block> = icon("one-action")) =>
  printed(headings, over, ...rules("You do it."));
const skill = (name: string) =>
  printed([...SKILLS, name], {}, ...rules("You are good at it."));

const idsIn = (...blocks: Block[][]) =>
  recordsOf(ACTION, ...blocks).map(({ id }) => id);
const bodiesOf = (...blocks: Block[][]) =>
  recordsOf(ACTION, ...blocks).map(({ action }) => action);
const textsOf = (...blocks: Block[][]) =>
  recordsOf(ACTION, ...blocks).map(({ text }) =>
    (text as { markdown: string }[]).map(({ markdown }) => markdown),
  );
const todosOf = (id: string, ...blocks: Block[][]) => {
  const { files, failures } = draftOf(ACTION, ...blocks);
  expect(failures).toEqual([]);
  return files
    .get(id)!
    .split("\n")
    .filter((line) => line.startsWith("# TODO"))
    .map((line) => line.replace("# TODO ", ""));
};

describe("action", () => {
  it("[DATA-056] drafts an action with its cost, skill and labelled lines", () => {
    const blocks = [
      skill("Baking (Con)"),
      printed(
        [...BAKING, "Baking Trained Actions", "Knead"],
        { ...icon("two-actions"), page: "4" },
        traits("MANIPULATE"),
        ...rules(
          "Prerequisites strong arms",
          "Trigger The dough rises.",
          "Requirements You have dough.",
          "You knead.",
        ),
        outcome("Success It is smooth."),
      ),
    ];
    const text = (markdown: string) => ({
      origin: "TEXT_ORIGIN_VERBATIM_ORC",
      markdown,
      page: 4,
    });
    expect(recordsOf(ACTION, ...blocks)).toEqual([
      {
        id: "action.knead",
        name: "Knead",
        action: {
          actionCost: { kind: "ACTION_KIND_ACTIONS", actions: 2 },
          skillIds: ["skill.baking"],
          trainedOnly: true,
          prerequisitesText: text("strong arms"),
          trigger: text("The dough rises."),
          requirements: text("You have dough."),
        },
        traits: [{ name: "manipulate" }],
        rarity: "RARITY_COMMON",
        text: [text("You knead.\n\nSuccess It is smooth.")],
        provenance: { sourceId: "test-book", page: 4 },
      },
    ]);
  });

  it("[DATA-056] selects by the section, and by an icon, a trait line or outcomes", () => {
    expect(
      idsIn(
        act([...GENERAL, "Tidy (Untrained)", "Tidy"]),
        printed([...BAKING, "Knead"], {}, traits("MOVE"), ...rules("Push.")),
        printed(
          [...BAKING, "Glaze"],
          {},
          ...rules("You glaze."),
          outcome("Success It shines."),
        ),
        act([...SKILLS, "Haggle"]),
        act([...BASIC, "Nod"]),
        act(["Playing", "Specialty Basic Actions", "Wink"]),
        act(["Playing", "Exploration Activities", "Stroll"]),
      ),
    ).toEqual([
      "action.tidy",
      "action.knead",
      "action.glaze",
      "action.haggle",
      "action.nod",
      "action.wink",
      "action.stroll",
    ]);
  });

  it("[DATA-056] leaves out what is no action or belongs to something else", () => {
    expect(
      idsIn(
        act([...BASIC, "Nod"]),
        printed([...BASIC, "Speaking"], {}, ...rules("You can talk.")),
        act([...BASIC, "Nod", "Nod Harder"]),
        act([...BAKING, "Bread Whisperer"], {
          ...icon("one-action"),
          entryType: "FEAT",
          level: "1",
        }),
        printed(
          [...BAKING, "Taste"],
          icon("one-action"),
          ...box("You taste it."),
        ),
        act(["Classes", "Baker", "Flour Cloud"]),
        act(["Equipment", "Oven", "Ignite"]),
      ),
    ).toEqual(["action.nod"]);
  });

  it("[DATA-056] selects the actions that the book prints on their own", () => {
    const blocks = [
      act(["Spells", "Focus Spells", "Refocus"], {}),
      act(["Equipment", "Magic", "Invest an Item"]),
      printed(
        ["Playing", "Reactions to Movement", "Reactive Strike [reaction]"],
        {},
        ...box("Trigger A foe moves.", "You strike."),
      ),
    ];
    expect(idsIn(...blocks)).toEqual([
      "action.refocus",
      "action.invest-an-item",
      "action.reactive-strike",
    ]);
    const strike = recordsOf(ACTION, ...blocks)[2]!;
    expect(strike["name"]).toBe("Reactive Strike");
    expect(strike["action"]).toMatchObject({
      actionCost: { kind: "ACTION_KIND_REACTION" },
      trigger: { markdown: "A foe moves." },
    });
    expect(strike["text"]).toMatchObject([{ markdown: "You strike." }]);
  });

  it("[DATA-056] takes the skill of the last skill heading, also one that isn't above the action", () => {
    expect(
      bodiesOf(
        skill("Baking (Con)"),
        act([...BAKING, "Knead"]),
        skill("Trading (Cha)"),
        act([...SKILLS, "Haggle"]),
        act([...BASIC, "Nod"]),
      ),
    ).toMatchObject([
      { skillIds: ["skill.baking"] },
      { skillIds: ["skill.trading"] },
      expect.not.objectContaining({ skillIds: expect.anything() }),
    ]);
  });

  it("[DATA-056] takes the skills of the line over a general action, and names others", () => {
    const section = (name: string, line: string) => [
      printed([...GENERAL, name], {}, ...rules(line, "Many can do it.")),
      act([...GENERAL, name, name.replace(/ \(.*/, "")]),
    ];
    const blocks = [
      ...section("Tidy (Untrained)", "Skills: Baking, Star Lore"),
      ...section("Serve Guests (Trained)", "Skills: Baking, others"),
    ];
    expect(bodiesOf(...blocks)).toEqual([
      {
        actionCost: { kind: "ACTION_KIND_ACTIONS", actions: 1 },
        skillIds: ["skill.baking", "skill.star-lore"],
      },
      {
        actionCost: { kind: "ACTION_KIND_ACTIONS", actions: 1 },
        skillIds: ["skill.baking"],
        trainedOnly: true,
      },
    ]);
    expect(todosOf("action.tidy", ...blocks)).toEqual([]);
    expect(todosOf("action.serve-guests", ...blocks)).toEqual([
      "skills: others",
    ]);
  });

  it("[DATA-056] reads the heading for one trained action", () => {
    expect(
      bodiesOf(
        skill("Baking (Con)"),
        act([...BAKING, "Baking Trained Action", "Knead"]),
      ),
    ).toMatchObject([{ trainedOnly: true }]);
  });

  it("[DATA-056] adds the action's sample tasks as text", () => {
    const tasks = rules(
      "Untrained a bun",
      "Trained a loaf",
      "Expert a cake; or a pie",
      "Master a tower",
      "Legendary a castle",
    );
    expect(
      textsOf(
        act([...BAKING, "Knead"]),
        act([...BAKING, "Serve Guests"]),
        printed([...BAKING, "Sample Knead Tasks"], {}, ...tasks),
        printed([...BAKING, "Sample Serve Tasks"], {}, ...rules("Trained tea")),
        printed([...BAKING, "Ending Tasks"], {}, ...rules("All ends.")),
        printed(["Ovens", "Knead Tasks"], {}, ...rules("Use the oven.")),
      ),
    ).toEqual([
      [
        "You do it.",
        "Untrained a bun\n\nTrained a loaf\n\nExpert a cake; or a pie\n\nMaster a tower\n\nLegendary a castle",
      ],
      ["You do it.", "Trained tea"],
    ]);
  });

  it("[DATA-056] adds sample tasks once that stand in a section of the action's name", () => {
    const section = [...GENERAL, "Tidy (Untrained)"];
    expect(
      textsOf(
        act([...section, "Tidy"]),
        printed(
          [...section, "Sample Tidy Tasks"],
          {},
          ...rules("Trained a room"),
        ),
      ),
    ).toEqual([["You do it.", "Trained a room"]]);
  });

  it("[DATA-056] names an action without an icon", () => {
    const stroll = printed(
      ["Playing", "Exploration Activities", "Stroll"],
      {},
      traits("MOVE"),
      ...rules("You walk."),
    );
    expect(todosOf("action.stroll", stroll)).toEqual(["no action icon"]);
  });

  it("[DATA-056] names a second printing by its block, without its text", () => {
    const blocks = [
      act([...BASIC, "Nod"]),
      printed([...BAKING, "Nod"], icon("one-action"), ...box("You nod again.")),
      act(["Equipment", "Hats", "Nod"], { page: "9" }),
      printed(["Glossary", "Nod"], {}),
      printed(["Glossary & Index"], {}, ...rules("nod To move your head.")),
      act(["Feats", "Nod"], { entryType: "FEAT", level: "1" }),
    ];
    expect(todosOf("action.nod", ...blocks)).toEqual([
      "printed again: b/skills/skills/baking-(con)/nod@p3#heading-0",
      "printed again: b/equipment/hats/nod@p9#heading-0",
    ]);
    expect(textsOf(...blocks)).toEqual([["You do it."]]);
  });

  it("[DATA-056] names the boxes and tables whose heading has the action's name", () => {
    const blocks = [
      act([...BASIC, "Nod"]),
      printed([...BASIC, "Nod Details"], {}, ...box("Nods vary.")),
      printed(["Playing", "Ways to Nod"], {}, table),
      printed(["Playing", "Nodding"], {}, ...box("It is rude.")),
      printed(["Playing", "Nod Lore"], {}, ...rules("People nod.")),
      printed(["Classes", "Nod Master"], { entryType: "FEAT" }, ...box("Nod.")),
      act([...BASIC, "Nod Twice"]),
    ];
    expect(todosOf("action.nod", ...blocks)).toEqual([
      "box or table: b/playing/basic-actions/basic-actions/nod-details@p3#heading-0",
      "box or table: b/playing/ways-to-nod@p3#heading-0",
    ]);
  });

  it("[DATA-056] takes no box that is an action itself for a box on another one", () => {
    const blocks = [
      act([...BASIC, "Strike"]),
      printed(
        ["Playing", "Reactive Strike [Reaction]"],
        {},
        ...box("You strike."),
      ),
    ];
    expect(todosOf("action.strike", ...blocks)).toEqual([]);
  });

  it("[DATA-056] names the boxes that have a rule for the action under another heading", () => {
    const heading = "Using Stealth with Other Senses";
    const blocks = [
      act([...BASIC, "Hide"]),
      act([...BASIC, "Nod"]),
      printed(["Playing", heading], {}, ...box("You can be quiet.")),
    ];
    expect(todosOf("action.hide", ...blocks)).toEqual([
      "box or table: b/playing/using-stealth-with-other-senses@p3#heading-0",
    ]);
    expect(todosOf("action.nod", ...blocks)).toEqual([]);
  });

  it("[DATA-056] tells boxes with one heading apart by the heading above", () => {
    const blocks = [
      act([...GENERAL, "Subsist (Untrained)", "Subsist"]),
      printed(["Equipment", "Services", "Cost of Living"], {}, table),
      printed(
        ["Playing", "Downtime Mode", "Cost of Living"],
        {},
        ...box("You pay."),
      ),
    ];
    expect(todosOf("action.subsist", ...blocks)).toEqual([
      "box or table: b/playing/downtime-mode/cost-of-living@p3#heading-0",
    ]);
  });

  it("[DATA-056] names a listed box that the corpus holds as running text", () => {
    const blocks = [
      act([...BASIC, "Strike"]),
      printed([...BASIC, "Strike Statistics"], {}, ...rules("You add it.")),
    ];
    expect(todosOf("action.strike", ...blocks)).toEqual([
      "box or table: b/playing/basic-actions/basic-actions/strike-statistics@p3#heading-0",
    ]);
  });
});
