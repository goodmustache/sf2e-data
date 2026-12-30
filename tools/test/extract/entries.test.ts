// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import {
  assignEntries,
  classFeature,
  parseEntryHeading,
  unknownTypeHeading,
} from "../../extract/entries.ts";
import { dropGeometry } from "../../extract/geometry.ts";
import { joinPage, mergeDropCaps } from "../../extract/join.ts";
import { buildPaths } from "../../extract/paths.ts";
import { readPdf } from "../../extract/pdf/reader.ts";
import type {
  BookEntry,
  BooksConfig,
  OutlineNode,
  Placed,
  ProfileSettings,
  Unit,
} from "../../extract/types.ts";
import { cleanupFixtures, taggedBook, writeFixture } from "../pdf-fixture.ts";

afterEach(cleanupFixtures);

const TYPES = [
  "FEAT",
  "ITEM",
  "SPELL",
  "CANTRIP",
  "CREATURE",
  "HAZARD",
  "STARSHIP",
  "VEHICLE",
];
const settings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.96, chapterTabY: 0.95, footerY: 0.05 },
  styledHeadingFonts: ["FixtureHeading"],
};
const config = {
  books: [],
  profiles: {
    tagged: settings,
    scenario: settings,
    web: settings,
    sheet: settings,
    map: settings,
    excerpt: settings,
  },
  entryTypes: TYPES,
  keepCaps: [],
  reservedHeadings: [],
} as BooksConfig;
const bookEntry = {
  sha256: "0".repeat(64),
  id: "t",
  title: "T",
  kind: "core",
  profile: "tagged",
} as BookEntry;

describe("parseEntryHeading", () => {
  it("[EXTRACT-011] parses name, glyphs, type and level", () => {
    expect(
      parseEntryHeading("QUICK TINKER [one-action] FEAT 2", TYPES),
    ).toEqual({
      name: "QUICK TINKER",
      type: "FEAT",
      level: "2",
      actions: ["one-action"],
    });
  });
  it("[EXTRACT-011] name runs into type", () => {
    expect(parseEntryHeading("GLOWMOTHMACHINECREATURE 9", TYPES)).toMatchObject(
      { name: "GLOWMOTHMACHINE", type: "CREATURE", level: "9" },
    );
  });
  it("[EXTRACT-011] negative and plus levels", () => {
    expect(parseEntryHeading("DUST MOTE CREATURE –1", TYPES)?.level).toBe("-1");
    expect(parseEntryHeading("DUST MOTE CREATURE −1", TYPES)?.level).toBe("-1");
    expect(parseEntryHeading("LAMP FEAT 4+", TYPES)?.level).toBe("4+");
  });
  it("[EXTRACT-011] TO glyph range", () => {
    expect(
      parseEntryHeading(
        "RELIGHT [one-action] TO [three-actions] SPELL 1",
        TYPES,
      ),
    ).toEqual({
      name: "RELIGHT",
      type: "SPELL",
      level: "1",
      actions: ["one-action", "three-actions"],
    });
  });
  it("[EXTRACT-011] OR between two glyphs is stripped like TO, and only there", () => {
    expect(
      parseEntryHeading("RELIGHT [two-actions] OR [one-action] FEAT 1", TYPES),
    ).toEqual({
      name: "RELIGHT",
      type: "FEAT",
      level: "1",
      actions: ["two-actions", "one-action"],
    });
    expect(parseEntryHeading("LEAP OR FEAT 2", TYPES)).toMatchObject({
      name: "LEAP OR",
      type: "FEAT",
    });
  });
  it("[EXTRACT-011] TO or OR needs no space around it between two glyphs", () => {
    expect(
      parseEntryHeading("RELIGHT [one-action]TO[three-actions] SPELL 1", TYPES),
    ).toMatchObject({
      name: "RELIGHT",
      actions: ["one-action", "three-actions"],
    });
    expect(
      parseEntryHeading("RELIGHT [two-actions]OR[one-action] FEAT 1", TYPES),
    ).toMatchObject({
      name: "RELIGHT",
      actions: ["two-actions", "one-action"],
    });
  });
  it("[EXTRACT-011] stray bracket flagged", () => {
    expect(parseEntryHeading("PAUSE [ [free-action] FEAT 1", TYPES)).toEqual({
      name: "PAUSE",
      type: "FEAT",
      level: "1",
      actions: ["free-action"],
      needsReview: ["stray-bracket"],
    });
  });
  it("[EXTRACT-011] an event or obstacle heading is no entry form of its own", () => {
    expect(
      parseEntryHeading("EVENT 2: LAMP RIOT DC 15 DIFFICULTY 3", TYPES),
    ).toBeUndefined();
    expect(
      parseEntryHeading("SLIPPERY STAIRS OBSTACLE 4", TYPES),
    ).toBeUndefined();
  });
  it("[EXTRACT-011] TO is stripped only after a glyph", () => {
    expect(parseEntryHeading("LEAP TO FEAT 2", TYPES)).toMatchObject({
      name: "LEAP TO",
      type: "FEAT",
    });
  });
  it("[EXTRACT-011] TYPE needs a word boundary unless the name is at least 3 letters", () => {
    expect(parseEntryHeading("DEFEAT 2", TYPES)).toBeUndefined();
    expect(parseEntryHeading("GLOWMOTHMACHINECREATURE 9", TYPES)).toMatchObject(
      { name: "GLOWMOTHMACHINE" },
    );
    expect(parseEntryHeading("LAMP FEAT 2", TYPES)).toMatchObject({
      name: "LAMP",
      type: "FEAT",
    });
  });
  it("[EXTRACT-011] level band and class-feature suffix are not entries", () => {
    expect(parseEntryHeading("5TH LEVEL", TYPES)).toBeUndefined();
    expect(parseEntryHeading("BRIGHT TONGUE 19TH", TYPES)).toBeUndefined();
    expect(parseEntryHeading("LANTERN GADGET 3", TYPES)).toBeUndefined();
  });
  it("[EXTRACT-011] unknown TYPE word detected, known and bands excluded", () => {
    expect(unknownTypeHeading("LANTERN GADGET 3", TYPES)).toBe("GADGET");
    expect(unknownTypeHeading("LANTERN FEAT 3", TYPES)).toBeUndefined();
    expect(unknownTypeHeading("SPELL LEVEL 3", TYPES)).toBeUndefined();
    expect(unknownTypeHeading("Lantern Gadget 3", TYPES)).toBeUndefined();
  });
});

const BODY = "This lamp glows when it is dark outside.";
const u = (
  role: string,
  text: string,
  headings: string[],
  extra: Partial<Placed> = {},
): Placed => ({
  pdfPage: 1,
  role,
  structPath: ["Document"],
  text,
  font: "FixtureBody",
  size: 10,
  bbox: [0, 0, 1, 1],
  headings,
  ...extra,
});
const h = (
  role: string,
  text: string,
  headings: string[],
  level: number,
): Placed =>
  u(role, text, headings, {
    font: "FixtureHeading",
    size: 16,
    heading: { level, source: "struct" },
  });
const styledEntry = (text: string, headings: string[]): Placed =>
  u("P", text, headings, { font: "FixtureHeading", size: 12 });

describe("assignEntries prose in a stat-block entry", () => {
  const withProse = (fonts: string[]): ProfileSettings => ({
    ...settings,
    proseFonts: fonts,
  });
  const cfg = (fonts: string[]): BooksConfig => ({
    ...config,
    profiles: { ...config.profiles, tagged: withProse(fonts) },
  });
  const stat = (text: string, extra: Partial<Placed> = {}): Placed =>
    u("P", text, ["S"], { font: "FixtureBold", ...extra });
  const prose = (text: string, extra: Partial<Placed> = {}): Placed =>
    u("P", text, ["S"], { font: "FixtureRegular", ...extra });
  const flags = (us: Placed[], fonts = ["FixtureRegular"]) =>
    assignEntries(us, cfg(fonts), bookEntry).units.map((x) => x.prose === true);

  it("[EXTRACT-007] a vehicle's description between its stat lines is prose, and so is its continuation on the next page", () => {
    const us = [
      styledEntry("LAMP SLED VEHICLE 2", ["S"]),
      stat("Price 100 credits"),
      prose("A sled that glows."),
      stat("Space 10 feet long"),
      stat("Crew 1 pilot"),
      styledEntry("LANTERN CART VEHICLE 3", ["S"]),
      stat("Price 200 credits"),
      prose("A cart that glows."),
      prose("and then dims.", { pdfPage: 2 }),
      stat("Space 12 feet long", { pdfPage: 2 }),
    ];
    expect(flags(us)).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
      false,
      true,
      true,
      false,
    ]);
  });
  it("[EXTRACT-007] an ability's second paragraph in a prose font stays a stat line when it starts in lowercase or on a new page", () => {
    const us = [
      styledEntry("GLOW HAZARD 2", ["S"]),
      stat("Stealth DC 20"),
      prose("and the lamp burns."),
      stat("Reset The lamp relights.", { pdfPage: 2 }),
      prose("It burns again.", { pdfPage: 3 }),
    ];
    expect(flags(us)).toEqual([false, false, false, false, false]);
  });
  it("[EXTRACT-007] a box beside a creature's stat lines is prose through its text (its all-caps title keeps its kind), until the stat lines resume", () => {
    const us = [
      styledEntry("LAMP WARDEN CREATURE 4", ["S"]),
      stat("Perception +9"),
      stat("Melee club +10"),
      prose("LAMP LORE"),
      prose("The wardens tend lamps."),
      stat("Swing [one-action] The warden swings."),
    ];
    expect(flags(us)).toEqual([false, false, false, false, true, false]);
  });
  it("[EXTRACT-007] a paragraph in a prose font after a sentence is an ability's next paragraph, unless it opens with a title", () => {
    const us = [
      styledEntry("GLOW HAZARD 2", ["S"]),
      stat("Stealth DC 20"),
      stat("Routine The lamp relights at dawn."),
      prose("After six rounds it burns out."),
      prose("LAMP LORE The lamp is old."),
    ];
    expect(flags(us)).toEqual([false, false, false, false, true]);
  });
  it('[EXTRACT-007] a capitalised continuation of a stat line that ends in a comma or "and" is not a run start', () => {
    for (const end of [
      "Skills Lamplore +10,",
      "Skills Lamplore +10, Wicks +8, and",
      "Items lamp (",
      "Items lamp;",
    ]) {
      const us = [
        styledEntry("LAMP WARDEN CREATURE 4", ["S"]),
        stat("Perception +9"),
        stat(end),
        prose("Oilcraft +12"),
      ];
      expect(flags(us)).toEqual([false, false, false, false]);
    }
  });
  it("[EXTRACT-007] a title-led paragraph starts a run on a new page and after a sentence, and a banner leaves the run as it was", () => {
    const us = [
      styledEntry("LAMP WARDEN CREATURE 4", ["S"]),
      stat("Swing [one-action] The warden swings."),
      prose("LAMP LORE Wardens tend lamps.", { pdfPage: 2 }),
      prose("LAMP WARDEN"),
      prose("The lamps burn.", { pdfPage: 3 }),
      stat("Snuff [one-action] The warden snuffs a lamp."),
      prose("LAMP WARDEN"),
    ];
    expect(flags(us)).toEqual([false, false, true, false, true, false, false]);
  });
  it("[EXTRACT-007] a boxed entry between the paragraphs of a run ends the run", () => {
    const us = [
      styledEntry("LAMP SLED VEHICLE 2", ["S"]),
      stat("Price 100 credits"),
      prose("A sled that glows."),
      u("P", "LANTERN CART VEHICLE 3", ["S"], {
        font: "FixtureHeading",
        size: 12,
        sidebar: "Box",
      }),
      prose("and then dims."),
    ];
    expect(flags(us)).toEqual([false, false, true, false, false]);
  });
  it("[EXTRACT-007] a hazard's description line is prose when it is set in a prose font", () => {
    const us = [
      styledEntry("GLOW HAZARD 2", ["S"]),
      stat("Stealth DC 20"),
      prose("A lamp hangs in the dark."),
      stat("Disable DC 22"),
    ];
    expect(flags(us)).toEqual([false, false, true, false]);
  });
  it("[EXTRACT-007] no prose font is configured: every body unit stays a stat line, and a non-stat entry is never prose", () => {
    const stats = [
      styledEntry("LAMP SLED VEHICLE 2", ["S"]),
      stat("Price 100 credits"),
      prose("A sled that glows."),
    ];
    expect(flags(stats, [])).toEqual([false, false, false]);
    const feat = [
      styledEntry("QUICK TINKER FEAT 2", ["S"]),
      prose("You tinker."),
    ];
    expect(flags(feat)).toEqual([false, false]);
  });
});

describe("classFeature", () => {
  it("[EXTRACT-011] a class-feature level suffix is stripped, printed bare or in parentheses", () => {
    expect(classFeature("Bright Tongue 19th")).toEqual({
      name: "Bright Tongue",
      level: "19",
    });
    expect(classFeature("Bright Tongue (19th)")).toEqual({
      name: "Bright Tongue",
      level: "19",
    });
  });
});

describe("assignEntries", () => {
  it("[EXTRACT-011] styled entry heading gets entryPath and owns following units", () => {
    const r = assignEntries(
      [
        h("H1", "HAZARDS", ["Hazards"], 1),
        styledEntry("GLOWMOTH SWARM [two-actions] CREATURE 3", ["Hazards"]),
        u("P", BODY, ["Hazards"]),
        h("H2", "NEXT", ["Hazards", "Next"], 2),
        u("P", BODY, ["Hazards", "Next"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[1]?.entry).toEqual({
      name: "GLOWMOTH SWARM",
      type: "CREATURE",
      level: "3",
      actions: ["two-actions"],
    });
    expect(r.units[1]?.entryPath).toEqual(["Hazards", "Glowmoth Swarm"]);
    expect(r.units[2]?.entry?.name).toBe("GLOWMOTH SWARM");
    expect(r.units[2]?.entryPath).toEqual(["Hazards", "Glowmoth Swarm"]);
    expect(r.units[3]?.entry).toBeUndefined();
    expect(r.units[4]?.entryPath).toEqual(["Hazards", "Next"]);
  });
  it("[EXTRACT-019] [EXTRACT-020] a map page closes the open entry: its labels and the text after it are outside the entry", () => {
    const r = assignEntries(
      [
        styledEntry("A FEAT 1", ["S"]),
        u("P", BODY, ["S"]),
        u("MapLabel", "Lamp Hall", ["S"], { pdfPage: 2 }),
        u("MapLabel", "WICK FEAT 2", ["S"], {
          pdfPage: 2,
          font: "FixtureHeading",
          size: 12,
        }),
        u("P", BODY, ["S"], { pdfPage: 3 }),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entry?.name)).toEqual([
      "A",
      "A",
      undefined,
      undefined,
      undefined,
    ]);
    expect(r.units.slice(2).map((x) => x.entryPath)).toEqual([
      ["S"],
      ["S"],
      ["S"],
    ]);
  });
  it("[EXTRACT-030] [EXTRACT-011] a badge closes the open entry", () => {
    const r = assignEntries(
      [
        styledEntry("A FEAT 1", ["S"]),
        u("P", BODY, ["S"]),
        u("Badge", "HP 10", ["S"]),
        u("P", BODY, ["S"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entry?.name)).toEqual([
      "A",
      "A",
      undefined,
      undefined,
    ]);
    expect(r.units.slice(2).map((x) => x.entryPath)).toEqual([["S"], ["S"]]);
  });
  it("[EXTRACT-030] [EXTRACT-011] a badge in a box closes neither the box's entry nor the one open before the box", () => {
    const boxed = { sidebar: "Lamp Box" };
    const r = assignEntries(
      [
        styledEntry("A FEAT 1", ["S"]),
        { ...styledEntry("B FEAT 2", ["S", "Lamp Box"]), ...boxed },
        u("Badge", "HP 10", ["S", "Lamp Box"], boxed),
        u("P", BODY, ["S", "Lamp Box"], boxed),
        u("P", BODY, ["S"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entry?.name)).toEqual([
      "A",
      "B",
      "B",
      "B",
      "A",
    ]);
  });
  it("[EXTRACT-011] a next entry ends the previous one", () => {
    const r = assignEntries(
      [
        styledEntry("A FEAT 1", ["S"]),
        u("P", BODY, ["S"]),
        styledEntry("B FEAT 2", ["S"]),
        u("P", BODY, ["S"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entry?.name)).toEqual(["A", "A", "B", "B"]);
  });
  it("[EXTRACT-011] inline bold runs, captions and non-styled paragraphs are never entries", () => {
    const r = assignEntries(
      [
        u("P", "TINKER FEAT 2", ["S"]),
        u("Caption", "LAMP FEAT 2", ["S"], {
          font: "FixtureHeading",
          size: 16,
        }),
        u("P", "LAMP FEAT 2", ["S"], { cells: [["LAMP FEAT 2"]] }),
      ],
      config,
      bookEntry,
    );
    expect(r.units.every((x) => x.entry === undefined)).toBe(true);
    expect(r.units.map((x) => x.entryPath)).toEqual([["S"], ["S"], ["S"]]);
  });
  it("[EXTRACT-011] unknown TYPE reported and starts a section, not an entry body", () => {
    const r = assignEntries(
      [
        styledEntry("LAMP FEAT 1", ["S"]),
        u("P", BODY, ["S"]),
        h("H2", "LANTERN GADGET 3", ["S", "Lantern Gadget 3"], 2),
        u("P", BODY, ["S", "Lantern Gadget 3"]),
      ],
      config,
      bookEntry,
    );
    expect(r.unknownTypes).toEqual(["GADGET"]);
    expect(r.units[3]?.entry).toBeUndefined();
  });
  it("[EXTRACT-011] class-feature suffix stays a section heading with level set", () => {
    const us: Unit[] = [
      {
        pdfPage: 1,
        role: "H1",
        structPath: ["Document"],
        text: "BRIGHT TONGUE 19TH",
        font: "FixtureHeading",
        size: 16,
        bbox: [0, 0, 1, 1],
      },
      {
        pdfPage: 1,
        role: "H2",
        structPath: ["Document"],
        text: "5TH LEVEL",
        font: "FixtureHeading",
        size: 16,
        bbox: [0, 0, 1, 1],
      },
    ];
    const r = assignEntries(
      buildPaths(us, [], config, bookEntry),
      config,
      bookEntry,
    );
    expect(r.units.every((x) => x.entry === undefined)).toBe(true);
    expect(r.units[0]?.headings).toEqual(["Bright Tongue"]);
    expect(r.units[0]?.level).toBe("19");
    expect(r.units[1]?.level).toBeUndefined();
  });
  it("[EXTRACT-011] a creature merges with an H2 its name extends, and nests under an H2 that extends its name", () => {
    const a = assignEntries(
      [
        h(
          "H2",
          "GLOWMOTH (LAMP MOTH)",
          ["Bestiary", "Glowmoth (Lamp Moth)"],
          2,
        ),
        styledEntry("GLOWMOTH CREATURE 1", [
          "Bestiary",
          "Glowmoth (Lamp Moth)",
        ]),
        u("P", BODY, ["Bestiary", "Glowmoth (Lamp Moth)"]),
      ],
      config,
      bookEntry,
    );
    expect(a.units.map((x) => x.entryPath)).toEqual([
      ["Bestiary", "Glowmoth (Lamp Moth)"],
      ["Bestiary", "Glowmoth (Lamp Moth)", "Glowmoth"],
      ["Bestiary", "Glowmoth (Lamp Moth)", "Glowmoth"],
    ]);
    const b = assignEntries(
      [
        h("H2", "KITEFIN", ["Bestiary", "Kitefin"], 2),
        styledEntry("KITEFIN ELDER CREATURE 5", ["Bestiary", "Kitefin"]),
      ],
      config,
      bookEntry,
    );
    expect(b.units[1]?.entryPath).toEqual(["Bestiary", "Kitefin Elder"]);
  });
  it("[EXTRACT-011] a heading with two or more stat blocks under it is a family level: no merge, its stat blocks nest under it", () => {
    const r = assignEntries(
      [
        h("H2", "KORUVI", ["B", "Koruvi"], 2),
        styledEntry("KORUVI ENDLING CREATURE 3", ["B", "Koruvi"]),
        u("P", BODY, ["B", "Koruvi"]),
        styledEntry("KORUVI ELDER CREATURE 5", ["B", "Koruvi"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Koruvi"],
      ["B", "Koruvi", "Koruvi Endling"],
      ["B", "Koruvi", "Koruvi Endling"],
      ["B", "Koruvi", "Koruvi Elder"],
    ]);
    const s = assignEntries(
      [
        h("H2", "SQUOX", ["B", "Squox"], 2),
        u("P", BODY, ["B", "Squox"]),
        styledEntry("SQUOX CREATURE 1", ["B", "Squox"]),
        u("P", BODY, ["B", "Squox"]),
        styledEntry("TRAINED SQUOX CREATURE 2", ["B", "Squox"]),
        u("P", BODY, ["B", "Squox"]),
        h("H2", "AFTER", ["B", "After"], 2),
        styledEntry("AFTER CREATURE 4", ["B", "After"]),
      ],
      config,
      bookEntry,
    );
    expect(s.units.map((x) => x.entryPath)).toEqual([
      ["B", "Squox"],
      ["B", "Squox"],
      ["B", "Squox", "Squox"],
      ["B", "Squox", "Squox"],
      ["B", "Squox", "Trained Squox"],
      ["B", "Squox", "Trained Squox"],
      ["B", "After"],
      ["B", "After"],
    ]);
  });
  it("[EXTRACT-011] stat blocks under a later heading do not make the heading before it a family", () => {
    const r = assignEntries(
      [
        h("H2", "SQUOX", ["B", "Squox"], 2),
        styledEntry("SQUOX CREATURE 1", ["B", "Squox"]),
        h("H2", "OTHER", ["B", "Other"], 2),
        styledEntry("OTHER CREATURE 2", ["B", "Other"]),
        styledEntry("SQUOX CREATURE 3", ["B", "Other"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[1]?.entryPath).toEqual(["B", "Squox"]);
    expect(r.units[4]?.entryPath).toEqual(["B", "Other", "Squox"]);
  });
  it("[EXTRACT-011] a rename merge never renames an earlier entry under the level", () => {
    const r = assignEntries(
      [
        h("H2", "KORUVI", ["B", "Koruvi"], 2),
        styledEntry("MOTE ITEM 1", ["B", "Koruvi"]),
        u("P", BODY, ["B", "Koruvi"]),
        styledEntry("KORUVI ENDLING CREATURE 3", ["B", "Koruvi"]),
        u("P", BODY, ["B", "Koruvi"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Koruvi"],
      ["B", "Koruvi", "Mote"],
      ["B", "Koruvi", "Mote"],
      ["B", "Koruvi Endling"],
      ["B", "Koruvi Endling"],
    ]);
  });
  it("[EXTRACT-011] a stat block in a box is an entry at the box path, merged with a box title it extends, ending with the box", () => {
    const box = ["T", "Frames", "Bulwark"];
    const r = assignEntries(
      [
        styledEntry("LAMP FEAT 1", ["T", "Frames"]),
        u("P", BODY, ["T", "Frames"]),
        u("P", "BULWARK", box, {
          sidebar: "Bulwark",
          font: "FixtureHeading",
          size: 16,
          heading: { level: 3, source: "sidebar" },
        }),
        u("P", BODY, box, { sidebar: "Bulwark" }),
        u("P", "BULWARK FRAME STARSHIP 1", box, {
          sidebar: "Bulwark",
          font: "FixtureHeading",
          size: 12,
        }),
        u("P", BODY, box, { sidebar: "Bulwark" }),
        u("P", BODY, ["T", "Frames"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => [x.entry?.name, x.entryPath])).toEqual([
      ["LAMP", ["T", "Frames", "Lamp"]],
      ["LAMP", ["T", "Frames", "Lamp"]],
      [undefined, ["T", "Frames", "Bulwark Frame"]],
      [undefined, ["T", "Frames", "Bulwark Frame"]],
      ["BULWARK FRAME", ["T", "Frames", "Bulwark Frame"]],
      ["BULWARK FRAME", ["T", "Frames", "Bulwark Frame"]],
      ["LAMP", ["T", "Frames", "Lamp"]],
    ]);
  });
  it("[EXTRACT-011] a boxed stat block named apart from its box nests under the box title", () => {
    const box = ["T", "Lamp Lore"];
    const r = assignEntries(
      [
        u("P", "LAMP LORE", box, {
          sidebar: "Lamp Lore",
          font: "FixtureHeading",
          size: 16,
          heading: { level: 2, source: "sidebar" },
        }),
        u("P", "GLOWMOTH CREATURE 1", box, {
          sidebar: "Lamp Lore",
          font: "FixtureHeading",
          size: 12,
        }),
        u("P", BODY, box, { sidebar: "Lamp Lore" }),
        u("P", BODY, ["T"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => [x.entry?.name, x.entryPath])).toEqual([
      [undefined, ["T", "Lamp Lore"]],
      ["GLOWMOTH", ["T", "Lamp Lore", "Glowmoth"]],
      ["GLOWMOTH", ["T", "Lamp Lore", "Glowmoth"]],
      [undefined, ["T"]],
    ]);
  });
  it("[EXTRACT-011] a boxed stat block whose box title extends its name nests under the title", () => {
    const box = ["T", "Glowmoth Statistics"];
    const r = assignEntries(
      [
        u("P", "GLOWMOTH STATISTICS", box, {
          sidebar: "Glowmoth Statistics",
          font: "FixtureHeading",
          size: 16,
          heading: { level: 2, source: "sidebar" },
        }),
        u("P", "GLOWMOTH CREATURE 1", box, {
          sidebar: "Glowmoth Statistics",
          font: "FixtureHeading",
          size: 12,
        }),
        u("P", BODY, box, { sidebar: "Glowmoth Statistics" }),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      box,
      [...box, "Glowmoth"],
      [...box, "Glowmoth"],
    ]);
  });
  it("[EXTRACT-011] a boxed entry ends at a heading inside its box", () => {
    const box = ["T", "Lamp Lore"];
    const r = assignEntries(
      [
        u("P", "LAMP LORE", box, {
          sidebar: "Lamp Lore",
          font: "FixtureHeading",
          size: 16,
          heading: { level: 2, source: "sidebar" },
        }),
        u("P", "GLOWMOTH CREATURE 1", box, {
          sidebar: "Lamp Lore",
          font: "FixtureHeading",
          size: 12,
        }),
        u("P", BODY, box, { sidebar: "Lamp Lore" }),
        u("P", "TAMING", [...box, "Taming"], {
          sidebar: "Lamp Lore",
          font: "FixtureHeading",
          size: 14,
          heading: { level: 3, source: "styled" },
        }),
        u("P", BODY, [...box, "Taming"], { sidebar: "Lamp Lore" }),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => [x.entry?.name, x.entryPath])).toEqual([
      [undefined, box],
      ["GLOWMOTH", [...box, "Glowmoth"]],
      ["GLOWMOTH", [...box, "Glowmoth"]],
      [undefined, [...box, "Taming"]],
      [undefined, [...box, "Taming"]],
    ]);
  });
  it("[EXTRACT-030] an open entry closes at a unit with an empty path or another first level", () => {
    const r = assignEntries(
      [
        styledEntry("LAMP FEAT 1", ["A", "S"]),
        u("P", BODY, ["A", "S"]),
        u("P", BODY, []),
        styledEntry("WICK FEAT 1", ["A", "S"]),
        u("P", BODY, ["B"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => [x.entry?.name, x.entryPath])).toEqual([
      ["LAMP", ["A", "S", "Lamp"]],
      ["LAMP", ["A", "S", "Lamp"]],
      [undefined, []],
      ["WICK", ["A", "S", "Wick"]],
      [undefined, ["B"]],
    ]);
  });
  it("[EXTRACT-011] an entry equal to the heading above merges under a prefix-related family heading", () => {
    const r = assignEntries(
      [
        h("H2", "KORUVI", ["B", "Koruvi"], 2),
        h("H3", "KORUVI ENDLING", ["B", "Koruvi", "Koruvi Endling"], 3),
        styledEntry("KORUVI ENDLING CREATURE 3", [
          "B",
          "Koruvi",
          "Koruvi Endling",
        ]),
        u("P", BODY, ["B", "Koruvi", "Koruvi Endling"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[2]?.entryPath).toEqual(["B", "Koruvi", "Koruvi Endling"]);
    expect(r.units[3]?.entryPath).toEqual(["B", "Koruvi", "Koruvi Endling"]);
  });
  it("[EXTRACT-011] a merge that renames a level gives the heading and the units below it the merged path, and no other unit", () => {
    const r = assignEntries(
      [
        h("H2", "ALPHA", ["B", "Alpha"], 2),
        u("P", BODY, ["B", "Alpha"]),
        h("H2", "KORUVI", ["B", "Koruvi"], 2),
        u("P", BODY, ["B", "Koruvi"]),
        styledEntry("KORUVI ENDLING CREATURE 3", ["B", "Koruvi"]),
        u("P", BODY, ["B", "Koruvi"]),
        h("H2", "AFTER", ["B", "After"], 2),
        u("P", BODY, ["B", "After"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Alpha"],
      ["B", "Alpha"],
      ["B", "Koruvi Endling"],
      ["B", "Koruvi Endling"],
      ["B", "Koruvi Endling"],
      ["B", "Koruvi Endling"],
      ["B", "After"],
      ["B", "After"],
    ]);
  });
  it("[EXTRACT-011] a merge that differs from the level only in case keeps the printed level's casing", () => {
    const r = assignEntries(
      [
        h("H2", "Glow Lens", ["Gear", "Glow Lens"], 2),
        u("P", BODY, ["Gear", "Glow Lens"]),
        styledEntry("GLOW LENS ITEM 4", ["Gear", "Glow Lens"]),
        u("P", BODY, ["Gear", "Glow Lens"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["Gear", "Glow Lens"],
      ["Gear", "Glow Lens"],
      ["Gear", "Glow Lens"],
      ["Gear", "Glow Lens"],
    ]);
    const k = assignEntries(
      [
        h("H2", "GlowLens", ["Gear", "GlowLens"], 2),
        styledEntry("GLOWLENS ITEM 4", ["Gear", "GlowLens"]),
      ],
      config,
      bookEntry,
    );
    expect(k.units[1]?.entryPath).toEqual(["Gear", "GlowLens"]);
  });
  it("[EXTRACT-011] a renamed level also renames the sub-headings and later entries under it, until the level closes", () => {
    const r = assignEntries(
      [
        h("H2", "ZORP", ["B", "Zorp"], 2),
        styledEntry("ZORP PRIME CREATURE 9", ["B", "Zorp"]),
        u("P", BODY, ["B", "Zorp"]),
        h("H3", "ZORP SIDEBAR", ["B", "Zorp", "Zorp Sidebar"], 3),
        u("P", BODY, ["B", "Zorp", "Zorp Sidebar"]),
        h("H2", "NEXT", ["B", "Next"], 2),
        u("P", BODY, ["B", "Next"]),
        h("H2", "ZORP", ["B", "Zorp"], 2),
        u("P", BODY, ["B", "Zorp"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime", "Zorp Sidebar"],
      ["B", "Zorp Prime", "Zorp Sidebar"],
      ["B", "Next"],
      ["B", "Next"],
      ["B", "Zorp"],
      ["B", "Zorp"],
    ]);
  });
  it("[EXTRACT-011] a sidebar under the level before the entry is renamed too, and a stray caption does not end the rename", () => {
    const r = assignEntries(
      [
        h("H2", "ZORP", ["B", "Zorp"], 2),
        u("P", BODY, ["B", "Zorp", "Box"], { sidebar: "Box" }),
        styledEntry("ZORP PRIME CREATURE 9", ["B", "Zorp"]),
        u("Caption", "A lamp", ["B"]),
        h("H3", "ZORP SIDEBAR", ["B", "Zorp", "Zorp Sidebar"], 3),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime", "Box"],
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime", "Zorp Sidebar"],
    ]);
  });
  it("[EXTRACT-011] a second entry under a renamed level closes the first entry's level, not the old one", () => {
    const r = assignEntries(
      [
        h("H2", "KORUVI", ["B", "Koruvi"], 2),
        styledEntry("KORUVI ENDLING CREATURE 3", ["B", "Koruvi"]),
        u("P", BODY, ["B", "Koruvi"]),
        styledEntry("ELDER KORUVI FEAT 5", ["B", "Koruvi"]),
        u("P", BODY, ["B", "Koruvi"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Koruvi Endling"],
      ["B", "Koruvi Endling"],
      ["B", "Koruvi Endling"],
      ["B", "Elder Koruvi"],
      ["B", "Elder Koruvi"],
    ]);
  });
  it("[EXTRACT-011] a repeated level heading before the entry is renamed with the first", () => {
    const r = assignEntries(
      [
        h("H2", "ZORP", ["B", "Zorp"], 2),
        u("P", BODY, ["B", "Zorp"]),
        h("H2", "ZORP", ["B", "Zorp"], 2),
        styledEntry("ZORP PRIME CREATURE 9", ["B", "Zorp"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime"],
      ["B", "Zorp Prime"],
    ]);
  });
  it("[EXTRACT-011] an entry extending its level keeps the level's printed casing; a level extending the entry stays its own level", () => {
    const longer = assignEntries(
      [
        h("H2", "AAC Vigil (Mk 2)", ["B", "AAC Vigil (Mk 2)"], 2),
        styledEntry("AAC VIGIL STARSHIP 3", ["B", "AAC Vigil (Mk 2)"]),
      ],
      config,
      bookEntry,
    );
    expect(longer.units.map((x) => x.entryPath)).toEqual([
      ["B", "AAC Vigil (Mk 2)"],
      ["B", "AAC Vigil (Mk 2)", "AAC Vigil"],
    ]);
    const shorter = assignEntries(
      [
        h("H2", "AAC Vigil", ["B", "AAC Vigil"], 2),
        styledEntry("AAC VIGIL ELITE STARSHIP 3", ["B", "AAC Vigil"]),
      ],
      config,
      bookEntry,
    );
    expect(shorter.units.map((x) => x.entryPath)).toEqual([
      ["B", "AAC Vigil Elite"],
      ["B", "AAC Vigil Elite"],
    ]);
  });
  it("[EXTRACT-011] a typed entry closes the previous entry instead of nesting under it", () => {
    const r = assignEntries(
      [
        h("H2", "KORUVI", ["B", "Koruvi"], 2),
        h("H3", "KORUVI ENDLING", ["B", "Koruvi", "Koruvi Endling"], 3),
        styledEntry("KORUVI ENDLING CREATURE 3", [
          "B",
          "Koruvi",
          "Koruvi Endling",
        ]),
        u("P", BODY, ["B", "Koruvi", "Koruvi Endling"]),
        styledEntry("ELDER KORUVI FEAT 5", ["B", "Koruvi", "Koruvi Endling"]),
        u("P", BODY, ["B", "Koruvi", "Koruvi Endling"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[4]?.entryPath).toEqual(["B", "Koruvi", "Elder Koruvi"]);
    expect(r.units[5]?.entryPath).toEqual(["B", "Koruvi", "Elder Koruvi"]);
  });
  it("[EXTRACT-011] a stat block named like a level further up its path nests in place, keeping the levels in between", () => {
    const r = assignEntries(
      [
        h("H2", "KORUVI ENDLING", ["B", "Koruvi Endling"], 2),
        h("H3", "HABITAT", ["B", "Koruvi Endling", "Habitat"], 3),
        styledEntry("KORUVI ENDLING CREATURE 3", [
          "B",
          "Koruvi Endling",
          "Habitat",
        ]),
        u("P", BODY, ["B", "Koruvi Endling", "Habitat"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units.map((x) => x.entryPath)).toEqual([
      ["B", "Koruvi Endling"],
      ["B", "Koruvi Endling", "Habitat"],
      ["B", "Koruvi Endling", "Habitat", "Koruvi Endling"],
      ["B", "Koruvi Endling", "Habitat", "Koruvi Endling"],
    ]);
  });
  it("[EXTRACT-011] an entry of any type named like the level directly above it takes that level", () => {
    const r = assignEntries(
      [
        h("H2", "GLOW LENS", ["Gear", "Glow Lens"], 2),
        styledEntry("GLOW LENS ITEM 4", ["Gear", "Glow Lens"]),
        u("P", BODY, ["Gear", "Glow Lens"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[1]?.entry?.type).toBe("ITEM");
    expect(r.units[1]?.entryPath).toEqual(["Gear", "Glow Lens"]);
    expect(r.units[2]?.entryPath).toEqual(["Gear", "Glow Lens"]);
  });
  it("[EXTRACT-011] a family heading at path depth 3 still dedupes", () => {
    const r = assignEntries(
      [
        h("H2", "KORUVI", ["Bestiary", "Creatures", "Koruvi"], 3),
        styledEntry("KORUVI ENDLING CREATURE 3", [
          "Bestiary",
          "Creatures",
          "Koruvi",
        ]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[1]?.entryPath).toEqual([
      "Bestiary",
      "Creatures",
      "Koruvi Endling",
    ]);
  });
  it("[EXTRACT-011] a styled-P subheading under the family heading blocks dedupe", () => {
    const third = u("P", "GLOWMOTH FORM", ["A", "Glowmoth", "Glowmoth Form"], {
      font: "FixtureHeading",
      size: 16,
      heading: { level: 3, source: "styled" },
    });
    const r = assignEntries(
      [
        third,
        styledEntry("GLOWMOTH CREATURE 1", ["A", "Glowmoth", "Glowmoth Form"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[1]?.entryPath).toEqual([
      "A",
      "Glowmoth",
      "Glowmoth Form",
      "Glowmoth",
    ]);
  });
  it("[EXTRACT-011] an unknown-TYPE styled P without heading ends the entry", () => {
    const r = assignEntries(
      [
        styledEntry("LAMP FEAT 1", ["S"]),
        styledEntry("LANTERN GADGET 3", ["S"]),
        u("P", BODY, ["S"]),
      ],
      config,
      bookEntry,
    );
    expect(r.unknownTypes).toEqual(["GADGET"]);
    expect(r.units[2]?.entry).toBeUndefined();
  });
  it("[EXTRACT-011] feats never dedupe", () => {
    const r = assignEntries(
      [
        h("H1", "KNIGHT OF THE LAMP", ["Knight of the Lamp"], 1),
        styledEntry("KNIGHT OF THE LAMP DEDICATION FEAT 2", [
          "Knight of the Lamp",
        ]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[1]?.entryPath).toEqual([
      "Knight of the Lamp",
      "Knight of the Lamp Dedication",
    ]);
  });
  it("[EXTRACT-011] intervening H3 blocks dedupe", () => {
    const r = assignEntries(
      [
        h("H2", "GLOWMOTH", ["B", "Glowmoth"], 2),
        h("H3", "GLOWMOTH FORM", ["B", "Glowmoth", "Glowmoth Form"], 3),
        styledEntry("GLOWMOTH CREATURE 1", ["B", "Glowmoth", "Glowmoth Form"]),
      ],
      config,
      bookEntry,
    );
    expect(r.units[2]?.entryPath).toEqual([
      "B",
      "Glowmoth",
      "Glowmoth Form",
      "Glowmoth",
    ]);
  });
  it("[EXTRACT-011] fixture integration: glowmoth swarm entry path", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    const units: Unit[] = doc.pages.flatMap((page) => {
      const { kept } = dropGeometry(page, settings, { map: false });
      return mergeDropCaps(joinPage(page, kept, settings));
    });
    const fixtureFonts = [
      ...new Set(units.filter((x) => x.size >= 12).map((x) => x.font)),
    ];
    const cfg = {
      ...config,
      profiles: {
        ...config.profiles,
        tagged: { ...settings, styledHeadingFonts: fixtureFonts },
      },
    } as BooksConfig;
    const outline: OutlineNode[] = doc.outline;
    const placed = buildPaths(units, outline, cfg, bookEntry);
    const r = assignEntries(placed, cfg, bookEntry);
    const swarm = r.units.find((x) => x.entry?.name === "GLOWMOTH SWARM");
    expect(swarm?.entryPath).toEqual([
      "Hazard Appendix",
      "List of Hazards",
      "Glowmoth Swarm",
    ]);
    expect(swarm?.entry).toMatchObject({
      type: "CREATURE",
      level: "3",
      actions: ["two-actions"],
    });
    const tinker = r.units.find((x) => x.entry?.name === "QUICK TINKER");
    expect(tinker?.entry).toMatchObject({
      type: "FEAT",
      level: "2",
      actions: ["one-action"],
    });
    expect(
      r.units.find(
        (x) => x.text === "A cloud of drifting lights clings to lanterns.",
      )?.entry?.name,
    ).toBe("GLOWMOTH SWARM");
  });
});

describe("assignEntries printed level lines", () => {
  const ol: OutlineNode[] = [
    {
      title: "Chapter 1: Lamp Basics",
      pdfPage: 2,
      children: [{ title: "Lamp Feats", pdfPage: 2, children: [] }],
    },
  ];
  const u = (role: string, text: string, extra: Partial<Unit> = {}): Unit => ({
    pdfPage: 2,
    role,
    structPath: ["Document"],
    text,
    font: "FixtureBody",
    size: 10,
    bbox: [0, 0, 1, 1],
    ...extra,
  });
  const body = "This lamp glows when it is dark outside.";
  const run = (): ReturnType<typeof assignEntries>["units"] => {
    const placed = buildPaths(
      [
        u("P", "LAMP BASICS", { font: "FixtureHeading", size: 24 }),
        u("H1", "LAMP FEATS", { font: "FixtureHeading", size: 16 }),
        u("P", "GLOW BRIGHTLY FEAT 1", { font: "FixtureHeading", size: 14 }),
        u("P", body),
        u("P", "5TH LEVEL", { font: "FixtureLevel" }),
        u("P", "GLOW DIMLY FEAT 5", { font: "FixtureHeading", size: 14 }),
        u("P", body),
      ],
      ol,
      config,
      bookEntry,
    );
    return assignEntries(placed, config, bookEntry).units;
  };

  it("[EXTRACT-011] a feat's path gains the level segment, and the level line is not the previous feat's body", () => {
    const units = run();
    const dimly = units.find((x) => x.text === "GLOW DIMLY FEAT 5");
    expect(dimly?.entryPath).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "5th Level",
      "Glow Dimly",
    ]);
    const level = units.find((x) => x.text === "5TH LEVEL");
    expect(level?.entry).toBeUndefined();
    expect(level?.entryPath).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "5th Level",
    ]);
    const bright = units.find((x) => x.text === "GLOW BRIGHTLY FEAT 1");
    expect(bright?.entryPath).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "Glow Brightly",
    ]);
  });
});
