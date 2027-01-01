// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { Block, Glyph } from "../../extract/types.ts";
import { FEATURE } from "../../draft/feature.ts";
import {
  draftOf,
  type Line,
  printed,
  recordsOf,
  rules,
  traits,
} from "./helpers-draft.ts";

const CLASS = ["Classes", "Lampwright", "Class Features"];
const at = (path: string[], over: Partial<Block>, ...lines: Line[]) =>
  printed([...CLASS, ...path], { page: "50", ...over }, ...lines);
const feature = (name: string, level?: string) =>
  at([name], level === undefined ? {} : { level }, ...rules("You glow."));
const action = (path: string[], ...actions: Glyph[]) =>
  at(
    path,
    { actions, page: "51" },
    traits("LIGHT"),
    ...rules("Frequency once per day", "It glows."),
  );
const ids = (...blocks: Block[][]) =>
  recordsOf(FEATURE, ...blocks).map((r) => r["id"]);
const text = (markdown: string, page: number) => ({
  origin: "TEXT_ORIGIN_VERBATIM_ORC",
  markdown,
  page,
});

describe("class feature", () => {
  it("[DATA-045] drafts the class and level of a feature", () => {
    expect(recordsOf(FEATURE, feature("Bright Wick", "5"))).toEqual([
      {
        id: "class-feature.bright-wick",
        name: "Bright Wick",
        classFeature: { classId: "class.lampwright", level: 5 },
        rarity: "RARITY_COMMON",
        text: [text("You glow.", 50)],
        provenance: { sourceId: "test-book", page: 50 },
      },
    ]);
  });

  it("[DATA-045] drafts an action inside a feature as a feature of the same level", () => {
    const { files } = draftOf(
      FEATURE,
      feature("Bright Wick", "5"),
      action(["Bright Wick", "Flare"], "one-action", "two-actions"),
    );
    const flare = files.get("class-feature.flare");
    expect(flare).toMatch(/^# TODO actions: \[one-action\], \[two-actions\]\n/);
    expect(flare).toContain("level: 5\n");
    expect(flare).toContain("Frequency once per day");
    expect(flare).toContain("- name: light\n");
  });

  it("[DATA-045] makes one record of a feature and its action of the same name", () => {
    const [record, ...rest] = recordsOf(
      FEATURE,
      feature("Bright Wick", "5"),
      action(["Bright Wick", "Bright Wick"], "one-action"),
    );
    expect(rest).toEqual([]);
    expect(record).toMatchObject({
      id: "class-feature.bright-wick",
      classFeature: { level: 5 },
      traits: [{ name: "light" }],
      text: [
        text("You glow.", 50),
        text("Frequency once per day\n\nIt glows.", 51),
      ],
    });
  });

  it("[DATA-045] notes that it assumes 1st level when no heading prints a level", () => {
    const { files } = draftOf(
      FEATURE,
      feature("Bright Wick", "5"),
      feature("Lamp Oil"),
      printed(
        ["Classes", "Lampwright", "Guilds", "Oil", "Flare"],
        { actions: ["one-action"] },
        traits("LIGHT"),
        ...rules("It glows."),
      ),
    );
    const flare = files.get("class-feature.flare")!;
    expect(flare).toMatch(
      /# TODO level 1 assumed: b\/classes\/lampwright\/guilds\/oil\/flare@p3\n/,
    );
    expect(flare).toContain("classId: class.lampwright\n  level: 1\n");
    expect(files.get("class-feature.lamp-oil")).toMatch(
      /^# TODO level 1 assumed: b\/classes\/lampwright\/class-features\/lamp-oil@p50\n/,
    );
    expect(files.get("class-feature.bright-wick")).not.toContain("assumed");
  });

  it("[DATA-045] notes a named benefit in an action that may be of the subclass around it", () => {
    const benefit = "Bright Trick: You glow more.";
    const { files } = draftOf(
      FEATURE,
      at(
        ["Guild"],
        { level: "1" },
        ...rules("You glow.", "Dim Trick: You glow less."),
      ),
      at(
        ["Guild", "Flare"],
        {},
        traits("LIGHT"),
        ...rules("It glows. Choose one: lamp or oil.", benefit),
      ),
    );
    const flare = files.get("class-feature.flare")!;
    expect(flare).toMatch(
      /^# TODO of the subclass around it\? b\/classes\/lampwright\/class-features\/guild\/flare@p50#rules-3\nid:/,
    );
    expect(flare).toContain(benefit);
    expect(files.get("class-feature.guild")).not.toContain("TODO");
  });

  it("[DATA-045] names features of one name by their class", () => {
    const other = printed(
      ["Classes", "Moth Keeper", "Class Features", "Weapon Expertise"],
      { level: "5" },
      ...rules("You hit."),
    );
    expect(ids(feature("Weapon Expertise", "7"), other)).toEqual([
      "class-feature.weapon-expertise-lampwright",
      "class-feature.weapon-expertise-moth-keeper",
    ]);
  });

  it("[DATA-045] leaves out what every class prints, subclasses and feats", () => {
    expect(
      ids(
        feature("Bright Wick", "5"),
        feature("Ancestry and Background"),
        feature("Attribute Boosts"),
        feature("Initial Proficiencies"),
        feature("Key Terms"),
        feature("Skill Increases", "3"),
        feature("Lampwright Feats"),
        feature("Lampwright Advancement"),
        feature("Lampwright Spells per Day"),
        at(["From the Top"], {}, ...rules("Leadership Skill Lamps")),
        printed(
          ["Classes", "Reading Class Entries", "Class Features", "Skills"],
          {},
          ...rules("Read this."),
        ),
        printed(
          ["Classes", "Lampwright", "Lampwright Feats", "Flare"],
          { entryType: "FEAT", level: "1" },
          traits("LIGHT"),
          ...rules("It glows."),
        ),
        printed(
          ["Classes", "Lampwright", "Lampwright Feats", "Flare", "Glare"],
          {},
          traits("LIGHT"),
          ...rules("It glows."),
        ),
        printed(
          ["Classes", "Flare"],
          {},
          traits("LIGHT"),
          ...rules("It glows."),
        ),
      ),
    ).toEqual(["class-feature.bright-wick"]);
  });

  it("[DATA-045] leaves out boxes and what has a printed type", () => {
    expect(
      ids(
        feature("Bright Wick", "5"),
        at(["Lamps"], {}, { kind: "sidebar", text: "You glow." }),
        at(
          ["Bright Wick", "Oil Lamp"],
          { entryType: "ITEM", level: "1" },
          traits("LIGHT"),
          ...rules("It glows."),
        ),
      ),
    ).toEqual(["class-feature.bright-wick"]);
  });

  it("[DATA-045] notes the headings in a feature that have no record", () => {
    const { files } = draftOf(
      FEATURE,
      feature("Guild", "1"),
      at(["Guild", "Oil"], {}, ...rules("You use oil.")),
      action(["Guild", "Oil", "Flare"], "one-action"),
    );
    expect([...files.keys()]).toEqual([
      "class-feature.guild",
      "class-feature.flare",
    ]);
    expect(files.get("class-feature.guild")).toMatch(
      /^# TODO not drafted: b\/classes\/lampwright\/class-features\/guild\/oil@p50\nid:/,
    );
  });
});
