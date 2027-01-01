// SPDX-License-Identifier: Apache-2.0
// The draft tool and the text check agree: a draft passes as it is written.
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { entriesOf } from "../../corpus-text.ts";
import { TYPES } from "../../draft/cli.ts";
import { draftType } from "../../draft/record.ts";
import type { Json } from "../../load.ts";
import { checkEntity, type EntityReport } from "../../text-check/compare.ts";
import { entityOf } from "../../text-check/stored.ts";
import { type Line, printed, rules, traits } from "../draft/helpers-draft.ts";

// Tests here load modules that start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const table = (...cells: string[][]): Line => ({ kind: "table", cells });
const feat = { entryType: "FEAT", level: "2", page: "31" };
const FAITH = ["Faith", "Deities"];
const MOTH = ["Peoples", "Moth"];
const BAKING = ["Skills", "Skills", "Baking (Con)"];
const CONDITIONS = ["Appendix", "List of Conditions"];
const LAMPS = ["Goods", "Adventuring Gear"];

const BOOK = entriesOf(
  [
    printed(
      ["Feats", "Glow Step"],
      { ...feat, actions: ["one-action"] },
      traits("GENERAL"),
      ...rules(
        "Prerequisites trained in Lamps",
        "Frequency once per hour",
        "Trigger A lamp goes out.",
        "Requirements You hold a lamp.",
        "You step toward the light. You carry a lamp.",
      ),
      { kind: "outcome", text: "Success You arrive.", page: "32" },
    ),
    printed(
      ["Spells", "Lamp Light"],
      {
        entryType: "SPELL",
        level: "3",
        page: "33",
        actions: ["two-actions"],
      },
      traits("LIGHT"),
      ...rules(
        "Traditions arcane, occult",
        "Range 30 feet; Targets 1 lamp",
        "It glows.",
      ),
    ),
    printed(
      ["Gear", "Weapon Traits"],
      { page: "20" },
      ...rules("Glow: It glows.", "Wick: It burns."),
    ),
    printed(
      ["Spells", "Spell Traits", "Glows and Shades"],
      { page: "34" },
      ...rules("A glow ends in a shade."),
    ),
    printed(
      ["Glossary & Index"],
      { page: "90" },
      ...rules(
        "glow (trait) It gives light. 20",
        "sooty (condition) You are black. 40",
        "baking (skill) You bake. 60",
      ),
    ),
    printed(
      [...CONDITIONS, "Sooty"],
      { page: "40" },
      ...rules("You are black all over."),
    ),
    printed(
      [...CONDITIONS, "Sooty", "Wipe Off"],
      { page: "41" },
      ...rules("You wipe it off."),
    ),
    printed(
      [...CONDITIONS, "Hints on Sooty Lamps"],
      { page: "42" },
      { kind: "sidebar", text: "Lamps turn black." },
    ),
    printed(
      ["Classes", "Lampwright", "Class Features", "Warm Hands"],
      { level: "3", page: "50" },
      ...rules("Your hands glow."),
    ),
    printed(
      MOTH,
      { page: "7" },
      ...rules("Moths seek light.", "SIZE: SMALL", "SPEED: 25 FEET", "HP 6"),
      traits("HUMANOID", "MOTH"),
    ),
    printed([...MOTH, "Wings"], { page: "8" }, ...rules("You glide.")),
    printed([...MOTH, "You Might..."], { page: "8" }, ...rules("Hum.")),
    printed(
      [...MOTH, "Moth Heritages"],
      { page: "9" },
      ...rules("Moths differ."),
    ),
    printed(
      [...MOTH, "Moth Heritages", "Dusk Moth"],
      { page: "9" },
      ...rules("You see at dusk."),
    ),
    printed(
      ["Backgrounds", "Baker Background"],
      { page: "10" },
      ...rules("You baked.", "You’re trained in the Baking skill."),
    ),
    printed(
      [...FAITH, "Lumo"],
      { page: "70" },
      ...rules(
        "Lumo keeps lamps.",
        "Edicts light lamps, save oil, and share",
        "Anathema blow out a lamp; waste oil, wicks or time",
        "Divine Attribute Dexterity or Wisdom",
        "Cleric Spells 1st: warm glow, 3rd: lamp light (oil lamps only)",
        "Divine Sanctification can choose holy",
        "Divine Skill Baking",
      ),
    ),
    printed([...FAITH, "Faiths and Philosophies"], { page: "71" }),
    printed(
      [...FAITH, "Wickism"],
      { page: "71" },
      ...rules(
        "All is a wick.",
        "Edicts burn slowly, and trim wicks",
        "Anathema burn both ends",
      ),
    ),
    printed(BAKING, { page: "60" }, ...rules("You bake.")),
    printed([...BAKING, "Kneading"], { page: "61" }, ...rules("Dough rests.")),
    printed(
      [...LAMPS, "Glow Stone"],
      { entryType: "ITEM", level: "1+", page: "20" },
      ...rules(
        "Usage worn; Bulk L",
        "It glows.",
        "Type red; Level 1; Price 5 credits",
        "It is red.",
        "Type big glow stone; Level 3; Price 8 credits",
      ),
    ),
    printed(
      LAMPS,
      { page: "28" },
      ...rules("Lamps burn.", "Horn: It hoots.", "Boxes: They hold oil."),
    ),
    printed(
      [...LAMPS, "Lamps"],
      { page: "30" },
      table(
        ["Item", "Level", "Price", "Bulk", "Hands"],
        ["Horn (Heavy)", "0", "2", "L", "1"],
        ["Horn (Handheld)", "0", "2", "L", "1"],
        ["Box, oil", "0", "2", "L", "1"],
      ),
    ),
  ].flat(),
);

const NAMES: Readonly<Record<string, string[]>> = {
  feat: ["Glow Step"],
  spell: ["Lamp Light"],
  trait: ["Glow", "Wick"],
  condition: ["Sooty"],
  "class-feature": ["Warm Hands"],
  item: [
    "Glow Stone, red",
    "Big glow stone",
    "Horn, heavy",
    "Horn, handheld",
    "Box, oil",
  ],
  ancestry: ["Moth"],
  heritage: ["Dusk Moth"],
  background: ["Baker"],
  deity: ["Lumo"],
  philosophy: ["Wickism"],
  skill: ["Baking"],
};

/** What a draft leaves to its author: a glossary's definition beside a full entry, and a description. */
const LEFT: Readonly<Record<string, string[]>> = {
  condition: ["b/glossary-&-index@p90#rules-2"],
  ancestry: ["b/peoples/moth@p7"],
  deity: ["b/faith/deities/lumo@p70"],
  skill: ["b/glossary-&-index@p90#rules-3"],
};
const left = ({ notStored, unused }: EntityReport): string[] =>
  [...notStored, ...unused].map(({ entry }) => entry);

describe("a draft in the text check", () => {
  it.each(TYPES.map((type) => [type.name, type] as const))(
    "[DATA-044, DATA-045, DATA-049, DATA-050] passes unedited: %s",
    (name, type) => {
      const { files, failures } = draftType(type, BOOK, "test-book");
      expect(failures).toEqual([]);
      const entities = [...files.values()].map((text) =>
        entityOf(parse(text) as Json),
      );
      expect(new Set(entities.map((e) => e.name))).toEqual(
        new Set(NAMES[name]),
      );
      for (const entity of entities) {
        const report = checkEntity(entity, BOOK);
        expect(entity.blocks).not.toEqual([]);
        expect(report.mismatches).toEqual([]);
        expect(left(report)).toEqual(LEFT[name] ?? []);
      }
    },
  );
});
