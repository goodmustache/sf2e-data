// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { DEITY, PHILOSOPHY } from "../../draft/deity.ts";
import {
  draftOf,
  type Line,
  printed,
  recordsOf,
  rules,
} from "./helpers-draft.ts";

const HEAD = ["Faith", "Deities"];
const LINES = [
  "Lord of Lamps",
  "Lumo keeps lamps.",
  "Areas of Concern lamps, wicks",
  "Edicts light lamps, save oil, and share",
  "Anathema blow out a lamp",
  "Divine Attribute Dexterity or Wisdom",
  "DEVOTEE BENEFITS",
  "Cleric Spells 1st: warm glow, 3rd: lamp light",
  "Divine Font heal",
  "Divine Sanctification can choose holy",
  "Divine Skill Baking or Wick Work",
  "Domains oil",
];
const lumo = (...lines: string[]) =>
  printed([...HEAD, "Lumo"], { page: "7" }, ...rules(...lines));
const FAITHS = printed(
  [...HEAD, "Faiths and Philosophies"],
  { page: "9" },
  ...rules("Some follow ideas."),
);
const deityWith = (from: string, to: string) => {
  const lines = LINES.map((line) => (line.startsWith(from) ? to : line));
  const file = [...draftOf(DEITY, lumo(...lines), FAITHS).files.values()][0]!;
  return {
    body: recordsOf(DEITY, lumo(...lines), FAITHS)[0]!["deity"] as Record<
      string,
      unknown
    >,
    todo: file.split("\n").filter((line) => line.startsWith("# TODO")),
  };
};
const verbatim = (markdown: string, page = 7) => ({
  origin: "TEXT_ORIGIN_VERBATIM_ORC",
  markdown,
  page,
});

describe("deity", () => {
  const ASTERISK = "Favored Weapon stick or old lamp*";
  const asterisked = (
    line: string,
    ...more: Parameters<typeof draftOf>[1][]
  ) => {
    const [file] = [
      ...draftOf(DEITY, lumo(...LINES, line), ...more, FAITHS).files.values(),
    ];
    return {
      text: file!.slice(file!.indexOf("\ntext:")),
      todo: file!.split("\n").filter((of) => /^# TODO asterisk/.test(of)),
    };
  };
  const boxed = (name: string, text: string) =>
    printed([...HEAD, name], { page: "8" }, { kind: "sidebar", text });

  it("[DATA-052] names the footnote of a favored weapon instead of its asterisk", () => {
    const notes = [
      boxed("Oil", "Oil burns."),
      boxed("Old Lamps", "An asterisk (*) marks an old lamp."),
    ];
    const second = asterisked(ASTERISK, ...notes);
    expect(second.todo).toEqual([
      "# TODO asterisk: favored weapon 2, explained in b/faith/deities/old-lamps@p8#sidebar-1",
    ]);
    expect(second.text).toContain("Favored Weapon stick or old lamp\n");
    expect(
      asterisked("Favored Weapon old lamp* or stick", ...notes).todo,
    ).toEqual([
      "# TODO asterisk: favored weapon 1, explained in b/faith/deities/old-lamps@p8#sidebar-1",
    ]);
    expect(asterisked("Favored Weapon stick or lamp", ...notes).todo).toEqual(
      [],
    );
  });

  it("[DATA-052] says so when the footnote isn't among the deities", () => {
    const elsewhere = printed(
      ["Faith", "Lamps", "Old Lamps"],
      { page: "8" },
      { kind: "sidebar", text: "An asterisk (*) marks an old lamp." },
    );
    const { text, todo } = asterisked(ASTERISK, elsewhere);
    expect(todo).toEqual([
      "# TODO asterisk: favored weapon 2, footnote not found",
    ]);
    expect(text).not.toContain("*");
  });
  it("[DATA-052] drafts what a devotee needs", () => {
    expect(recordsOf(DEITY, lumo(...LINES), FAITHS)).toEqual([
      {
        id: "deity.lumo",
        name: "Lumo",
        deity: {
          edicts: ["light lamps", "save oil", "share"].map((act) =>
            verbatim(act),
          ),
          anathema: [verbatim("blow out a lamp")],
          divineAttributes: ["ATTRIBUTE_DEXTERITY", "ATTRIBUTE_WISDOM"],
          sanctification: "SANCTIFICATION_CAN_HOLY",
          divineSkillIds: ["skill.baking", "skill.wick-work"],
          spells: [
            { spellId: "spell.warm-glow", rank: 1 },
            { spellId: "spell.lamp-light", rank: 3 },
          ],
        },
        rarity: "RARITY_COMMON",
        text: [verbatim("Divine Font heal\n\nDomains oil")],
        provenance: { sourceId: "test-book", page: 7 },
      },
    ]);
    expect(deityWith("none", "").todo).toEqual([
      "# TODO left out: b/faith/deities/lumo@p7#rules-1",
      "# TODO left out: b/faith/deities/lumo@p7#rules-2",
    ]);
  });

  it("[DATA-052] parts a list of acts by semicolons when it has any", () => {
    expect(
      deityWith("Edicts", "Edicts light, trim, and fill lamps; save oil").body[
        "edicts"
      ],
    ).toEqual([verbatim("light, trim, and fill lamps"), verbatim("save oil")]);
  });

  it("[DATA-052] reads a spell after a semicolon, without a colon or with a note", () => {
    expect(
      deityWith(
        "Cleric",
        "Cleric Spells 1st: warm glow (lamps only); 3rd lamp light",
      ).body["spells"],
    ).toEqual([
      { spellId: "spell.warm-glow", rank: 1, note: verbatim("lamps only") },
      { spellId: "spell.lamp-light", rank: 3 },
    ]);
  });

  it.each([
    ["none", "NONE"],
    ["can choose unholy", "CAN_UNHOLY"],
    ["can choose holy or unholy", "CAN_EITHER"],
    ["must choose holy", "MUST_HOLY"],
    ["must choose unholy", "MUST_UNHOLY"],
  ])("[DATA-052] reads the sanctification %s", (words, value) => {
    expect(
      deityWith("Divine Sanctification", `Divine Sanctification ${words}`).body[
        "sanctification"
      ],
    ).toBe(`SANCTIFICATION_${value}`);
  });

  it.each([
    ["Divine Attribute", "Divine Attribute Quickness", 6, "divineAttributes"],
    ["Divine Attribute", "Divine Attribute Wisdom", 6, "divineAttributes"],
    ["Cleric", "Cleric Spells as you like", 8, "spells"],
    [
      "Divine Sanctification",
      "Divine Sanctification may choose holy",
      10,
      "sanctification",
    ],
  ])("[DATA-052] names the line %s when it reads %j", (from, to, at, field) => {
    const { body, todo } = deityWith(from, to);
    expect(todo).toContain(
      `# TODO by hand: b/faith/deities/lumo@p7#rules-${at}`,
    );
    expect(body).not.toHaveProperty(field);
  });

  it("[DATA-052] names what isn't printed", () => {
    const [file] = draftOf(
      DEITY,
      lumo("Lumo keeps lamps.", "Edicts save oil"),
      FAITHS,
    ).files.values();
    expect(
      file!.split("\n").filter((line) => line.startsWith("# TODO")),
    ).toEqual([
      "# TODO left out: b/faith/deities/lumo@p7#rules-1",
      "# TODO not printed: anathema",
      "# TODO not printed: divine attribute",
      "# TODO not printed: divine sanctification",
      "# TODO not printed: divine skill",
      "# TODO not printed: cleric spells",
      "# TODO no text",
    ]);
  });

  it("[DATA-052] reports a label printed twice", () => {
    expect(
      draftOf(DEITY, lumo(...LINES, "Edicts save oil"), FAITHS).failures,
    ).toEqual(["b/faith/deities/lumo@p7: Edicts printed twice"]);
  });
});

describe("philosophy", () => {
  const idea = (name: string, ...lines: Line[]) =>
    printed([...HEAD, name], { page: "9" }, ...lines);
  const blocks = [
    lumo(...LINES),
    FAITHS,
    idea(
      "Wickism",
      ...rules("Wicks matter.", "Edicts trim wicks", "Anathema waste wax"),
    ),
    idea("Holiness", { kind: "sidebar", text: "A box." }),
    idea("Further Reading", ...rules("There is more.")),
  ];

  it("[DATA-052] drafts its edicts and anathema", () => {
    expect(recordsOf(PHILOSOPHY, ...blocks)).toEqual([
      {
        id: "philosophy.wickism",
        name: "Wickism",
        philosophy: {
          edicts: [verbatim("trim wicks", 9)],
          anathema: [verbatim("waste wax", 9)],
        },
        rarity: "RARITY_COMMON",
        text: [verbatim("Wicks matter.", 9)],
        provenance: { sourceId: "test-book", page: 9 },
      },
    ]);
  });

  it("[DATA-052] notes that its text can be flavor", () => {
    const [file] = draftOf(PHILOSOPHY, ...blocks).files.values();
    expect(file!.split("\n")[0]).toBe("# TODO text: flavor or mechanics");
  });

  it("[DATA-052] names the anathema when they aren't printed", () => {
    const [file] = draftOf(
      PHILOSOPHY,
      FAITHS,
      idea("Wickism", ...rules("Edicts trim wicks")),
    ).files.values();
    expect(file!.split("\n")[0]).toBe("# TODO not printed: anathema");
  });

  it("[DATA-052] is no deity", () => {
    expect(recordsOf(DEITY, ...blocks).map(({ id }) => id)).toEqual([
      "deity.lumo",
    ]);
  });

  it("[DATA-052] is none in a book that has no such section", () => {
    const only = [blocks[0]!, blocks[2]!];
    expect(recordsOf(PHILOSOPHY, ...only)).toEqual([]);
    expect(recordsOf(DEITY, blocks[0]!)).toHaveLength(1);
  });
});
