// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { entriesOf } from "../../corpus-text.ts";
import { idsOf } from "../../draft/record.ts";
import { TRAIT } from "../../draft/trait.ts";
import { printed, recordsOf, rules } from "./helpers-draft.ts";

const weapons = printed(
  ["Gear", "Weapon Traits"],
  { page: "20" },
  ...rules("Traits say more.", "Glow: It glows.", "Wick: It burns."),
);
const glossary = printed(
  ["Glossary & Index"],
  { page: "90" },
  ...rules(
    "glow (trait) It gives light.",
    "lit (condition) It is on.",
    "oily (trait) It drips.",
  ),
);

const text = (markdown: string, page: number) => ({
  origin: "TEXT_ORIGIN_VERBATIM_ORC",
  markdown,
  page,
});

describe("trait", () => {
  it("[DATA-045] makes one record of a trait's definitions, with a text block for each", () => {
    const records = recordsOf(TRAIT, weapons, glossary);
    expect(records.map((r) => r["id"])).toEqual([
      "trait.glow",
      "trait.wick",
      "trait.oily",
    ]);
    expect(records[0]).toEqual({
      id: "trait.glow",
      name: "Glow",
      trait: {},
      rarity: "RARITY_COMMON",
      text: [
        text("Glow: It glows.", 20),
        text("glow (trait) It gives light.", 90),
      ],
      provenance: { sourceId: "test-book", page: 20 },
    });
    expect(records[2]).toMatchObject({ name: "Oily" });
  });

  it("[DATA-045, DATA-049] adds a definition under a heading that names the trait beside others", () => {
    const head = ["Magic", "Other Spell Traits"];
    const both = printed(
      [...head, "Oily and Glow"],
      { page: "30" },
      ...rules("Oil can glow."),
    );
    const plural = printed(
      [...head, "Glows"],
      { page: "31" },
      ...rules("Glows end."),
    );
    const elsewhere = printed(
      ["Magic", "Glows"],
      { page: "32" },
      ...rules("Glows are pretty."),
    );
    const [glow, , oily] = recordsOf(
      TRAIT,
      weapons,
      glossary,
      both,
      plural,
      elsewhere,
    );
    expect(glow!["text"]).toEqual([
      text("Glow: It glows.", 20),
      text("glow (trait) It gives light.", 90),
      text("Oil can glow.", 30),
      text("Glows end.", 31),
    ]);
    expect(oily!["text"]).toEqual([
      text("oily (trait) It drips.", 90),
      text("Oil can glow.", 30),
    ]);
  });

  const glowOf = (...lines: Parameters<typeof rules>) =>
    recordsOf(
      TRAIT,
      printed(["Glossary & Index"], { page: "90" }, ...rules(...lines)),
    )[0]?.["text"];

  it.each([
    ["It glows.", " 12"],
    ["It glows.", " 10, 15, 406–407"],
    ["It drops to 0 oil.", " 40"],
    ["(It glows.)", " 192–193, 200"],
    ["It glows. It is lit (oil)", " 192"],
    ["It glows.", " PC 192"],
  ])(
    "[DATA-045] leaves out the page numbers after %j in a glossary",
    (sentence, pages) => {
      expect(glowOf(`glow (trait) ${sentence}${pages}`)).toEqual([
        text(`glow (trait) ${sentence}`, 90),
      ]);
    },
  );

  it("[DATA-045] leaves out page numbers only at the end of the definition", () => {
    expect(
      glowOf("glow (trait) It glows. 12", "It also burns. 12, 14"),
    ).toEqual([text("glow (trait) It glows. 12\n\nIt also burns.", 90)]);
  });

  it.each([
    "It glows. See page 12.",
    "It glows. Its light is 15",
    "It glows (page 12).",
    "It glows. It burns for 10, 15",
  ])("[DATA-045] keeps the number of the sentence in %j", (sentence) => {
    expect(glowOf(`glow (trait) ${sentence}`)).toEqual([
      text(`glow (trait) ${sentence}`, 90),
    ]);
  });

  it("[DATA-045] keeps a number at the end of a definition outside the glossary", () => {
    const [record] = recordsOf(
      TRAIT,
      printed(["Gear", "Weapon Traits"], {}, ...rules("Glow: It glows. 12")),
    );
    expect(record?.["text"]).toMatchObject([
      { markdown: "Glow: It glows. 12" },
    ]);
  });

  it("[DATA-045] lists a trait once, with the page of each definition", () => {
    expect(idsOf(TRAIT, entriesOf([...weapons, ...glossary])).rows).toEqual([
      ["trait.glow", "Glow", "trait", "20, 90"],
      ["trait.wick", "Wick", "trait", "20"],
      ["trait.oily", "oily", "trait", "90"],
    ]);
  });
});
