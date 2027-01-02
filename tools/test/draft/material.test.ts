// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MATERIAL } from "../../draft/material.ts";
import type { Block } from "../../extract/types.ts";
import { draftOf, printed, recordsOf, rules, traits } from "./helpers-draft.ts";

const SECTION = ["Equipment", "Precious Ammunition & Weapons"];

const line = (type: string, level: number | string, price: string): string =>
  `Type ${type}; Level ${level}; Price ${price}; Craft Requirements at least 1 credit of dust`;

const LOW = line(
  "low-grade moon tin ammunition",
  2,
  "40 credits (400 + 40 credits per Bulk for weapons)",
);
const HIGH = line(
  "high-grade moon tin weapon",
  16,
  "9,000 credits (90,000 + 9,000 credits per Bulk for weapons)",
);

const material = (name: string, type: string, ...texts: string[]): Block[] =>
  printed(
    [...SECTION, name],
    { entryType: type, page: "9" },
    ...rules("A grey metal.", ...texts),
  );

describe("[DATA-056] material drafts", () => {
  it("selects the items directly under the section and drops Ammunition", () => {
    const { files, failures } = draftOf(
      MATERIAL,
      printed(SECTION, {}, ...rules("Materials come in grades.")),
      material("Moon Tin Ammunition", "ITEM", LOW),
      material("Sun Ammunition Lead", "ITEM", LOW),
      material("Rock Ammunition", "FEAT", LOW),
      printed(
        ["Equipment", "Gear", "Glow Ammunition"],
        { entryType: "ITEM" },
        ...rules("It glows."),
      ),
      printed(
        [...SECTION, "Moon Tin Ammunition", "Deep Ammunition"],
        { entryType: "ITEM" },
        ...rules("It is deep."),
      ),
    );
    expect(failures).toEqual([]);
    expect([...files.keys()]).toEqual([
      "material.moon-tin",
      "material.sun-ammunition-lead",
    ]);
  });

  it("reads each Type line as a grade and keeps the lines in the text", () => {
    const record = recordsOf(
      MATERIAL,
      printed(
        [...SECTION, "Moon Tin Ammunition"],
        { entryType: "ITEM", page: "9" },
        traits("RARE"),
        ...rules("A grey metal.", LOW, HIGH),
      ),
    )[0]!;
    expect(record).toMatchObject({
      id: "material.moon-tin",
      name: "Moon Tin",
      rarity: "RARITY_RARE",
      provenance: { sourceId: "test-book", page: 9 },
    });
    expect(record["material"]).toEqual({
      grades: [
        {
          grade: "MATERIAL_GRADE_LOW",
          level: 2,
          ammunitionPrice: { credits: 40 },
          weaponPrice: { credits: 400 },
          weaponPricePerBulk: { credits: 40 },
        },
        {
          grade: "MATERIAL_GRADE_HIGH",
          level: 16,
          ammunitionPrice: { credits: 9000 },
          weaponPrice: { credits: 90000 },
          weaponPricePerBulk: { credits: 9000 },
        },
      ],
    });
    expect(record["text"]).toEqual([
      {
        origin: "TEXT_ORIGIN_VERBATIM_ORC",
        markdown: `A grey metal.\n\n${LOW}\n\n${HIGH}`,
        page: 9,
      },
    ]);
  });

  const text = (...texts: string[]): string =>
    draftOf(
      MATERIAL,
      material("Moon Tin Ammunition", "ITEM", ...texts),
    ).files.get("material.moon-tin")!;

  it("has no TODO for a price in the pattern", () => {
    expect(text(LOW, HIGH)).not.toContain("# TODO");
  });

  it.each([
    ["the weapon's", 500, 40],
    ["the Bulk's", 400, 4],
  ])("keeps and names a price that is off in %s part", (_, weapon, perBulk) => {
    const price = `40 credits (${weapon} + ${perBulk} credits per Bulk for weapons)`;
    const { files } = draftOf(
      MATERIAL,
      material(
        "Moon Tin Ammunition",
        "ITEM",
        line("standard-grade moon tin ammunition", 3, price),
      ),
    );
    const record = files.get("material.moon-tin")!;
    expect(record).toContain("# TODO price off the pattern: standard\n");
    expect(parse(record)).toMatchObject({
      material: {
        grades: [
          {
            ammunitionPrice: { credits: 40 },
            weaponPrice: { credits: weapon },
            weaponPricePerBulk: { credits: perBulk },
          },
        ],
      },
    });
  });

  it("leaves out a level and a price that it can't read", () => {
    const record = text(line("low-grade moon tin ammunition", "2+", "a lot"));
    expect(record).toContain("# TODO level: low\n");
    expect(record).toContain("# TODO price: low\n");
    expect(record).not.toMatch(/level:\s*\d|Price:/);
  });

  it("names a material without a Type line", () => {
    expect(text()).toContain("# TODO no grades\n");
  });

  it.each(["fine-grade moon tin ammunition", "low-grade moon tin armor"])(
    "fails on the type %s, with its block's id",
    (type) => {
      const { files, failures } = draftOf(
        MATERIAL,
        material("Moon Tin Ammunition", "ITEM", line(type, 2, "1 credit")),
      );
      expect(files.size).toBe(0);
      expect(failures).toEqual([expect.stringMatching(/#rules-2\b/)]);
      expect(failures[0]).not.toContain("moon tin");
    },
  );
});
