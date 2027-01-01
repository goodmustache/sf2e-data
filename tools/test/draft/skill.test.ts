// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { SKILL } from "../../draft/skill.ts";
import { draftOf, printed, recordsOf, rules, traits } from "./helpers-draft.ts";

const skill = (name: string, ...texts: string[]) =>
  printed(["Skills", "Skills", name], {}, ...rules(...texts));
const glossary = printed(
  ["Glossary & Index"],
  {},
  ...rules("baking (skill) You bake.", "juggling (skill) You juggle."),
);

describe("skill", () => {
  it("[DATA-052] drafts its attribute and its text", () => {
    expect(recordsOf(SKILL, skill("Baking (Con)", "You bake."))).toEqual([
      {
        id: "skill.baking",
        name: "Baking",
        skill: { attribute: "ATTRIBUTE_CONSTITUTION" },
        rarity: "RARITY_COMMON",
        text: [
          {
            origin: "TEXT_ORIGIN_VERBATIM_ORC",
            markdown: "You bake.",
            page: 3,
          },
        ],
        provenance: { sourceId: "test-book", page: 3 },
      },
    ]);
  });

  it("[DATA-045, DATA-049] adds what stands under its heading, and no action", () => {
    const head = ["Skills", "Skills", "Baking (Con)"];
    const blocks = [
      skill("Baking (Con)", "You bake."),
      printed([...head, "Trained Actions"], {}),
      printed([...head, "Kneading"], { page: "4" }, ...rules("Dough rests.")),
      printed(
        [...head, "Knead"],
        { page: "4" },
        traits("MANIPULATE"),
        ...rules("You knead."),
      ),
      printed(
        [...head, "Trained Actions", "Hints on Baking"],
        { page: "5" },
        { kind: "sidebar", text: "Ovens vary." },
      ),
    ];
    const text = (markdown: string, page: number) => ({
      origin: "TEXT_ORIGIN_VERBATIM_ORC",
      markdown,
      page,
    });
    const records = recordsOf(SKILL, ...blocks);
    expect(records).toHaveLength(1);
    expect(records[0]!["text"]).toEqual([
      text("You bake.", 3),
      text("Dough rests.", 4),
      text("Ovens vary.", 5),
    ]);
    expect(records[0]).not.toHaveProperty("traits");
  });

  it("[DATA-045] keeps each line of a further entry as text", () => {
    const tasks = printed(
      ["Skills", "Skills", "Baking (Con)", "Sample Baking Tasks"],
      { page: "4" },
      ...rules("Untrained boil an egg", "Trained bake a loaf"),
    );
    expect(
      recordsOf(SKILL, skill("Baking (Con)", "You bake."), tasks),
    ).toMatchObject([
      {
        text: [
          { markdown: "You bake.", page: 3 },
          {
            markdown: "Untrained boil an egg\n\nTrained bake a loaf",
            page: 4,
          },
        ],
      },
    ]);
  });

  it("[DATA-052] marks the template of the Lore skills", () => {
    expect(recordsOf(SKILL, skill("Lore (Int)", "You know."))).toMatchObject([
      {
        id: "skill.lore",
        skill: { attribute: "ATTRIBUTE_INTELLIGENCE", isLoreTemplate: true },
      },
    ]);
  });

  it("[DATA-052] takes no heading without an attribute, nor one below a skill", () => {
    expect(
      recordsOf(
        SKILL,
        skill("Key Attribute", "Each has one."),
        skill("Proofing (Slow)", "Dough rises."),
        printed(
          ["Skills", "Skills", "Baking (Con)", "Kneading (Str)"],
          {},
          ...rules("You knead."),
        ),
      ),
    ).toEqual([]);
  });

  it("[DATA-045] takes no box", () => {
    const box = printed(
      ["Skills", "Skills", "Baking (Con)"],
      {},
      { kind: "sidebar", text: "Ovens vary." },
    );
    expect(recordsOf(SKILL, box)).toEqual([]);
  });

  it("[DATA-045] takes a skill of the glossary that no heading gives", () => {
    const { files } = draftOf(
      SKILL,
      skill("Baking (Con)", "You bake."),
      glossary,
    );
    expect([...files.keys()]).toEqual(["skill.baking", "skill.juggling"]);
    expect(files.get("skill.juggling")).toContain("# TODO attribute\n");
  });
});
