// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { CONDITION } from "../../draft/condition.ts";
import {
  type Line,
  printed,
  recordsOf,
  rules,
  traits,
} from "./helpers-draft.ts";

const listed = (name: string, ...lines: Line[]) =>
  printed(["Appendix", "List of Conditions", name], { page: "40" }, ...lines);
const bodyOf = (name: string, ...texts: string[]) =>
  recordsOf(CONDITION, listed(name, ...rules(...texts)))[0]?.["condition"];

describe("condition", () => {
  it("[DATA-045] drafts a condition from its full entry", () => {
    const glossary = printed(
      ["Glossary & Index"],
      { page: "90" },
      ...rules(
        "dim-lit (condition) Your light is low.",
        "sooty (condition) You are black.",
        "wick (trait) It burns.",
      ),
    );
    const records = recordsOf(
      CONDITION,
      listed("Dim-Lit", ...rules("Your light is low and red.")),
      glossary,
    );
    expect(records).toEqual([
      {
        id: "condition.dim-lit",
        name: "Dim-Lit",
        condition: {},
        rarity: "RARITY_COMMON",
        text: [
          {
            origin: "TEXT_ORIGIN_VERBATIM_ORC",
            markdown: "Your light is low and red.",
            page: 40,
          },
        ],
        provenance: { sourceId: "test-book", page: 40 },
      },
      expect.objectContaining({ id: "condition.sooty", name: "Sooty" }),
    ]);
  });

  it("[DATA-045, DATA-049] adds its action and the box on it", () => {
    const [record, ...others] = recordsOf(
      CONDITION,
      listed("Adrift", ...rules("You float.")),
      printed(
        ["Appendix", "List of Conditions", "Adrift", "Paddle"],
        { page: "41", actions: ["one-action"] },
        traits("MOVE"),
        ...rules("Requirements You are adrift.", "You paddle."),
      ),
      listed("Adrift and Lost", { kind: "sidebar", text: "Adrift 3 is far." }),
    );
    expect(others).toEqual([]);
    expect(record).toEqual({
      id: "condition.adrift",
      name: "Adrift",
      condition: {},
      rarity: "RARITY_COMMON",
      text: [
        ["You float.", 40],
        [
          "Paddle [one-action]\n\nMOVE\n\nRequirements You are adrift.\n\nYou paddle.",
          41,
        ],
        ["Adrift 3 is far.", 40],
      ].map(([markdown, page]) => ({
        origin: "TEXT_ORIGIN_VERBATIM_ORC",
        markdown,
        page,
      })),
      provenance: { sourceId: "test-book", page: 40 },
    });
  });

  it("[DATA-045] leaves out the boxes and what isn't directly below the list", () => {
    expect(
      recordsOf(
        CONDITION,
        listed("Groups", { kind: "sidebar", text: "Some are alike." }),
        printed(["Appendix", "Sooty"], {}, ...rules("You are black.")),
        printed(
          ["Appendix", "List of Conditions", "Dim", "Rules"],
          {},
          ...rules("It is so."),
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    "Dim always includes a value.",
    "You lose your dim value.",
    "The dim condition value falls.",
  ])("[DATA-045] reads that a condition has a value from %j", (text) => {
    expect(bodyOf("Dim", text)).toEqual({ hasValue: true });
  });

  it("[DATA-045] reads the highest value of a condition", () => {
    expect(
      bodyOf(
        "Dim",
        "Dim includes a value. If it ever reaches dim 4, you go out.",
      ),
    ).toEqual({ hasValue: true, maxValue: 4 });
  });

  it.each([
    ["Dim overrides lit.", ["condition.lit"]],
    [
      "Dim overrides glowing red, lit, and hot.",
      ["condition.glowing-red", "condition.lit", "condition.hot"],
    ],
  ])(
    "[DATA-045] reads what a condition overrides from %j",
    (text, overrides) => {
      expect(bodyOf("Dim", text)).toEqual({ overrides });
    },
  );
});
