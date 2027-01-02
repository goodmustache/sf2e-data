// SPDX-License-Identifier: Apache-2.0
// The lines of a book that start with a label (DATA-050).
import { describe, expect, it } from "vitest";
import { entriesOf } from "../../corpus-text.ts";
import { checkEntity, type StoredBlock } from "../../text-check/compare.ts";
import { entityOf } from "../../text-check/stored.ts";
import { entryBlocks, type Line, stored } from "./fixtures.ts";

const GODS = [
  "Edicts sing loudly, hum, and teach a hymn",
  "Anathema break a harp, or a flute; silence a choir",
  "Divine Attribute Wisdom",
  "Areas of Concern hymns",
  "Cleric Spells 1st: loud hum, 3rd: lamp hymn (any lamp, also a dark one), 5th: loud hum (low)",
];

const checkGod = (blocks: StoredBlock[], lines: (string | Line)[] = GODS) =>
  checkEntity(
    { id: "deity.hum", name: "Hum", blocks },
    entriesOf(entryBlocks("tb/hum", "Hum", undefined, "4", lines)),
  );

const acts = (field: string, ...texts: string[]): StoredBlock[] =>
  texts.map((markdown, i) => ({
    path: `deity.${field}[${i}]`,
    field,
    markdown,
    page: "4",
  }));

describe("text:check of acts", () => {
  it("[DATA-050] passes the acts of a line, one block each, without its separators", () => {
    const report = checkGod([
      ...acts("edicts", "sing loudly", "hum", "teach a hymn"),
      ...acts("anathema", "break a harp, or a flute", "silence a choir"),
    ]);
    expect(report.mismatches).toEqual([]);
    expect(report.notStored.map((n) => n.text)).not.toContain(GODS[0]);
    expect(report.notStored.map((n) => n.text)).not.toContain(GODS[1]);
  });

  it.each([
    ["changed", ["sing loudly", "hums", "teach a hymn"], 1],
    ["cut", ["sing", "hum", "teach a hymn"], 0],
    ["missing", ["sing loudly", "teach a hymn"], 1],
    ["missing at the end", ["sing loudly", "hum"], 1],
    ["added at the end", ["sing loudly", "hum", "teach a hymn", "dance"], 3],
    ["moved", ["hum", "sing loudly", "teach a hymn"], 0],
    ["separator kept", ["sing loudly,", "hum", "teach a hymn"], 0],
  ])(
    "[DATA-050] fails once on an act that is %s, at the first block that differs",
    (_, texts, at) => {
      expect(checkGod(acts("edicts", ...texts)).mismatches).toEqual([
        {
          path: `deity.edicts[${at}]`,
          page: "4",
          reason: "differs from its label's line",
          texts: [texts[at]],
        },
      ]);
    },
  );

  it("[DATA-050] fails on an act on another page, and on acts of a line that isn't there", () => {
    const [one, two, three] = acts(
      "edicts",
      "sing loudly",
      "hum",
      "teach a hymn",
    );
    expect(
      checkGod([one!, { ...two!, page: "5" }, three!]).mismatches,
    ).toMatchObject([{ path: "deity.edicts[1]", reason: "wrong page" }]);
    expect(checkGod([one!, two!], ["Hymns are old."]).mismatches).toMatchObject(
      [{ path: "deity.edicts[0]", reason: "no line with its label" }],
    );
  });

  it("[DATA-049] fails on each act of an entity without an entry", () => {
    const { mismatches } = checkEntity(
      { id: "deity.hum", name: "Hum", blocks: acts("edicts", "hum", "sing") },
      [],
    );
    expect(mismatches.map(({ reason }) => reason)).toEqual([
      "no entry",
      "no entry",
    ]);
  });

  it("[DATA-050] fails on an act without text", () => {
    expect(
      checkGod(acts("edicts", "sing loudly", "hum", "", "teach a hymn"))
        .mismatches,
    ).toMatchObject([{ path: "deity.edicts[2]", reason: "no text" }]);
  });
});

describe("text:check of notes on cleric spells", () => {
  const note = (spell: string, markdown: string, page = "4"): StoredBlock => ({
    path: "deity.spells[0].note",
    field: "note",
    markdown,
    page,
    spell,
  });
  const reasons = (block: StoredBlock) =>
    checkGod([block]).mismatches.map((m) => m.reason);

  it("[DATA-050] passes the whole of the brackets at the spell", () => {
    expect(
      reasons(note("spell.lamp-hymn", "any lamp, also a dark one")),
    ).toEqual([]);
    expect(reasons(note("spell.loud-hum", "low"))).toEqual([]);
  });

  it("[DATA-050] fails on a part of them, another spell's, and another page", () => {
    for (const block of [
      note("spell.lamp-hymn", "any lamp"),
      note("spell.lamp-hymn", "low"),
      note("spell.lamp", "any lamp, also a dark one"),
    ])
      expect(reasons(block)).toEqual(["differs from its label's line"]);
    expect(reasons(note("spell.loud-hum", "low", "5"))).toEqual(["wrong page"]);
  });

  it("[DATA-050] fails when the entry has no such line", () => {
    expect(
      checkGod([note("spell.loud-hum", "low")], ["Hymns are old."]).mismatches,
    ).toMatchObject([{ reason: "no line with its label" }]);
  });
});

/** The report of a record `data` on page 4 that has one stored sentence. */
function reportOf(
  data: Record<string, unknown>,
  lines: (string | Line)[],
  name = String(data.name),
) {
  const text = [
    { origin: "TEXT_ORIGIN_VERBATIM_ORC", markdown: "It hums.", page: 4 },
  ];
  return checkEntity(
    entityOf({ text, ...data }),
    entriesOf(
      entryBlocks("tb/x", name, undefined, "4", [...lines, "It hums."]),
    ),
  );
}

describe("text:check of lines that a field holds", () => {
  const listed = (...args: Parameters<typeof reportOf>) => {
    const { notStored, held } = reportOf(...args);
    return { listed: notStored.map((n) => n.text), held };
  };

  it("[DATA-050] counts a line by its labels when a field holds each, and lists any other", () => {
    const spell = { id: "spell.hymn", name: "Hymn" };
    const lines = ["Traditions arcane, primal", "Cast [two-actions]"];
    expect(
      listed(
        {
          ...spell,
          spell: {
            traditions: ["tradition.arcane"],
            cast: { kind: "ACTION_KIND_ACTIONS", actions: 2 },
          },
        },
        lines,
      ),
    ).toEqual({ listed: [], held: ["Traditions", "Cast"] });
    expect(
      listed({ ...spell, spell: { traditions: ["tradition.arcane"] } }, lines),
    ).toEqual({ listed: [lines[1]], held: ["Traditions"] });
  });

  it("[DATA-050] lists a line when one of its labels has no field set", () => {
    const line = "Price 5 credits; Bulk L";
    const harp = { id: "item.harp", name: "Harp" };
    const price = { credits: 5 };
    const bulk = { kind: "BULK_KIND_LIGHT" };
    expect(listed({ ...harp, item: { price, bulk } }, [line])).toEqual({
      listed: [],
      held: ["Price", "Bulk"],
    });
    expect(
      listed({ ...harp, item: { price, bulk } }, [`${line};`]),
    ).toMatchObject({ listed: [] });
    expect(listed({ ...harp, item: { price } }, [line])).toEqual({
      listed: [line],
      held: [],
    });
    expect(
      listed({ ...harp, item: { price } }, ["Price 5 credits; Strings 4"]),
    ).toEqual({ listed: ["Price 5 credits; Strings 4"], held: [] });
  });

  it("[DATA-050] compares the Cost after a spell's Cast apart from it", () => {
    const line = "Cast [two-actions]; Cost rare bells; Singers 2";
    const cost = "Cost rare bells; Singers 2";
    const of = (...markdowns: string[]) => {
      const text = markdowns.map((markdown) => ({
        origin: "TEXT_ORIGIN_VERBATIM_ORC",
        markdown,
        page: 4,
      }));
      const spell = { cast: { kind: "ACTION_KIND_ACTIONS", actions: 2 } };
      const data = { id: "spell.hymn", name: "Hymn", spell, text };
      const { mismatches, notStored, held } = reportOf(data, [line]);
      return {
        reasons: mismatches.map((m) => m.reason),
        listed: notStored.map((n) => n.text),
        held,
      };
    };
    expect(of(`${cost}\n\nIt hums.`)).toEqual({
      reasons: [],
      listed: [],
      held: ["Cast"],
    });
    expect(of(`${line}\n\nIt hums.`)).toMatchObject({
      reasons: [],
      listed: [],
    });
    expect(of("It hums.")).toEqual({
      reasons: [],
      listed: [cost],
      held: ["Cast"],
    });
    expect(of("bells; Singers 2\n\nIt hums.").reasons).toHaveLength(1);
  });

  const RITE = [
    "Cast 1 day; Cost rare bells worth 5 credits; Secondary Casters 2, who sing",
    "Primary Check Music (expert) or Lore; Secondary Checks Dance; Tempo Lore",
  ];
  const rite = (fields: Record<string, string>, page = 4) => {
    const texts = Object.entries(fields).map(([field, markdown]) => [
      field,
      { origin: "TEXT_ORIGIN_VERBATIM_ORC", markdown, page },
    ]);
    const report = reportOf(
      {
        id: "ritual.hymn",
        name: "Hymn",
        ritual: {
          cast: { kind: "ACTION_KIND_ACTIVITY", activityText: "1 day" },
          ...Object.fromEntries(texts),
        },
      },
      RITE,
    );
    return {
      fails: report.mismatches.map((m) => `${m.path} ${m.reason}`),
      listed: report.notStored.map((n) => n.text),
      held: report.held,
    };
  };
  const WHOLE = {
    cost: "rare bells worth 5 credits",
    secondaryCasters: "2, who sing",
    primaryCheck: "Music (expert) or Lore",
    secondaryChecks: "Dance; Tempo Lore",
  };

  it("[DATA-050] compares each labelled field of a ritual with its part of the line", () => {
    expect(rite(WHOLE)).toEqual({ fails: [], listed: [], held: ["Cast"] });
  });

  it.each([
    ["cost", "rare bells", "ritual.cost"],
    ["secondaryCasters", "2", "ritual.secondaryCasters"],
    ["primaryCheck", "Music (expert)", "ritual.primaryCheck"],
    ["secondaryChecks", "Dance", "ritual.secondaryChecks"],
    ["secondaryChecks", "Tempo Lore", "ritual.secondaryChecks"],
    ["secondaryChecks", "Music (expert) or Lore", "ritual.secondaryChecks"],
  ])(
    "[DATA-050] fails on a ritual's %s that isn't the whole part: %s",
    (field, text, path) => {
      expect(rite({ ...WHOLE, [field]: text }).fails).toEqual([
        `${path} differs from its label's line`,
      ]);
    },
  );

  it("[DATA-050] holds the lines of a ritual whose fields are paraphrased, and lists those without one", () => {
    const paraphrase = { origin: "TEXT_ORIGIN_PARAPHRASE", markdown: "some" };
    const ritual = {
      cost: paraphrase,
      secondaryCasters: paraphrase,
      primaryCheck: paraphrase,
      secondaryChecks: paraphrase,
      requirements: paraphrase,
    };
    const lines = [...RITE, "Cast 1 day; Requirements You have a bell."];
    expect(listed({ id: "ritual.hymn", name: "Hymn", ritual }, lines)).toEqual({
      listed: ["Cast 1 day;", "Cast 1 day;"],
      held: [
        "Cost",
        "Secondary Casters",
        "Primary Check",
        "Secondary Checks",
        "Requirements",
      ],
    });
  });

  it("[DATA-050] holds the lines of an action", () => {
    const paraphrase = { origin: "TEXT_ORIGIN_PARAPHRASE", markdown: "some" };
    const action = {
      prerequisitesText: paraphrase,
      trigger: paraphrase,
      requirements: paraphrase,
    };
    const lines = [
      "Prerequisites trained in Music",
      "Trigger A foe hums.",
      "Requirements You have a bell.",
    ];
    expect(listed({ id: "action.hymn", name: "Hymn", action }, lines)).toEqual({
      listed: [],
      held: ["Prerequisites", "Trigger", "Requirements"],
    });
    expect(
      listed({ id: "action.hymn", name: "Hymn", action: {} }, lines).listed,
    ).toEqual(lines);
  });

  it("[DATA-050] lists a sentence that only starts with a word like a label", () => {
    const spell = { cast: { kind: "ACTION_KIND_ACTIONS", actions: 2 } };
    expect(
      listed({ id: "spell.hymn", name: "Hymn", spell }, [
        "Cast [two-actions]",
        "Cast the spell again; it hums longer.",
      ]),
    ).toEqual({
      listed: ["Cast the spell again; it hums longer."],
      held: ["Cast"],
    });
    expect(
      listed({ id: "spell.hymn", name: "Hymn", spell }, ["Cast it again."]),
    ).toEqual({ listed: ["Cast it again."], held: [] });
  });

  it("[DATA-050] lists a second line with the label of one field", () => {
    const feat = {
      trigger: {
        origin: "TEXT_ORIGIN_PARAPHRASE",
        markdown: "a hum",
      },
    };
    const lines = ["Trigger A foe hums. It is loud.", "Trigger A choir sings."];
    expect(
      listed({ id: "feat.hymn", name: "Hymn", feat }, lines),
    ).toMatchObject({ listed: ["Trigger A choir sings."], held: ["Trigger"] });
  });

  it("[DATA-050] finds the fields of a deity, and lists its areas of concern", () => {
    const deity = {
      edicts: [{ origin: "TEXT_ORIGIN_PARAPHRASE", markdown: "sing" }],
      divineAttributes: ["ATTRIBUTE_WISDOM", "ATTRIBUTE_CHARISMA"],
      spells: [{ spellId: "spell.loud-hum", rank: 1 }],
    };
    expect(listed({ id: "deity.hum", name: "Hum", deity }, GODS)).toEqual({
      listed: [GODS[1], GODS[3]],
      held: ["Edicts", "Cleric Spells", "Divine Attribute"],
    });
  });

  it("[DATA-050] takes the line of a grade as held only when a variant has all its values", () => {
    const line = "Type tactical; Level 5; Price 90 credits";
    const of = (variant: Record<string, unknown>) =>
      listed({ id: "item.harp", name: "Harp", item: { variants: [variant] } }, [
        line,
      ]);
    const grade = "ITEM_GRADE_TACTICAL";
    expect(of({ grade, level: 5, price: { credits: 90 } })).toEqual({
      listed: [],
      held: ["Type"],
    });
    for (const variant of [
      { grade, level: 5 },
      { grade: "ITEM_GRADE_ADVANCED", level: 5, price: { credits: 90 } },
    ])
      expect(of(variant)).toEqual({ listed: [line], held: [] });
  });

  it("[DATA-050] takes the line of a type as held only for the item of that type", () => {
    // A last "It hums." stands under the last type.
    const types = ["Type low; Level 1; Price 5 credits", "Type high; Level 3"];
    const lines = ["It hums.", ...types];
    const item = { level: 1, price: { credits: 5 } };
    expect(
      listed({ id: "item.harp-low", name: "Harp, low", item }, lines, "Harp"),
    ).toEqual({ listed: [], held: ["Type"] });
    expect(
      listed(
        { id: "item.harp-high", name: "Harp, high", item: { level: 4 } },
        lines,
        "Harp",
      ),
    ).toEqual({ listed: ["It hums."], held: ["Type"] });
    expect(
      listed({ id: "item.harp", name: "Harp", item }, lines, "Harp"),
    ).toEqual({ listed: [...types, "It hums."], held: [] });
  });
});

it("[DATA-044] compares a heading and a trait line without case, and a sentence with it", () => {
  const report = (markdown: string) =>
    checkEntity(
      { id: "feat.hum", name: "Hum", blocks: [stored(markdown, "4")] },
      entriesOf(
        entryBlocks("tb/hum", "Hum", undefined, "4", [
          { kind: "trait-line", text: "LOUD" },
          "You hum.",
        ]),
      ),
    ).mismatches.length;
  expect(report("HUM\n\nLOUD\n\nYou hum.")).toBe(0);
  expect(report("Hum\n\nLoud\n\nYou hum.")).toBe(0);
  expect(report("Hum\n\nLoud\n\nyou hum.")).toBe(1);
});

it("[DATA-044] leaves out the mark of a footnote, an asterisk directly after a word", () => {
  const report = (markdown: string, line: string) =>
    checkEntity(
      { id: "deity.hum", name: "Hum", blocks: [stored(markdown, "4")] },
      entriesOf(entryBlocks("tb/hum", "Hum", undefined, "4", [line])),
    ).mismatches.length;
  expect(report("Weapon harp or lute", "Weapon harp* or lute**")).toBe(0);
  expect(report("Weapon harp\\* or lute", "Weapon harp* or lute*")).toBe(0);
  expect(report("Roll 23 dice.", "Roll 2*3 dice.")).toBe(1);
  expect(report("Roll dice.", "Roll * dice.")).toBe(1);
});
