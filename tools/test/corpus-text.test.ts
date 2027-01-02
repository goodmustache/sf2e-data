// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  entriesOf,
  fitsType,
  readBook,
  sentencesOf,
  withoutPageNumbers,
} from "../corpus-text.ts";
import type { Block } from "../extract/types.ts";
import { block } from "./extract/helpers-corpus.ts";
import { tempTree } from "./helpers.ts";

const lines = (rows: unknown[]) =>
  rows.map((row) => `${JSON.stringify(row)}\n`).join("");

describe("readBook", () => {
  const rows = [
    block({ id: "b/x#heading-1", entry: "b/x", kind: "heading" }),
    block({ id: "b/x#rules-1", entry: "b/x", kind: "rules", text: "Glow." }),
  ];

  it("[DATA-044] reads a book's blocks in the corpus's order", () => {
    const root = tempTree({ "test-book/blocks.jsonl": lines(rows) });
    expect(readBook(root, "test-book")).toEqual(rows);
  });

  it("[DATA-044] throws on a book that isn't built, naming it", () => {
    const root = tempTree({ "test-book/blocks.jsonl": lines(rows) });
    expect(() => readBook(root, "other-book")).toThrow(
      `other-book isn't in the corpus: ${join(root, "other-book", "blocks.jsonl")} is missing`,
    );
  });
});

describe("entriesOf", () => {
  const mite = { entry: "b/mite", headings: ["Spells", "Glow Mite"] };

  it("[DATA-045] keeps an entry over two pages whole, on the page it starts on", () => {
    const blocks = [
      block({
        ...mite,
        id: "b/mite#heading-1",
        kind: "heading",
        text: "GLOW MITE SPELL 2",
        page: "7",
        entryType: "SPELL",
        level: "2",
      }),
      block({
        ...mite,
        id: "b/mite#rules-1",
        kind: "rules",
        text: "It glows.",
        page: "8",
        entryType: "SPELL",
        level: "2",
      }),
    ];
    expect(entriesOf(blocks)).toEqual([
      {
        id: "b/mite",
        name: "Glow Mite",
        type: "SPELL",
        level: "2",
        page: "7",
        blocks,
      },
    ]);
  });

  it("[DATA-045] joins an entry's blocks when others stand between them", () => {
    const blocks = [
      block({ ...mite, id: "b/mite#heading-1", kind: "heading" }),
      block({
        id: "b/box#sidebar-1",
        entry: "b/box",
        headings: ["Spells", "Box"],
        kind: "sidebar",
      }),
      block({ ...mite, id: "b/mite#rules-1", kind: "rules" }),
    ];
    expect(
      entriesOf(blocks).map((e) => [e.name, e.blocks.map((b) => b.id)]),
    ).toEqual([
      ["Glow Mite", ["b/mite#heading-1", "b/mite#rules-1"]],
      ["Box", ["b/box#sidebar-1"]],
    ]);
  });

  it("[DATA-045] keeps two entries of one name apart", () => {
    const blocks = [
      block({ ...mite, id: "b/mite#heading-1", kind: "heading", page: "7" }),
      block({
        ...mite,
        id: "b/mite@p9#heading-1",
        entry: "b/mite@p9",
        kind: "heading",
        page: "9",
      }),
    ];
    expect(entriesOf(blocks).map((e) => [e.id, e.name, e.page])).toEqual([
      ["b/mite", "Glow Mite", "7"],
      ["b/mite@p9", "Glow Mite", "9"],
    ]);
  });

  it("[DATA-045] leaves out a type and level that aren't printed, and a missing name and page empty", () => {
    const blocks = [
      block({
        id: "b/front-matter#rules-1",
        entry: "b/front-matter",
        headings: [],
        kind: "rules",
        page: null,
      }),
    ];
    expect(entriesOf(blocks)).toStrictEqual([
      { id: "b/front-matter", name: "", page: "", blocks },
    ]);
  });

  describe("in a glossary", () => {
    const glossary = (
      texts: string[],
      heading = "Glossary & Index",
      kind: Block["kind"] = "rules",
    ) =>
      texts.map((text, i) =>
        block({
          id: `b/glossary#${kind}-${i + 1}`,
          entry: "b/glossary",
          headings: [heading],
          kind,
          text,
          page: String(90 + i),
        }),
      );
    const texts = (entries: ReturnType<typeof entriesOf>) =>
      entries.map((e) => [e.name, e.blocks.map((b) => b.text)]);

    it("[DATA-045] makes each definition an entry beside the rest", () => {
      const blocks = glossary([
        "glimmer 12",
        "glint (trait) A glint thing shines. 13",
        "It shines at night, too.",
        "gloom A lack of glow. 14",
        "glow lamps 15–16",
      ]);
      expect(entriesOf(blocks)).toStrictEqual([
        {
          id: "b/glossary",
          name: "Glossary & Index",
          page: "90",
          blocks: [blocks[0], blocks[4]],
        },
        {
          id: "b/glossary#rules-2",
          name: "glint",
          type: "trait",
          page: "91",
          blocks: [blocks[1], blocks[2]],
        },
        {
          id: "b/glossary#rules-4",
          name: "gloom",
          page: "93",
          blocks: [blocks[3]],
        },
      ]);
    });

    it.each<[string, string, string, string?]>([
      [
        "a kind of two words",
        "glint (armor trait) It shines.",
        "glint",
        "armor trait",
      ],
      [
        "an action icon",
        "Hum Along [one-action] (skill action) You hum.",
        "Hum Along",
        "skill action",
      ],
      ["an icon without brackets after it", "Hum [reaction] You hum.", "Hum"],
      [
        "brackets that hold no kind",
        "Glowing (Glo) This is a glow.",
        "Glowing",
      ],
      [
        "brackets that hold a sentence's worth",
        "Hum (used to calm a mite) You hum.",
        "Hum",
      ],
      [
        "brackets later in the definition",
        "glow Light (see lamp) of a mite.",
        "glow",
      ],
      ["an acronym in the term", "lamp DC A number to beat.", "lamp DC"],
      ["a comma in the term", "mite 1, mite 2 Two mites.", "mite 1, mite 2"],
      ["a term in capitals", "Lamp Hum A tune.", "Lamp Hum"],
      [
        "small words in such a term",
        "Lamp of the Mite A tune.",
        "Lamp of the Mite",
      ],
      [
        "a lowercase word that ends such a term",
        "Glow lanes Shortcuts for mites.",
        "Glow lanes",
      ],
      [
        "a definition that starts in lowercase",
        "gloom a lack of glow.",
        "gloom",
      ],
      [
        "a one-letter word that starts it",
        "Hum A tune (soft) for mites.",
        "Hum",
      ],
    ])("[DATA-045] finds a term with %s", (_, text, name, type) => {
      const [entry, ...others] = entriesOf(glossary([text]));
      expect(others).toEqual([]);
      expect([entry?.name, entry?.type]).toEqual([name, type]);
    });

    it.each<[string, string]>([
      ["glint (sense) See mites in dark lamps 13", "glint"],
      ["Hum Along [one-action] (skill action) Hum a tune 13", "Hum Along"],
      ["Hum Along (exploration activity) Glow yourself 13–14", "Hum Along"],
    ])(
      "[DATA-045] finds a definition without a full stop in %j",
      (text, name) => {
        expect(texts(entriesOf(glossary([text])))).toEqual([[name, [text]]]);
      },
    );

    it.each([
      "glint (trait) 13, 15–16",
      "glint (trait) 13, Mite Core 15",
      "glint (trait) Mite Player Core 15",
      "glint (trait)",
      "glint (cone, line) (weapon trait) 13",
      "Glint Manager (Lamps) • Big Mite",
      "glint (mites) Mite lamps and more 13",
    ])("[DATA-045] makes no definition of the index line %j", (text) => {
      expect(texts(entriesOf(glossary([text])))).toEqual([
        ["Glossary & Index", [text]],
      ]);
    });

    it("[DATA-045] makes no definition of text that starts with a mark", () => {
      const text = "++ Glo This glows. It hums.";
      expect(texts(entriesOf(glossary(["glimmer 12", text])))).toEqual([
        ["Glossary & Index", ["glimmer 12", text]],
      ]);
    });

    it.each([
      "The mite can’t glow in Lamp Town.",
      "A mite has 2 lamps, though some mites (such as Big Mite) have more.",
      "If you hum near a lamp, the Strength of the glow grows.",
      "• glow. Then hum.",
      "a mite can hum near a lamp.",
    ])("[DATA-045] continues the definition before with %j", (text) => {
      const start = "gloom A lack of glow. 14";
      expect(texts(entriesOf(glossary([start, text])))).toEqual([
        ["gloom", [start, text]],
      ]);
    });

    it("[DATA-045] continues no definition after a line without one", () => {
      const rows = ["gloom A lack of glow. 14", "glow 15", "It hums, too."];
      expect(texts(entriesOf(glossary(rows)))).toEqual([
        ["gloom", [rows[0]]],
        ["Glossary & Index", [rows[1], rows[2]]],
      ]);
    });

    it("[DATA-045] knows a glossary by its heading", () => {
      const rows = ["glint (trait) It shines."];
      expect(
        ["Glossary and Index", "Glossary", "Mite Glossary and Index"].map(
          (heading) => entriesOf(glossary(rows, heading))[0]?.name,
        ),
      ).toEqual(["glint", "Glossary", "Mite Glossary and Index"]);
    });

    it("[DATA-045] leaves its other blocks in its own entry", () => {
      const rows = ["glint (trait) It shines."];
      expect(
        entriesOf(glossary(rows, undefined, "sidebar")).map((e) => e.id),
      ).toEqual(["b/glossary"]);
    });
  });

  describe("in a trait section", () => {
    const section = (texts: string[], heading: string, kind: Block["kind"]) =>
      texts.map((text, i) =>
        block({
          id: `b/traits#${kind}-${i + 1}`,
          entry: "b/traits",
          headings: ["Gear", heading],
          kind,
          text,
          page: String(50 + i),
        }),
      );

    it("[DATA-045] makes each named paragraph an entry beside the rest", () => {
      const caption = block({
        id: "b/traits#caption-1",
        entry: "b/traits",
        headings: ["Gear", "Weapon Traits"],
        kind: "caption",
        text: "Lamp: A Mite’s Friend",
      });
      const [intro, glowing, more, far] = section(
        [
          "Weapons can have these traits.",
          "Glowing: This lamp glows.",
          "Hum Along [one-action] (area) You hum.",
          "Far Hum: This lamp hums from afar.",
        ],
        "Weapon Traits",
        "rules",
      ) as [Block, Block, Block, Block];
      expect(entriesOf([intro, glowing, caption, more, far])).toStrictEqual([
        {
          id: "b/traits",
          name: "Weapon Traits",
          page: "50",
          blocks: [intro, caption],
        },
        {
          id: "b/traits#rules-2",
          name: "Glowing",
          type: "weapon trait",
          page: "51",
          blocks: [glowing, more],
        },
        {
          id: "b/traits#rules-4",
          name: "Far Hum",
          type: "weapon trait",
          page: "53",
          blocks: [far],
        },
      ]);
    });

    it.each<[string, string]>([
      ["Armor Traits", "armor trait"],
      ["Shield Traits", "shield trait"],
      ["Item Traits", "item trait"],
      ["New Weapon Traits", "weapon trait"],
      ["Starship Weapon Traits", "starship weapon trait"],
      ["New Traits", "trait"],
    ])(
      "[DATA-045] gives a definition under %s the type %s",
      (heading, type) => {
        const [entry] = entriesOf(section(["Glo: Glows."], heading, "rules"));
        expect([entry?.name, entry?.type]).toEqual(["Glo", type]);
      },
    );

    it("[DATA-045] reads a section that is printed as a box", () => {
      const rows = ["These apply.", "Glo: Glows.", "It hums, too."];
      expect(
        entriesOf(section(rows, "Item Traits", "sidebar")).map((e) => [
          e.name,
          e.blocks.map((b) => b.text),
        ]),
      ).toEqual([
        ["Item Traits", [rows[0]]],
        ["Glo", [rows[1], rows[2]]],
      ]);
    });

    it.each<[string, string]>([
      ["Glo (cone, line): Glows.", "Glo"],
      ["Two-Lamp: Glows.", "Two-Lamp"],
      ["Lamp of Mites: Glows.", "Lamp of Mites"],
    ])("[DATA-045] finds the name in %j", (text, name) => {
      const [entry] = entriesOf(section([text], "Armor Traits", "rules"));
      expect(entry?.name).toBe(name);
    });

    it.each([
      "Pick one of these: glow or hum.",
      "It hums. Mites: They hum.",
      "glo: Glows.",
      "Glo:",
    ])("[DATA-045] continues the definition before with %j", (text) => {
      const rows = ["Hum: This lamp hums.", text];
      expect(
        entriesOf(section(rows, "Armor Traits", "rules")).map((e) => [
          e.name,
          e.blocks.length,
        ]),
      ).toEqual([["Hum", 2]]);
    });

    it.each(["Traits", "Gravity Traits", "The Weapon Traits", "Lamps"])(
      "[DATA-045] splits nothing under %s",
      (heading) => {
        const entries = entriesOf(section(["Glo: Glows."], heading, "rules"));
        expect(entries.map((e) => [e.id, e.name])).toEqual([
          ["b/traits", heading],
        ]);
      },
    );
  });

  it("[DATA-044] makes each errata item an entry named by its id, beside the document's other text", () => {
    const errata = {
      entry: "e/errata",
      headings: ["Errata"],
      page: null,
      text: "Hum.",
    };
    const blocks = [
      block({ ...errata, id: "e/errata#heading-1", kind: "heading" }),
      block({ ...errata, id: "e/errata#errata-item-1", kind: "errata-item" }),
      block({ ...errata, id: "e/errata#errata-item-2", kind: "errata-item" }),
      block({ ...errata, id: "e/errata#rules-1", kind: "rules" }),
    ];
    const item = (n: number) => `e/errata#errata-item-${n}`;
    expect(entriesOf(blocks)).toStrictEqual([
      {
        id: "e/errata",
        name: "Errata",
        page: "",
        blocks: [blocks[0], blocks[3]],
      },
      { id: item(1), name: item(1), page: "", blocks: [blocks[1]] },
      { id: item(2), name: item(2), page: "", blocks: [blocks[2]] },
    ]);
  });
});

describe("fitsType", () => {
  const fits = (type: string | undefined, entityType: string) =>
    fitsType(
      {
        id: "b/x",
        name: "Glo",
        page: "1",
        blocks: [],
        ...(type === undefined ? {} : { type }),
      },
      entityType,
    );

  it.each<[string, string]>([
    ["FEAT", "feat"],
    ["SPELL", "spell"],
    ["CANTRIP", "spell"],
    ["FOCUS", "spell"],
    ["RITUAL", "ritual"],
    ["ITEM", "item"],
    ["ITEM", "material"],
    ["AUGMENTATION", "item"],
    ["CRYSTAL", "item"],
    ["UPGRADE", "item"],
    ["trait", "trait"],
    ["starship weapon trait", "trait"],
    ["condition", "condition"],
    ["skill", "skill"],
    ["sense", "sense"],
    ["class", "class"],
    ["damage type", "damage-type"],
  ])("[DATA-049] fits the printed type %s to %s", (type, entityType) => {
    expect(fits(type, entityType)).toBe(true);
  });

  it.each<[string, string]>([
    ["FEAT", "spell"],
    ["SPELL", "feat"],
    ["RITUAL", "spell"],
    ["SPELL", "ritual"],
    ["VEHICLE", "item"],
    ["UPGRADE", "material"],
    ["skill action", "action"],
    ["skill action", "skill"],
    ["trait", "condition"],
    ["portrait", "trait"],
    ["class", "class-feature"],
  ])("[DATA-049] doesn't fit the printed type %s to %s", (type, entityType) => {
    expect(fits(type, entityType)).toBe(false);
  });

  it("[DATA-049] fits an entry without a printed type to any", () => {
    expect(
      ["class-feature", "condition"].map((t) => fits(undefined, t)),
    ).toEqual([true, true]);
  });
});

describe("sentencesOf", () => {
  it.each<[string, string, string[]]>([
    [
      "splits at each end mark",
      "It glows. Does it? It does! Good.",
      ["It glows.", "Does it?", "It does!", "Good."],
    ],
    [
      "keeps text without an end mark",
      "It glows. Then it stops",
      ["It glows.", "Then it stops"],
    ],
    ["has none for blank text", " \n\n ", []],
    [
      "makes whitespace one space",
      "  It\nglows\u00a0 softly.  It\thums. ",
      ["It glows softly.", "It hums."],
    ],
    [
      "ends a sentence at a blank line",
      "Glow lines\n \nThey hum.",
      ["Glow lines", "They hum."],
    ],
    [
      "drops paired emphasis",
      "**Glow** It *hums _very_ softly.* ***Then*** it __stops__.",
      ["Glow It hums very softly.", "Then it stops."],
    ],
    [
      "keeps a footnote star and an underscore in a word",
      "Take 1d6* or 2 * 3 and glow_mite_2.",
      ["Take 1d6* or 2 * 3 and glow_mite_2."],
    ],
    [
      "doesn't end at an abbreviation",
      "Compare mites vs. Lamps in the dark. Rest.",
      ["Compare mites vs. Lamps in the dark.", "Rest."],
    ],
    [
      "joins a sentence that ends in an abbreviation to the next",
      "Mites, lamps, etc. They glow. Rest.",
      ["Mites, lamps, etc. They glow.", "Rest."],
    ],
    [
      "doesn't end at an abbreviation in brackets or capitals",
      "See mites (Vs. Lamps, e.g. Big ones). Rest.",
      ["See mites (Vs. Lamps, e.g. Big ones).", "Rest."],
    ],
    [
      "ends at a word that only ends like an abbreviation",
      "Cross the canvs. Rest.",
      ["Cross the canvs.", "Rest."],
    ],
    [
      "doesn't end in an ellipsis",
      "It waits... Then glows.",
      ["It waits... Then glows."],
    ],
    [
      "doesn't end before a lowercase letter",
      'It says "Glow!" and hums.',
      ['It says "Glow!" and hums.'],
    ],
    [
      "keeps closing quotes and brackets with their sentence",
      "It hums (softly.) “It glows.” 'So it does.' Rest.",
      ["It hums (softly.)", "“It glows.”", "'So it does.'", "Rest."],
    ],
    [
      "starts at a number and at a bullet",
      "It glows. 10 mites hum. • One rests.",
      ["It glows.", "10 mites hum.", "• One rests."],
    ],
    [
      "keeps an icon inside a sentence as its token",
      "Use Glow [two-actions] And hum. Rest.",
      ["Use Glow [two-actions] And hum.", "Rest."],
    ],
    [
      "starts at an icon",
      "It glows. [one-action] It hums.",
      ["It glows.", "[one-action] It hums."],
    ],
    [
      "doesn't start at another lowercase word in square brackets",
      "It glows. [softly] It hums.",
      ["It glows. [softly] It hums."],
    ],
  ])("[DATA-044] %s", (_, markdown, sentences) => {
    expect(sentencesOf(markdown)).toEqual(sentences);
  });
});

describe("withoutPageNumbers", () => {
  const HEADINGS = ["Glossary & Index"];
  const define = (entry: string, text: string, headings = HEADINGS) =>
    entriesOf([
      block({ id: `${entry}#rules-1`, entry, kind: "rules", headings, text }),
    ])[0]!;
  const read = (text: string, headings?: string[]) =>
    withoutPageNumbers(define("b/glossary", text, headings), text);

  it.each([
    ["It glows.", " 12"],
    ["It “glows.”", " 12–14, 20"],
    ['It "glows."', " 12"],
    ["It glows (softly)", " 12"],
    ["It glows.", " 78-81"],
    ["It glows.", " PC 12"],
    ["It glows.", " 12, 14–15, GMC 20–21"],
    ["It glows. Its light is 5", " 23"],
    ["It glows. Its light is 5", " 23, 25"],
    ["It glows. It burns for 10, 15", " 23"],
    ["Glow softly in darkness", " 424"],
    ["Glow softly in darkness", " 424–425, 430"],
  ])(
    "[DATA-049] takes the page numbers from the end of %j%j",
    (text, pages) => {
      expect(read(`glow (trait) ${text}${pages}`)).toBe(`glow (trait) ${text}`);
    },
  );

  it.each([
    "It glows. See page 12.",
    "It glows. Its light is 15",
    "It glows. It burns for 10, 15",
    "It glows (page 12).",
    "It glows. 12 mites hum.",
    "Its light is 15",
    "Burns for 10, 15",
    "Glow at –2",
  ])("[DATA-049] keeps the number of the sentence in %j", (text) => {
    expect(read(`glow (trait) ${text}`)).toBe(`glow (trait) ${text}`);
  });

  it("[DATA-049] keeps the numbers of a text that no glossary defines", () => {
    expect(read("It glows. 12", ["Shops"])).toBe("It glows. 12");
    const entry = define("b/mite", "It glows. 12");
    expect(withoutPageNumbers(entry, "It glows. 12")).toBe("It glows. 12");
  });
});
