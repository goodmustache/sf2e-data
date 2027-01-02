// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { entriesOf } from "../../corpus-text.ts";
import {
  checkEntity,
  type Entity,
  tokensOf,
} from "../../text-check/compare.ts";
import {
  BLOCKS,
  ENTRIES,
  entity,
  entryBlocks,
  hum,
  type Line,
  stored,
} from "./fixtures.ts";

const LORE = "Your people love to hum. They do it all day long.";
const RULE =
  "You hum at one foe within 30 feet. The foe is dazed until your next turn.";
const LAST = "If the foe hums too, it isn’t dazed. It gains “verve” instead.";

const check = (e: Entity) => checkEntity(e, ENTRIES);
const reasons = (e: Entity): string[] =>
  check(e).mismatches.map((m) => m.reason);
const missing = (e: Entity): string[] => check(e).notStored.map((n) => n.text);

/** The report of an entity `feat.x` named X against an entry with `lines` on page 1. */
const ofLines = (lines: (string | Line)[], markdown: string, field = "text") =>
  checkEntity(
    entity("feat.x", "X", stored(markdown, "1", field)),
    entriesOf(entryBlocks("tb/x", "X", "FEAT", "1", lines)),
  );

describe("text:check of paragraphs", () => {
  it("[DATA-044] passes a whole entry with its labelled field", () => {
    const e = hum(
      stored(`${LORE}\n\n${RULE}\n\n${LAST}`),
      stored("trained in Humming, Wisdom +2", "7", "prerequisites_text"),
    );
    expect(check(e)).toEqual({
      id: "feat.loud-hum",
      blocks: 2,
      mismatches: [],
      borrowed: [],
      elsewhere: [],
      confirmed: [],
      reviewed: [],
      moved: [],
      changed: [],
      notStored: [],
      held: [],
      unused: [],
      untied: 0,
    });
  });

  it("[DATA-044] fails on a block without any text", () => {
    for (const markdown of ["", "- ", "\n\n"])
      expect(reasons(hum(stored(markdown)))).toEqual(["no text"]);
  });

  it("[DATA-044] lists the first two sentences that an entity leaves out", () => {
    const e = hum(
      stored(`${RULE}\n\n${LAST}`),
      stored("trained in Humming, Wisdom +2", "7", "prerequisites_text"),
    );
    expect(reasons(e)).toEqual([]);
    expect(check(e).notStored).toEqual([
      { entry: "tb/hum", page: "7", text: "Your people love to hum." },
      { entry: "tb/hum", page: "7", text: "They do it all day long." },
    ]);
  });

  it("[DATA-044] passes a block that runs on to the next page, and one that starts there", () => {
    expect(reasons(hum(stored(`${RULE}\n\n${LAST}`)))).toEqual([]);
    expect(reasons(hum(stored(RULE), stored(LAST, "8")))).toEqual([]);
  });

  it("[DATA-044] passes a sentence that starts on the last page of a block over two pages", () => {
    const lines = [
      { text: "One hums. Two hum. Three hum.", pdfPage: 3, pageEnd: 4 },
    ];
    const blocks = entryBlocks("tb/x", "X", "FEAT", "1", lines);
    const at = (text: string, page: string) =>
      checkEntity(
        entity("feat.x", "X", stored(text, page)),
        entriesOf(blocks),
      ).mismatches.map((m) => m.reason);
    expect(at("Two hum.", "2")).toEqual([]);
    expect(at("Two hum.", "1")).toEqual([]);
    expect(at("Two hum.", "3")).toEqual(["wrong page"]);
    expect(at("One hums.", "2")).toEqual(["wrong page"]);
  });

  it.each([
    ["the block's page", RULE, "8", "wrong page"],
    ["a cut sentence", "You hum at one foe.", "7", "cut sentence"],
    [
      "a cut inside a word",
      "You hum at one foe within 30 fee",
      "7",
      "not in the entry",
    ],
    [
      "swapped sentences",
      "The foe is dazed until your next turn. You hum at one foe within 30 feet.",
      "7",
      "wrong order",
    ],
    ["swapped paragraphs", `${LAST}\n\n${RULE}`, "8", "wrong order"],
    [
      "a sentence of another entry",
      `${RULE} You whisper to a friend.`,
      "7",
      "sentence of another entry",
    ],
    ["a typo", "You hum at one fow within 30 feet.", "7", "not in the entry"],
  ])("[DATA-044] fails on %s", (_, markdown, page, reason) => {
    expect(reasons(hum(stored(markdown, page)))).toEqual([reason]);
  });

  it("[DATA-044] fails when a later paragraph is on an earlier page", () => {
    // The corpus can put a box of an earlier page after the text of a later one.
    const lines = [
      { text: "One hums.", page: "5" },
      { text: "Two hum.", page: "4" },
    ];
    const e = entity("feat.x", "X", stored("One hums.\n\nTwo hum.", "5"));
    expect(
      checkEntity(
        e,
        entriesOf(entryBlocks("tb/x", "X", "FEAT", "4", lines)),
      ).mismatches.map((m) => m.reason),
    ).toEqual(["wrong page"]);
  });

  it("[DATA-044] fails when the entry isn't in the corpus", () => {
    expect(reasons(entity("feat.nope", "Nope", stored("You nope.")))).toEqual([
      "no entry",
    ]);
    expect(reasons(entity("feat.lamp", "Lamp Hymn", stored("You.")))).toEqual([
      "no entry",
    ]);
  });

  it("[DATA-044] compares pages of a document that prints none", () => {
    const blocks = entryBlocks("tb/x", "X", "FEAT", "1", [
      { text: "One hums.", page: null },
    ]);
    const at = (page: string) =>
      checkEntity(
        entity("feat.x", "X", stored("One hums.", page)),
        entriesOf(blocks),
      ).mismatches.length;
    expect(at("")).toBe(0);
    expect(at("1")).toBe(1);
  });

  it("[DATA-044] passes a printed traditions line in the text", () => {
    const e = entity(
      "spell.lamp-hymn",
      "Lamp Hymn",
      stored(
        "Traditions arcane, primal\n\nEvery lamp in the area goes out.",
        "9",
      ),
    );
    expect(check(e)).toMatchObject({ mismatches: [], notStored: [] });
  });

  it.each([
    [
      "emphasis and straight quotes",
      LAST,
      `*If* the foe hums too, it isn't dazed. It gains "verve" instead.`,
    ],
    ["a wrapped line", "One hums at two.", "One hums\nat two."],
    ["a hard break", "One hums at two.", "One hums\\\nat two."],
    ["escapes", "Bow or harp* (1. A_b).", "Bow or harp\\* \\(1\\. A\\_b)."],
    [
      "a paragraph over two blocks",
      "One hums, etc. Two hum.",
      "One hums, etc. Two hum.",
    ],
  ])("[DATA-044] passes %s", (_, text, markdown) => {
    expect(ofLines([text], markdown).mismatches).toEqual([]);
  });

  it("[DATA-044] keeps a difference in any other character", () => {
    expect(ofLines(["Bow or harp*."], "Bow or harp+.").mismatches).toHaveLength(
      1,
    );
    expect(ofLines(["One–two hum."], "One-two hum.").mismatches).toHaveLength(
      1,
    );
    expect(ofLines(["One hums."], "\\- One hums.").mismatches).toHaveLength(1);
  });

  it("[DATA-044] keeps the entry's name at the start of a sentence that is no definition", () => {
    expect(ofLines(["X hums loudly."], "hums loudly.").mismatches).toHaveLength(
      1,
    );
  });

  it("[DATA-044] joins a sentence that the corpus splits over blocks, and no half of it passes", () => {
    const lines = ["Pick a robe or", "a related hat. Wear it."];
    expect(ofLines(lines, "Pick a robe or a related hat.").mismatches).toEqual(
      [],
    );
    expect(
      ofLines(lines, "Pick a robe or").mismatches.map((m) => m.reason),
    ).toEqual(["cut sentence"]);
  });

  it("[DATA-044] passes a stored paragraph whose doubtful end is the end of a corpus block", () => {
    const lines = ["Sing, hum, etc.", "Then rest."];
    expect(ofLines(lines, "Sing, hum, etc. Then rest.")).toMatchObject({
      mismatches: [],
      notStored: [],
    });
    expect(ofLines(["Alto", "• Bass"], "Alto • Bass").mismatches).toEqual([]);
  });

  it("[DATA-044] finds the start of a repeated sentence on the block's page", () => {
    const lines = [
      { text: "You hum. You rest.", page: "1" },
      { text: "You hum. You sing.", page: "2" },
    ];
    const e = entity("feat.x", "X", stored("You hum. You sing.", "2"));
    expect(
      checkEntity(e, entriesOf(entryBlocks("tb/x", "X", "FEAT", "1", lines)))
        .notStored,
    ).toEqual([
      { entry: "tb/x", page: "1", text: "You hum." },
      { entry: "tb/x", page: "1", text: "You rest." },
    ]);
  });
});

describe("text:check of a sentence cut into two paragraphs", () => {
  const FIRST = "You hum at a foe. The foe hears the hum with";
  const why = (lines: (string | Line)[], markdown: string) =>
    ofLines(lines, markdown).mismatches.map((m) => m.reason);

  it("[DATA-044] fails on one half without the other, before a capital or a number", () => {
    for (const second of ["Hymns. It rests.", "30 songs. It rests."]) {
      const lines = [FIRST, second];
      expect(why(lines, FIRST)).toEqual(["cut sentence"]);
      expect(why(lines, second)).toEqual(["cut sentence"]);
      expect(why(lines, "It rests.")).toEqual([]);
      expect(why(lines, "You hum at a foe.")).toEqual([]);
      expect(why(lines, `${FIRST} ${second}`)).toEqual([]);
      expect(why(lines, `${FIRST}\n\n${second}`)).toEqual([]);
    }
  });

  it("[DATA-044] takes one sentence of eight words as a start, also after an outcome", () => {
    const long = "The foe hears the loud hum of its";
    expect(why([long, "Hymn."], long)).toEqual(["cut sentence"]);
    expect(why([`Critical Success ${long}`, "Hymn."], long)).toHaveLength(1);
    expect(why([`Failure ${long}`, "Hymn."], `Failure ${long}`)).toEqual([
      "cut sentence",
    ]);
    const short = "The foe hears the loud hum of";
    expect(why([short, "Hymn."], short)).toEqual([]);
    const names = "Robe Harp Lamp Kit Verse Song Hum Echo Hymn";
    expect(why([names, "Hymn."], names)).toEqual([]);
  });

  it.each([
    ["an end mark", `${FIRST} it:`, "Hymns."],
    ["an ellipsis", `${FIRST}…`, "Hymns."],
    ["a list", `${FIRST} • Alto`, "Hymns."],
    ["a label", "Trigger A foe hums. It rests", "Hymns."],
    ["a bullet after it", FIRST, "• Hymns."],
    ["a label after it", FIRST, "Trigger A foe hums."],
    ["an outcome after it", FIRST, "Critical Failure You stop."],
    ["a heightened line after it", FIRST, "Heightened (3rd) You hum."],
    ["a name after it", FIRST, "Loud Hum: You hum."],
    ["a heading after it", FIRST, { kind: "heading" as const, text: "HYMNS" }],
    [
      "statistics after it",
      FIRST,
      { kind: "stat-block" as const, text: "Speed 5 feet" },
    ],
    ["a table after it", FIRST, { kind: "table" as const, cells: [["A"]] }],
  ])("[DATA-044] takes %s as a border", (_, first, second) => {
    const { mismatches } = ofLines(
      [first, second],
      first.startsWith("Trigger") ? "It rests" : first,
    );
    expect(mismatches.filter((m) => m.reason === "cut sentence")).toEqual([]);
  });

  it("[DATA-044] continues a sentence across a caption, and never with one", () => {
    const caption: Line = { kind: "caption", text: "a choir" };
    const label: Line = { kind: "map-label", text: "Hall" };
    for (const second of ["Hymns. It rests.", "hymns. It rests."]) {
      const lines = [FIRST, caption, label, second];
      expect(ofLines(lines, `${FIRST} ${second}`)).toMatchObject({
        mismatches: [],
        notStored: [{ text: "a choir" }, { text: "Hall" }],
      });
      expect(why(lines, FIRST)).toEqual(["cut sentence"]);
    }
    expect(why([FIRST, caption], FIRST)).toEqual([]);
  });

  it("[DATA-044] looks for the whole sentence in every candidate", () => {
    const book = entriesOf([
      ...entryBlocks("tb/x", "X", "FEAT", "1", [FIRST, "Hymns."]),
      ...entryBlocks("tb/y", "X", "FEAT", "1", [FIRST, "• Hymns."]),
    ]);
    const report = checkEntity(entity("feat.x", "X", stored(FIRST, "1")), book);
    expect(report).toMatchObject({
      mismatches: [],
      unused: [{ entry: "tb/x" }],
    });
  });
});

describe("text:check of lists and labelled lines", () => {
  const dodge = (...blocks: Parameters<typeof entity>[2][]) =>
    entity("feat.hymn-dodge", "Hymn Dodge", ...blocks);

  it("[DATA-044] passes a Markdown list of the book's bullets", () => {
    const e = dodge(
      stored("Pick one of these.\n\n- Alto\n- Bass\n* Tenor", "10"),
    );
    expect(reasons(e)).toEqual([]);
    expect(reasons(dodge(stored("* Alto\n+ Bass\n• Tenor", "10")))).toEqual([]);
    expect(reasons(dodge(stored("- Alto\n- Tenor\n- Bass", "10")))).toEqual([
      "wrong order",
    ]);
  });

  it("[DATA-044] splits a paragraph of the corpus at each bullet", () => {
    const line = "Pick one: • a loud hum • a hymn. It is slow. • a verse";
    const list = "Pick one:\n\n- a loud hum\n- a hymn. It is slow.\n- a verse";
    expect(ofLines([line], list)).toMatchObject({
      mismatches: [],
      notStored: [],
    });
    expect(
      ofLines([line], "- a loud hum\n- a verse").notStored.map((n) => n.text),
    ).toEqual(["Pick one:", "a hymn.", "It is slow."]);
    expect(ofLines([line], "- a loud hum a hymn.").mismatches).toHaveLength(1);
  });

  it("[DATA-044] fails on two list items in one paragraph, and on half an item", () => {
    expect(reasons(dodge(stored("Alto Bass", "10")))).toEqual([
      "not in the entry",
    ]);
    expect(
      ofLines(["• a loud hum", "• a hymn"], "- a loud").mismatches.map(
        (m) => m.reason,
      ),
    ).toEqual(["cut sentence"]);
  });

  it("[DATA-044] passes the fields and the effect of an action printed on one line", () => {
    const e = dodge(
      stored("You step 5 feet. The foe is dazed.", "10"),
      stored("once per day", "10", "frequency"),
      stored("A foe hums at you", "10", "trigger"),
    );
    expect(reasons(e)).toEqual([]);
    expect(missing(e)).toEqual([
      "Quick Verse [reaction] (sonic)",
      "Pick one of these.",
      "Alto",
      "Bass",
      "Tenor",
    ]);
    expect(reasons(dodge(stored("**Effect** You step 5 feet.", "10")))).toEqual(
      [],
    );
  });

  it("[DATA-044] fails on a field that differs from its label's line, or is on another page", () => {
    const at = (text: string, page = "7", field = "prerequisites_text") =>
      reasons(hum(stored(text, page, field)));
    expect(at("trained in Humming")).toEqual(["differs from its label's line"]);
    expect(at("trained in Humming, Wisdom +3")).toEqual([
      "differs from its label's line",
    ]);
    expect(at("trained in Humming, Wisdom +2", "8")).toEqual(["wrong page"]);
    expect(at("You hum at one foe within 30 feet.", "7", "trigger")).toEqual([
      "no line with its label",
    ]);
  });
});

describe("text:check of a deity's labelled lines", () => {
  const LINES = [
    "Edicts sing loudly, hum. Teach a hymn",
    "Anathema break a harp; silence a choir",
    "Edicts and hymns are old.",
  ];
  const deity = (field: string, text: string) =>
    ofLines(LINES, text, field).mismatches.map((m) => m.reason);

  it("[DATA-044] compares edicts and anathema with the whole value of their label", () => {
    expect(deity("edicts", "sing loudly, hum. Teach a hymn")).toEqual([]);
    expect(deity("anathema", "break a harp; silence a choir")).toEqual([]);
    expect(deity("edicts", "sing loudly, hum.")).toEqual([
      "differs from its label's line",
    ]);
    expect(deity("anathema", "sing loudly, hum. Teach a hymn")).toEqual([
      "differs from its label's line",
    ]);
  });
});

describe("text:check of owners", () => {
  const book = entriesOf(
    ["mystic@p3", "envoy"].flatMap((owner, i) =>
      entryBlocks(
        `tb/classes/${owner}/loud-hum@p${i + 3}`,
        "Loud Hum",
        "FEAT",
        String(i + 3),
        [`One of the ${owner} hums.`],
      ),
    ),
  );
  const at = (id: string, text: string, page: string) =>
    checkEntity(entity(id, "Loud Hum", stored(text, page)), book);
  const [MYSTIC, ENVOY] = [
    "One of the mystic@p3 hums.",
    "One of the envoy hums.",
  ];

  it("[DATA-049] takes only the candidates of the owner in the id", () => {
    expect(at("feat.loud-hum-mystic", MYSTIC, "3")).toMatchObject({
      mismatches: [],
      unused: [],
      untied: 0,
    });
    expect(at("feat.loud-hum-mystic", ENVOY, "4").mismatches).toHaveLength(1);
    expect(at("feat.loud-hum-envoy", ENVOY, "4").mismatches).toEqual([]);
    expect(at("feat.loud-hum-envoy", MYSTIC, "3").mismatches).toHaveLength(1);
  });

  it("[DATA-049] keeps all candidates when none is the owner's, and counts them", () => {
    expect(at("feat.loud-hum-soldier", ENVOY, "4")).toMatchObject({
      mismatches: [],
      untied: 2,
    });
    // Without an owner in the id, or with one candidate, nothing is in doubt.
    expect(at("feat.loud-hum", ENVOY, "4").untied).toBe(0);
    expect(at("feat.hum", ENVOY, "4").untied).toBe(0);
    expect(
      checkEntity(
        entity("feat.loud-hum-soldier", "Loud Hum", stored(ENVOY, "4")),
        book.slice(1),
      ).untied,
    ).toBe(0);
  });

  it("[DATA-049] doesn't count several candidates that are all the owner's", () => {
    const twice = entriesOf(
      ["feats", "spells"].flatMap((part) =>
        entryBlocks(`tb/envoy/${part}/loud-hum`, "Loud Hum", "FEAT", "4", [
          ENVOY,
        ]),
      ),
    );
    const e = entity("feat.loud-hum-envoy", "Loud Hum", stored(ENVOY, "4"));
    expect(checkEntity(e, twice)).toMatchObject({ mismatches: [], untied: 0 });
  });

  it.each(["Hummer's Cry", "Hummer’s Cry"])(
    "[DATA-049] finds the owner after the name %s, whose slug has no apostrophe",
    (name) => {
      const cries = entriesOf(
        ["mystic", "envoy"].flatMap((owner) =>
          entryBlocks(`tb/classes/${owner}/hummer-s-cry`, name, "FEAT", "4", [
            `One of the ${owner} hums.`,
          ]),
        ),
      );
      const check = (id: string) =>
        checkEntity(entity(id, name, stored(ENVOY, "4")), cries);
      expect(check("feat.hummers-cry-envoy")).toMatchObject({
        mismatches: [],
        unused: [],
        untied: 0,
      });
      expect(check("feat.hummers-cry-mystic").mismatches).toHaveLength(1);
      expect(check("feat.hummers-cry").untied).toBe(0);
    },
  );

  it("[DATA-049] leaves a name's closing bracket out of the owner", () => {
    const e = entity("feat.loud-hum-envoy", "Loud Hum (Dex)", stored(MYSTIC));
    expect(checkEntity(e, book).unused).toMatchObject([{ page: "4" }]);
    expect(checkEntity(e, book).mismatches).toHaveLength(1);
    const own = entity("feat.loud-hum-dex", "Loud Hum (Dex)", stored(ENVOY));
    expect(checkEntity(own, book).untied).toBe(0);
  });
});

describe("text:check of names", () => {
  it("[DATA-049] matches a background with the heading that ends in Background", () => {
    const book = entriesOf(
      entryBlocks("tb/singer", "Singer Background", undefined, "5", [
        "You sang.",
      ]),
    );
    const at = (id: string, name: string) =>
      checkEntity(entity(id, name, stored("You sang.", "5")), book).mismatches
        .length;
    expect(at("background.singer", "Singer")).toBe(0);
    expect(at("background.singer", "Singer Background")).toBe(0);
    expect(at("feat.singer", "Singer")).toBe(1);
  });

  const list = (section: string) =>
    entriesOf(
      entryBlocks("tb/list", section, undefined, "6", [
        "Gear is sold in shops.",
        "Loud Harp: It hums. It rests.",
        { kind: "caption", text: "A harp" },
        "It’s heavy.",
        "Requirements: You hold it.",
        { text: "Soft Harp: It whispers.", page: "7" },
      ]),
    );
  const at = (section: string, id: string, name: string, text: string) =>
    checkEntity(
      entity(id, name, stored(text, name === "Soft Harp" ? "7" : "6")),
      list(section),
    );

  it("[DATA-049] takes the text after a name in a list section as an entry", () => {
    const loud = "It hums. It rests.\n\nIt's heavy.";
    expect(
      at("Adventuring Gear", "item.loud-harp", "Loud Harp", loud),
    ).toMatchObject({
      mismatches: [],
      notStored: [{ page: "6", text: "Requirements: You hold it." }],
      unused: [],
    });
    expect(
      at("Adventuring Gear", "item.soft-harp", "Soft Harp", "It whispers.")
        .mismatches,
    ).toEqual([]);
    const harp = (text: string) =>
      at("Adventuring Gear", "item.loud-harp", "Loud Harp", text);
    for (const text of ["Loud Harp: It hums.", "It whispers."])
      expect(harp(text).mismatches).toHaveLength(1);
    // This is text of the section, not of the harp.
    expect(harp("Gear is sold in shops.")).toMatchObject({
      mismatches: [],
      elsewhere: [{ entry: "tb/list" }],
    });
  });

  it.each([
    ["Armor Descriptions", "item"],
    ["Shield Descriptions", "item"],
    ["Weapon Descriptions", "item"],
    ["Installed Weapon Descriptions", "item"],
    ["Starship Weapon Descriptions", "item"],
    ["Martial Ranged Weapons", "item"],
    ["Critical Specialization Effects", "weapon-group"],
    ["Armor Specialization Effects", "armor-group"],
  ])(
    "[DATA-049] reads the names in %s for the type %s only",
    (section, type) => {
      const no = (id: string) => {
        const report = at(section, id, "Soft Harp", "It whispers.");
        return report.mismatches.length + report.elsewhere.length;
      };
      for (const t of ["item", "weapon-group", "armor-group", "feat"])
        expect(no(`${t}.soft-harp`)).toBe(t === type ? 0 : 1);
    },
  );

  it("[DATA-049] reads no names in another section, and none from a labelled line", () => {
    // Without an entry of its own, the text is only text of the section.
    expect(
      at("Shops", "item.soft-harp", "Soft Harp", "It whispers.").elsewhere,
    ).toHaveLength(1);
    expect(
      at("Adventuring Gear", "item.r", "Requirements", "You hold it.")
        .mismatches,
    ).toHaveLength(1);
  });
});

describe("text:check of candidates", () => {
  const echo = (...blocks: Parameters<typeof entity>[2][]) =>
    entity("trait.echo", "Echo", ...blocks);
  const WEAPON =
    "A weapon with this trait hits twice. Its second hit deals half damage.";
  const ARMOR =
    "Armor with this trait repeats your words. You take a -1 penalty to hide.";

  it("[DATA-049] passes two definitions of one trait in two blocks", () => {
    expect(
      check(echo(stored(WEAPON, "20"), stored(ARMOR, "30"))),
    ).toMatchObject({ mismatches: [], notStored: [], unused: [] });
  });

  it("[DATA-049] fails on a block that mixes two definitions", () => {
    expect(reasons(echo(stored(`${WEAPON}\n\n${ARMOR}`, "20")))).toEqual([
      "sentence of another entry",
    ]);
  });

  it("[DATA-049] fails on the page of the wrong candidate", () => {
    expect(reasons(echo(stored(WEAPON, "30")))).toEqual(["wrong page"]);
  });

  it("[DATA-044] lists what is not stored of a used definition, and the unused one", () => {
    const report = check(
      echo(stored("A weapon with this trait hits twice.", "20")),
    );
    expect(report.notStored.map((n) => n.text)).toEqual([
      "Its second hit deals half damage.",
    ]);
    expect(report.unused).toEqual([{ entry: "tb/Armor#rules-0", page: "30" }]);
  });

  it("[DATA-049] compares names without case and a closing bracket, and any type with an untyped entry", () => {
    const e = entity(
      "condition.dazed",
      "dazed",
      stored("You lose your next action.", "13"),
    );
    expect(reasons(e)).toEqual([]);
  });

  it("[DATA-049] leaves out the page numbers that end a glossary definition, and fails on a stored one", () => {
    const at = (line: string, text: string, heading = "Glossary & Index") => {
      const blocks = ["Echo (trait) A thing.", line].map((text, i) => ({
        ...BLOCKS[0]!,
        id: `tb/glossary#rules-${i}`,
        entry: "tb/glossary",
        kind: "rules" as const,
        entryType: undefined,
        headings: [heading],
        page: "90",
        text,
      }));
      const e =
        heading === "Shops"
          ? entity("item.shops", "Shops", stored(text, "90"))
          : echo(stored(`A thing.\n\n${text}`, "90"));
      return checkEntity(e, entriesOf(blocks));
    };
    for (const [end, pages] of [
      [".", " 23, 45–47"],
      [".”", " 23"],
      [" (loud)", " 45–47"],
      [".", " PC 23"],
      [" (loud)", " 45, GMC 47"],
    ]) {
      const text = `It repeats. It hums 3${end}`;
      expect(at(`${text}${pages}`, text)).toMatchObject({
        mismatches: [],
        notStored: [],
      });
      expect(at(`${text}${pages}`, `${text}${pages}`).mismatches).toHaveLength(
        1,
      );
    }
    const phrase = checkEntity(
      entity("sense.dusk", "Dusk", stored("Hum softly in darkness", "90")),
      entriesOf([
        {
          ...BLOCKS[0]!,
          id: "tb/glossary#rules-0",
          entry: "tb/glossary",
          kind: "rules",
          entryType: undefined,
          headings: ["Glossary & Index"],
          page: "90",
          text: "dusk (sense) Hum softly in darkness 424",
        },
      ]),
    );
    expect(phrase).toMatchObject({ mismatches: [], notStored: [] });
    // A number inside a sentence, and one of another section, is text.
    expect(
      at("It repeats. It hums 3", "It repeats. It hums 3").mismatches,
    ).toEqual([]);
    expect(at("It repeats. 23", "It repeats. 23", "Shops").mismatches).toEqual(
      [],
    );
  });
});

describe("text:check of tables", () => {
  const kit = (markdown: string, page = "11") =>
    entity("item.choir-kit", "Choir Kit", stored(markdown, page));
  const HEAD = "| Robe | Bulk | Price |\n| --- | :-: | --- |\n";

  it("[DATA-044] passes a table without its banner row and lists the rows left out", () => {
    const e = kit(`${HEAD}| Plain | 1 | |\n| **Heavy** \\| lined | 2 | 35 |`);
    expect(check(e)).toMatchObject({
      mismatches: [],
      notStored: [
        { text: "Pick a robe from the table." },
        { text: "| Bright | L | 20 |" },
      ],
    });
  });

  it("[DATA-044] lists the rows left out of a table with one column", () => {
    const cells = [["Robe"], ["Plain"], ["Bright"]];
    expect(
      ofLines([{ kind: "table", cells }], "| Robe |\n|---|\n| Plain |"),
    ).toMatchObject({ mismatches: [], notStored: [{ text: "| Bright |" }] });
  });

  it("[DATA-044] compares a superscript digit as the plain one", () => {
    const marked = (cell: string, note: string) =>
      ofLines(
        [
          {
            kind: "table",
            cells: [["Robe", "Bulk"], ["Plain1", "12"], ["1 It is heavy."]],
          },
        ],
        `| Robe | Bulk |\n|---|---|\n| ${cell} | 12 |\n\n${note}`,
      ).mismatches;
    expect(marked("Plain¹", "¹ It is heavy.")).toEqual([]);
    expect(marked("Plain1", "1 It is heavy.")).toEqual([]);
    for (const digit of "⁰²³⁴⁵⁶⁷⁸⁹")
      expect(marked(`Plain${digit}`, "It is heavy.")).toHaveLength(1);
    expect(marked("Plain", "It is heavy.")).toHaveLength(1);
  });

  it("[DATA-044] reads each superscript digit in a cell", () => {
    expect(tokensOf("| Robes ⁰¹²³⁴⁵⁶⁷⁸⁹ |\n|---|")).toMatchObject([
      { text: "| Robes 0123456789 |" },
    ]);
  });

  it("[DATA-044] compares a superscript digit that the book prints", () => {
    const cells = [["Robe", "Bulk"], ["Plain¹", "1"], ["¹ It fills 10² feet."]];
    const fails = (text: string) =>
      ofLines([{ kind: "table", cells }], text).mismatches.length;
    const table = (cell: string) =>
      `| Robe | Bulk |\n|---|---|\n| ${cell} | 1 |`;
    for (const text of [
      table("Plain¹"),
      table("Plain1"),
      "¹ It fills 10² feet.",
      "1 It fills 10² feet.",
      "It fills 10² feet.",
    ])
      expect(fails(text)).toBe(0);
    expect(fails("¹ It fills 102 feet.")).toBe(1);
    expect(fails("² It fills 10² feet.")).toBe(1);
  });

  it("[DATA-044] compares each raised mark of a cell with several notes", () => {
    const cells = [["Robe", "Bulk"], ["1 It is heavy. 2 It is loud. It hums."]];
    const fails = (text: string) =>
      ofLines([{ kind: "table", cells }], text).mismatches.length;
    for (const text of [
      "¹ It is heavy. ² It is loud. It hums.",
      "1 It is heavy. 2 It is loud. It hums.",
      "¹ It is heavy.\n\n² It is loud.",
      "It is heavy. ² It is loud.",
    ])
      expect(fails(text)).toBe(0);
    for (const text of [
      "¹ It is heavy. ³ It is loud. It hums.",
      "¹ It is heavy. It is loud. It hums.",
      "¹ It is heavy. ² It is loud. ³ It hums.",
    ])
      expect(fails(text)).toBe(1);
  });

  it("[DATA-044] keeps a superscript digit outside tables and marks", () => {
    const fails = (book: string, text: string) =>
      ofLines([book], text).mismatches.length;
    expect(fails("It deals 12 damage.", "It deals 1² damage.")).toBe(1);
    expect(fails("2 robes hum.", "² robes hum.")).toBe(1);
    expect(fails("It fills 10² feet.", "It fills 10² feet.")).toBe(0);
    expect(fails("It fills 10² feet.", "It fills 102 feet.")).toBe(1);
  });

  describe("with notes below it", () => {
    const notes = (markdown: string) =>
      ofLines(
        [
          {
            kind: "table",
            cells: [
              ["ROBES. Worn by all."],
              ["Robe", "Bulk"],
              ["Plain*", "1"],
              ["SILK ROBES. Worn by few."],
              ["Bright", "L"],
              ["* Hum first. Then sing."],
              ["1 The robe is heavy."],
            ],
          },
        ],
        markdown,
      );

    it.each([
      ["a sentence of a note", "Hum first."],
      ["a whole note", "Hum first. Then sing."],
      ["two notes", "Then sing.\n\nThe robe is heavy."],
      ["a note with its mark", "1 The robe is heavy."],
      [
        "a note as a row",
        "| Bright | L |\n|---|---|\n| * Hum first. Then sing. | |",
      ],
    ])("[DATA-044] passes %s", (_, markdown) => {
      expect(notes(markdown).mismatches).toEqual([]);
    });

    it.each([
      ["another wording", "Hum twice."],
      ["another case", "hum first."],
      ["another order", "The robe is heavy. Hum first."],
      ["a banner row above rows", "Worn by few."],
      ["the title's banner row", "Worn by all."],
      ["a cell of a row", "Bright"],
    ])("[DATA-044] fails on %s", (_, markdown) => {
      expect(notes(markdown).mismatches).toHaveLength(1);
    });

    it("[DATA-044] fails on two notes as one sentence", () => {
      const cells = [["Robe", "Bulk"], ["D Hum"], ["E Sing"]];
      const no = (markdown: string) =>
        ofLines([{ kind: "table", cells }], markdown).mismatches.length;
      expect(no("D Hum\n\nE Sing")).toBe(0);
      expect(no("D Hum E Sing")).toBe(1);
    });

    it("[DATA-044] takes no row of a table with one column for a note", () => {
      const tables = [
        [
          ["Robe", "Bulk"],
          ["Plain", "1"],
        ],
        [["Robe"], ["Plain"]],
      ].map((cells) => ({ kind: "table" as const, cells }));
      expect(ofLines(tables, "Plain").mismatches).toHaveLength(1);
    });

    it("[DATA-044] fails on a note in the entry of another feat", () => {
      const cells = [["Robe", "Bulk"], ["* Hum first."]];
      const entries = entriesOf([
        ...entryBlocks("tb/x", "X", "FEAT", "1", ["You sing."]),
        ...entryBlocks("tb/y", "Y", "FEAT", "1", [{ kind: "table", cells }]),
      ]);
      const check = (id: string, name: string) =>
        checkEntity(entity(id, name, stored("Hum first.", "1")), entries)
          .mismatches.length;
      expect(check("feat.y", "Y")).toBe(0);
      expect(check("feat.x", "X")).toBe(1);
    });

    it("[DATA-044] lists the sentences of a note that no block holds", () => {
      const left = (markdown: string) =>
        notes(markdown)
          .notStored.map(({ text }) => text)
          .filter((text) => !text.startsWith("|"));
      expect(left("Hum first.")).toEqual([
        "Then sing.",
        "1 The robe is heavy.",
      ]);
      expect(
        left("| Bright | L |\n|---|---|\n| * Hum first. Then sing. | |"),
      ).toEqual(["1 The robe is heavy."]);
    });
  });

  it("[DATA-044] passes a table with its banner row", () => {
    expect(
      reasons(kit("| ROBES | | |\n|---|---|---|\n| Robe | Bulk | Price |")),
    ).toEqual([]);
  });

  it.each([
    ["a wrong cell", `${HEAD}| Plain | 2 | |`, "11", "row not in a table"],
    [
      "a filled empty cell",
      `${HEAD}| Plain | 1 | 5 |`,
      "11",
      "row not in a table",
    ],
    [
      "a missing column",
      "| Robe | Bulk |\n|---|---|\n| Plain | 1 |",
      "11",
      "row not in a table",
    ],
    [
      "rows in another order",
      `${HEAD}| Bright | L | 20 |\n| Plain | 1 | |`,
      "11",
      "wrong order",
    ],
    ["another page", `${HEAD}| Plain | 1 | |`, "12", "wrong page"],
  ])("[DATA-044] fails on %s", (_, markdown, page, reason) => {
    expect(reasons(kit(markdown, page))).toEqual([reason]);
  });

  it.each([
    ["no line under its header", "| Robe | Bulk | Price |\n| Plain | 1 | |"],
    [
      "an invented second row",
      "| Robe | Bulk | Price |\n| Lie | 1 | 2 |\n| Plain | 1 | |",
    ],
    ["one row", "| Robe | Bulk | Price |"],
    [
      "too few delimiters",
      "| Robe | Bulk | Price |\n|---|---|\n| Plain | 1 | |",
    ],
    [
      "one cell that is no delimiter",
      "| Robe | Bulk | Price |\n|---|:x|---|\n| Plain | 1 | |",
    ],
    ["a table under a good one", `${HEAD}\n| Plain | 1 | |`],
  ])("[DATA-044] fails on a table with %s", (_, markdown) => {
    expect(reasons(kit(markdown))).toEqual(["malformed table"]);
    // Nor does it pass as a table of another entry.
    expect(check(hum(stored(markdown, "11")))).toMatchObject({
      borrowed: [],
      mismatches: [{ reason: "malformed table" }],
    });
  });

  it("[DATA-044] passes the rows of a second table, but no table with rows of two", () => {
    const table = (...cells: string[][]): Line => ({ kind: "table", cells });
    const at = (rows: string) =>
      ofLines(
        [table(["A", "1"], ["B", "2"]), table(["A", "1"], ["C", "3"])],
        `| A | 1 |\n|---|---|\n${rows}`,
      ).mismatches.map((m) => m.reason);
    expect(at("| C | 3 |")).toEqual([]);
    expect(at("| B | 2 |\n| C | 3 |")).toEqual(["wrong order"]);
  });
});

describe("text:check of text from another entry", () => {
  const at = (markdown: string, page: string) =>
    check(hum(stored(RULE), { ...stored(markdown, page), path: "text[1]" }));

  it("[DATA-049] passes a statistics block or a table of one other entry, and names it", () => {
    const moth = at(
      "HYMN MOTH\n\nTINY INSECT\n\nPerception +4; darkvision\n\nSpeed 5 feet, fly 30 feet",
      "12",
    );
    expect(moth.mismatches).toEqual([]);
    expect(moth.borrowed).toEqual([{ path: "text[1]", entry: "tb/moth" }]);
    expect(
      at("| Robe | Bulk | Price |\n|---|---|---|\n| Plain | 1 | |", "11")
        .borrowed,
    ).toEqual([{ path: "text[1]", entry: "tb/kit" }]);
  });

  it.each([
    ["running prose", "The moth follows your hum.", "12"],
    [
      "running prose under statistics",
      "Perception +4; darkvision\n\nThe moth follows your hum.",
      "12",
    ],
    ["another page", "Perception +4; darkvision", "11"],
    ["a heading without statistics", "SOFT WHISPER", "8"],
    [
      "two entries",
      "Perception +4; darkvision\n\n| Robe | Bulk | Price |\n|---|---|---|\n| Plain | 1 | |",
      "12",
    ],
  ])("[DATA-049] doesn't pass %s as such", (_, markdown, page) => {
    const report = at(markdown, page);
    expect(report.borrowed).toEqual([]);
    expect(report.mismatches.length + report.elsewhere.length).toBe(1);
  });
});
