// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ITEM } from "../../draft/item.ts";
import {
  draftOf,
  type Line,
  printed,
  recordsOf,
  rules,
  traits,
} from "./helpers-draft.ts";

const GEAR = ["Goods", "Lamps"];
const item = (name: string, level: string, ...lines: Line[]) =>
  printed([...GEAR, name], { entryType: "ITEM", level, page: "20" }, ...lines);
const table = (...cells: string[][]): Line => ({ kind: "table", cells });
/** A table with a heading of its own, as the end of a section prints it. */
const listOf = (heading: string, ...cells: string[][]) =>
  printed([...GEAR, heading], { page: "30" }, table(...cells));
const COLUMNS = ["Item", "Level", "Price", "Bulk", "Hands"];

const bodyOf = (...lines: Line[]) =>
  recordsOf(ITEM, item("Lamp", "1", ...lines))[0]!["item"];
const todoOf = (...blocks: Parameters<typeof draftOf>[1][]) =>
  [...draftOf(ITEM, ...blocks).files.values()].map((file) =>
    file.split("\n").filter((line) => line.startsWith("# TODO")),
  );

describe("item with an entry", () => {
  it("[DATA-048] drafts an item with two grades", () => {
    const records = recordsOf(
      ITEM,
      item(
        "Oil Lamp",
        "1+",
        traits("Uncommon", "Tech"),
        ...rules(
          "Usage held in 1 hand; Bulk L",
          "Activate [one-action] (manipulate)",
          "It glows.",
          "Type commercial; Level 1; Price 30 credits",
          "Type tactical; Level 5; Price 1,200 credits; Bulk 1",
        ),
      ),
    );
    expect(records).toEqual([
      {
        id: "item.oil-lamp",
        name: "Oil Lamp",
        item: {
          level: 1,
          price: { credits: 30 },
          bulk: { kind: "BULK_KIND_LIGHT" },
          hands: 1,
          usage: "held in 1 hand",
          variants: [
            {
              grade: "ITEM_GRADE_COMMERCIAL",
              level: 1,
              price: { credits: 30 },
            },
            {
              grade: "ITEM_GRADE_TACTICAL",
              level: 5,
              price: { credits: 1200 },
              bulk: { kind: "BULK_KIND_VALUE", value: 1 },
            },
          ],
        },
        traits: [{ name: "tech" }],
        rarity: "RARITY_UNCOMMON",
        text: [
          {
            origin: "TEXT_ORIGIN_VERBATIM_ORC",
            markdown: "Activate [one-action] (manipulate)\n\nIt glows.",
            page: 20,
          },
        ],
        provenance: { sourceId: "test-book", page: 20 },
      },
    ]);
  });

  it("[DATA-048] reads an item without grades", () => {
    expect(
      bodyOf(
        ...rules("Price 5 credits", "Usage worn hat; Bulk —", "It glows."),
      ),
    ).toEqual({
      level: 1,
      price: { credits: 5 },
      bulk: { kind: "BULK_KIND_NEGLIGIBLE" },
      usage: "worn hat",
    });
  });

  it("[DATA-048] notes the values it can't read", () => {
    const blocks = item(
      "Lamp",
      "2+",
      ...rules(
        "Usage held in 1 or 2 hands; Bulk varies",
        "It glows.",
        "Type commercial; Level 1; Price ask; Radius 5 feet; Effect It blinks.",
        "Type tactical; Level 4; Price 9 credits",
      ),
    );
    expect(todoOf(blocks)).toEqual([
      [
        "# TODO level: the heading and the lowest grade differ",
        "# TODO bulk",
        "# TODO hands",
        "# TODO price: commercial",
        "# TODO by grade: Radius, Effect",
        "# TODO text: flavor or mechanics",
      ],
    ]);
  });

  it("[DATA-048] notes the Bulk once when only the grades print it", () => {
    expect(
      todoOf(
        item(
          "Lamp",
          "1+",
          ...rules(
            "It glows.",
            "Type commercial; Level 1; Price 3 credits; Bulk varies",
            "Type tactical; Level 2; Price 4 credits; Bulk 1",
          ),
        ),
      ),
    ).toEqual([
      ["# TODO bulk: commercial", "# TODO text: flavor or mechanics"],
    ]);
  });

  it("[DATA-048] notes the Bulk of a grade and the only price when it can't read them", () => {
    expect(
      todoOf(
        item(
          "Lamp",
          "1+",
          ...rules(
            "Usage worn; Bulk L",
            "It glows.",
            "Type commercial; Level 1; Price 3 credits; Bulk varies",
          ),
        ),
        item("Oil", "1", ...rules("Price ask", "Usage worn; Bulk L", "It.")),
      ),
    ).toEqual([
      ["# TODO bulk: commercial", "# TODO text: flavor or mechanics"],
      ["# TODO price", "# TODO text: flavor or mechanics"],
    ]);
  });

  it("[DATA-048] reads on after a semicolon within a value", () => {
    const lamp = item(
      "Lamp",
      "",
      ...rules(
        "It glows.",
        "Type commercial; Level 2; more in a set; Price 3 credits",
      ),
    );
    expect(recordsOf(ITEM, lamp)[0]).toMatchObject({
      item: { level: 2, price: { credits: 3 } },
    });
  });

  it("[DATA-048] keeps the lines of the grades in the text when one says more", () => {
    const [record] = recordsOf(
      ITEM,
      item(
        "Lamp",
        "0+",
        ...rules(
          "It glows.",
          "Type commercial; Level 0; Price 3 credits",
          "Type tactical; Level 2; Price 9 credits",
          "It glows far.",
        ),
      ),
    );
    expect(record).toMatchObject({
      item: {
        level: 0,
        price: { credits: 3 },
        variants: [{ level: 0 }, { level: 2 }],
      },
      text: [{ markdown: expect.stringContaining("Type commercial; Level 0") }],
    });
  });

  it("[DATA-048] keeps the lines of the grades in the text when one has a further label", () => {
    const textOf = (...more: string[]) =>
      recordsOf(
        ITEM,
        item(
          "Lamp",
          "1+",
          ...rules(
            "It glows.",
            "Type commercial; Level 1; Price 3 credits",
            ["Type tactical; Level 2; Price 9 credits", ...more].join("; "),
          ),
        ),
      )[0]!["text"];
    expect(textOf()).toMatchObject([{ markdown: "It glows." }]);
    expect(textOf("Radius 5 feet")).toMatchObject([
      {
        markdown: [
          "It glows.",
          "Type commercial; Level 1; Price 3 credits",
          "Type tactical; Level 2; Price 9 credits; Radius 5 feet",
        ].join("\n\n"),
      },
    ]);
  });

  it("[DATA-048] notes the level and price that a grade doesn't print", () => {
    expect(
      todoOf(
        item(
          "Lamp",
          "1+",
          ...rules(
            "It glows.",
            "Type commercial; Level 1; Price 3 credits",
            "Type tactical; Level 4",
            "Type advanced; Price 90 credits",
            "Type superior; Level —; Price —",
          ),
        ),
        item(
          "Oil",
          "1",
          ...rules("It glows.", "Type commercial; Level 1; Bulk L"),
        ),
        item("Wick", "", ...rules("Price 3 credits", "It glows.")),
      ).map((lines) => lines.filter((line) => /level|price/.test(line))),
    ).toEqual([
      [
        "# TODO level: the heading and the lowest grade differ",
        "# TODO level: advanced",
        "# TODO price: tactical",
      ],
      ["# TODO price: commercial"],
      ["# TODO level"],
    ]);
  });

  it("[DATA-048] notes a paragraph under a grade", () => {
    const grades = (name: string, ...lines: string[]) =>
      item(name, "1+", ...rules("Usage worn; Bulk L", "It hangs.", ...lines));
    expect(
      todoOf(
        grades(
          "Lamp",
          "Type commercial; Level 1; Price 3 credits",
          "Type tactical; Level 2; Price 9 credits; Radius 5 feet",
          "It glows far.",
        ),
        grades("Oil", "Type commercial; Level 1; Price 3 credits", "It glows."),
        grades("Wick", "Type red; Level 1; Price 3 credits", "It glows."),
      ),
    ).toEqual([
      ["# TODO by grade: Radius, text", "# TODO text: flavor or mechanics"],
      ["# TODO by grade: text", "# TODO text: flavor or mechanics"],
      ["# TODO text: flavor or mechanics"],
    ]);
  });

  it("[DATA-048] makes a record of each type that is no grade", () => {
    const records = recordsOf(
      ITEM,
      item(
        "Glow Stone",
        "1+",
        ...rules(
          "Usage worn; Bulk L",
          "It glows.",
          "Type red; Level 1; Price 5 credits",
          "It is red.",
          "Type commercial blue; Level 2; Price 6 credits",
          "Type tactical blue; Level 4; Price 7 credits",
          "Type big glow stone; Level 3; Price 8 credits",
        ),
      ),
    );
    expect(records.map(({ id, name, item: body }) => [id, name, body])).toEqual(
      [
        [
          "item.glow-stone-red",
          "Glow Stone, red",
          {
            level: 1,
            price: { credits: 5 },
            bulk: { kind: "BULK_KIND_LIGHT" },
            usage: "worn",
          },
        ],
        [
          "item.glow-stone-blue",
          "Glow Stone, blue",
          {
            level: 2,
            price: { credits: 6 },
            bulk: { kind: "BULK_KIND_LIGHT" },
            usage: "worn",
            variants: [
              {
                grade: "ITEM_GRADE_COMMERCIAL",
                level: 2,
                price: { credits: 6 },
              },
              {
                grade: "ITEM_GRADE_TACTICAL",
                level: 4,
                price: { credits: 7 },
              },
            ],
          },
        ],
        [
          "item.big-glow-stone",
          "Big glow stone",
          {
            level: 3,
            price: { credits: 8 },
            bulk: { kind: "BULK_KIND_LIGHT" },
            usage: "worn",
          },
        ],
      ],
    );
    expect(records[0]!["text"]).toEqual([
      expect.objectContaining({ markdown: "It glows.\n\nIt is red." }),
    ]);
    expect(records[1]!["text"]).toEqual([
      expect.objectContaining({ markdown: "It glows." }),
    ]);
  });

  it("[DATA-048] keeps the types of an item together when a line has a grade alone", () => {
    const lines = [
      "Type commercial; Level 1; Price 5 credits",
      "Type red; Level 2; Price 6 credits",
    ];
    for (const types of [lines, lines.toReversed()]) {
      const blocks = item("Glow Stone", "1+", ...rules("It glows.", ...types));
      expect(recordsOf(ITEM, blocks)).toMatchObject([
        {
          id: "item.glow-stone",
          item: {
            level: 1,
            price: { credits: 5 },
            variants: [{ grade: "ITEM_GRADE_COMMERCIAL", level: 1 }],
          },
        },
      ]);
      expect(todoOf(blocks)).toEqual([
        ["# TODO types without a grade: 1", "# TODO text: flavor or mechanics"],
      ]);
    }
  });

  it("[DATA-048] keeps the bonuses of one item together", () => {
    const blocks = item(
      "Edge",
      "2+",
      ...rules(
        "It cuts.",
        "Type +1 edge; Level 2; Price 5 credits",
        "Type +2 edge; Level 10; Price 50 credits",
      ),
    );
    expect(recordsOf(ITEM, blocks)).toMatchObject([
      { id: "item.edge", item: { level: 2, price: { credits: 5 } } },
    ]);
    expect(todoOf(blocks)).toEqual([
      ["# TODO types without a grade: 2", "# TODO text: flavor or mechanics"],
    ]);
  });

  it.each([
    [
      "installed in armor",
      "Lamp",
      {
        installsInto: ["SLOT_KIND_UPGRADE"],
        installHost: [{ kinds: ["ITEM_KIND_ARMOR"] }],
      },
      [],
    ],
    [
      "installed on weapon (sight)",
      "Lamp",
      {
        installsInto: ["SLOT_KIND_UPGRADE"],
        installHost: [{ kinds: ["ITEM_KIND_WEAPON"] }],
        exclusiveGroups: ["sight"],
      },
      [],
    ],
    [
      "installed on a ranged weapon",
      "Lamp",
      {
        installsInto: ["SLOT_KIND_UPGRADE"],
        installHost: [{ kinds: ["ITEM_KIND_WEAPON"] }],
      },
      ["# TODO install host: more than the kind of item"],
    ],
    [
      "installed in a boat",
      "Lamp",
      { installsInto: ["SLOT_KIND_UPGRADE"] },
      ["# TODO install host: more than the kind of item"],
    ],
    [
      "added to a solar weapon",
      "Striking",
      { installsInto: ["SLOT_KIND_STRIKING_CRYSTAL"] },
      ["# TODO install host"],
    ],
    [
      "added to a solar weapon",
      "Weapon Potency",
      { installsInto: ["SLOT_KIND_POTENCY_CRYSTAL"] },
      ["# TODO install host"],
    ],
    [
      "added to a solar weapon",
      "Lamp",
      { installsInto: ["SLOT_KIND_ORBITAL_CRYSTAL"] },
      ["# TODO install host"],
    ],
  ])("[DATA-048] reads where %j puts %s", (usage, name, fields, todo) => {
    const blocks = item(name, "1", ...rules(`Usage ${usage}; Bulk L`, "It."));
    expect(recordsOf(ITEM, blocks)[0]!["item"]).toEqual({
      level: 1,
      bulk: { kind: "BULK_KIND_LIGHT" },
      usage,
      ...fields,
    });
    expect(todoOf(blocks)).toEqual([
      [...todo, "# TODO price", "# TODO text: flavor or mechanics"],
    ]);
  });

  it("[DATA-048] drafts an augmentation and what its implant limit leaves out", () => {
    const over = { entryType: "AUGMENTATION", level: "3" };
    expect(
      recordsOf(
        ITEM,
        printed(
          ["Goods", "Lamp Eye"],
          over,
          ...rules(
            "Price 5 credits",
            "This eye doesn’t count against your total implant limit.",
          ),
        ),
        printed(
          ["Goods", "Lamp Ear"],
          over,
          ...rules("Price 5 credits", "It hears your implant limit."),
        ),
      ).map((record) => record["item"]),
    ).toEqual([
      {
        level: 3,
        price: { credits: 5 },
        augmentation: true,
        implantExemption: {},
      },
      { level: 3, price: { credits: 5 }, augmentation: true },
    ]);
  });

  it("[DATA-048] notes that a grenade's statistics are in its text", () => {
    expect(
      todoOf(
        item(
          "Lamp",
          "1",
          traits("Grenade"),
          ...rules("Price 5 credits", "Boom."),
        ),
      ),
    ).toEqual([
      ["# TODO weapon statistics", "# TODO text: flavor or mechanics"],
    ]);
  });

  it("[DATA-048] notes each activation and that the text can be flavor", () => {
    expect(
      todoOf(
        item(
          "Lamp",
          "1",
          ...rules(
            "Price 5 credits",
            "Activate [one-action] (manipulate)",
            "It glows.",
            "Activate—Dim [reaction]",
          ),
        ),
        item("Oil", "1", ...rules("Price 5 credits", "Usage worn"), {
          kind: "caption",
          text: "A jar of oil",
        }),
      ),
    ).toEqual([
      [
        "# TODO by hand: b/goods/lamps/lamp@p20#rules-2",
        "# TODO by hand: b/goods/lamps/lamp@p20#rules-4",
        "# TODO text: flavor or mechanics",
      ],
      ["# TODO no text"],
    ]);
  });

  it("[DATA-048] leaves out what a precious material makes of other items", () => {
    expect(
      recordsOf(
        ITEM,
        printed(
          ["Goods", "Precious Ammunition & Weapons", "Tin Lamp"],
          { entryType: "ITEM", level: "2" },
          ...rules("Price 5 credits", "It shines."),
        ),
      ),
    ).toEqual([]);
  });
});

describe("launcher with an entry", () => {
  const TRACKING = (value: string) => [
    { name: "tech" },
    { name: "tracking", value },
  ];

  it("[DATA-048] drafts the weapon and what each grade makes of it", () => {
    const blocks = item(
      "Lamp Thrower",
      "0+",
      traits("Tech"),
      ...rules(
        "Usage held in 2 hands; Bulk 3",
        "Activate [two-actions] Area Fire",
        "It holds up to four grenades. It is an advanced ranged weapon, has a reload of 0, and a range 100 feet.",
        "Type commercial; Level 0; Price 5 credits",
        "Type tactical; Level 2; Price 10 credits",
        "The weapon gains the tracking +1 trait, 1 upgrade slot, and the range is 150 feet.",
        "Type elite; Level 12; Price 90 credits",
        "The weapon gains 2 upgrade slots and a bright lamp.",
      ),
    );
    const weapon = {
      category: "WEAPON_CATEGORY_ADVANCED",
      reload: 0,
      range: 100,
      magazine: 4,
      launches: {},
    };
    const [record] = recordsOf(ITEM, blocks);
    expect(record).toMatchObject({
      traits: [{ name: "tech" }],
      item: { hands: 2, weapon },
    });
    expect((record!["item"] as Record<string, unknown>)["variants"]).toEqual([
      {
        grade: "ITEM_GRADE_COMMERCIAL",
        level: 0,
        price: { credits: 5 },
      },
      {
        grade: "ITEM_GRADE_TACTICAL",
        level: 2,
        price: { credits: 10 },
        weapon: { ...weapon, range: 150, upgradeSlots: 1 },
        traits: TRACKING("1"),
      },
      {
        grade: "ITEM_GRADE_ELITE",
        level: 12,
        price: { credits: 90 },
        weapon: { ...weapon, upgradeSlots: 2 },
      },
    ]);
    expect(todoOf(blocks)).toEqual([
      ["# TODO by grade: text", "# TODO text: flavor or mechanics"],
    ]);
  });

  it("[DATA-048] notes the statistics that a launcher prints in no form it can read", () => {
    const blocks = item(
      "Lamp Tube",
      "0+",
      traits("Tech"),
      ...rules(
        "Usage installed in armor; Bulk 1",
        "It takes a while to load.",
        "Activate—Launch [one-action] (attack) Effect You launch it.",
        "Type commercial; Level 0; Price 5 credits",
        "This lamp tube has a range of 20 feet and the tracking +1 trait.",
        "Type tactical; Level 2; Price 10 credits",
        "This lamp tube has a range of 30 feet and the tracking +2 trait.",
      ),
    );
    expect(recordsOf(ITEM, blocks)[0]!["item"]).toMatchObject({
      weapon: { range: 20, launches: { actions: 1 } },
      variants: [
        { traits: TRACKING("1") },
        {
          weapon: { range: 30, launches: { actions: 1 } },
          traits: TRACKING("2"),
        },
      ],
    });
    expect(todoOf(blocks)).toEqual([
      [
        "# TODO weapon category",
        "# TODO reload",
        "# TODO magazine",
        "# TODO by hand: b/goods/lamps/lamp-tube@p20#rules-4",
        "# TODO text: flavor or mechanics",
      ],
    ]);
  });

  it("[DATA-048] names the grades whose statistics of a launcher it can't read", () => {
    const launch = (magazine: string) =>
      `Activate—Launch [one-action] (attack) Effect You launch it. ${magazine}`;
    const blocks = item(
      "Lamp Tube",
      "0+",
      traits("Tech"),
      ...rules(
        "Usage installed in armor; Bulk 1",
        launch(""),
        "Type commercial; Level 0; Price 5 credits",
        "This lamp tube has a range of 20 feet and the tracking +1 trait.",
        "Type tactical; Level 2; Price 10 credits",
        "This lamp tube has the tracking +2 trait.",
        "Type elite; Level 9; Price 90 credits",
        "This lamp tube has the tracking +3 trait.",
      ),
    );
    const notes = todoOf(blocks)[0]!;
    expect(notes).toContain("# TODO range: tactical, elite");
    expect(notes).toContain("# TODO magazine");
  });

  it("[DATA-048] drafts a launcher without grades, and no weapon for a grenade", () => {
    const lines = rules(
      "Price 5 credits",
      "Activate [two-actions] Area Fire",
      "It has a reload of 1 and holds up to a few grenades.",
    );
    const blocks = [
      item("Lamp Tube", "1", ...lines),
      item("Lamp Bomb", "1", traits("Grenade"), ...lines),
    ];
    const [launcher, grenade] = recordsOf(ITEM, ...blocks);
    expect(launcher).toMatchObject({ item: { weapon: { launches: {} } } });
    expect(launcher).not.toHaveProperty("item.weapon.magazine");
    const notes = todoOf(...blocks)[0]!;
    expect(notes).toContain("# TODO magazine");
    expect(notes).not.toContain("# TODO reload");
    expect(grenade).not.toHaveProperty("item.weapon");
  });

  it("[DATA-048] notes what a grade of a launcher prints in no form it can read", () => {
    const blocks = item(
      "Lamp Tube",
      "0+",
      ...rules(
        "Usage held in 2 hands; Bulk 1",
        "Activate [two-actions] Area Fire",
        "Type commercial; Level 0; Price 5 credits",
        "Its range is 20 feet and it glows.",
      ),
    );
    expect(recordsOf(ITEM, blocks)).toMatchObject([
      { item: { weapon: { range: 20 } } },
    ]);
    expect(todoOf(blocks)[0]).toContain("# TODO by grade: text");
  });

  it("[DATA-048] writes a magazine that holds zero grenades", () => {
    const [launcher] = recordsOf(
      ITEM,
      item(
        "Lamp Tube",
        "1",
        ...rules(
          "Price 5 credits",
          "Activate [two-actions] Area Fire",
          "It holds up to zero grenades.",
        ),
      ),
    );
    expect(launcher).toHaveProperty("item.weapon.magazine", 0);
  });
});

describe("item of a table row", () => {
  const gear = (...rows: string[][]) =>
    recordsOf(ITEM, listOf("Lamps", COLUMNS, ...rows));

  it("[DATA-048] drafts a row and the grades of its item", () => {
    expect(
      gear(
        ["Wick, commercialT", "0", "2", "L", "1"],
        ["Snuffer", "1", "1,500", "—", "—"],
        ["Wick, tactical T", "3", "50", "1", "1"],
        ["T This item has the tech trait.", "", "", "", ""],
      ),
    ).toEqual([
      {
        id: "item.wick",
        name: "Wick",
        item: {
          level: 0,
          price: { credits: 2 },
          bulk: { kind: "BULK_KIND_LIGHT" },
          hands: 1,
          variants: [
            {
              grade: "ITEM_GRADE_COMMERCIAL",
              level: 0,
              price: { credits: 2 },
            },
            {
              grade: "ITEM_GRADE_TACTICAL",
              level: 3,
              price: { credits: 50 },
              bulk: { kind: "BULK_KIND_VALUE", value: 1 },
            },
          ],
        },
        rarity: "RARITY_COMMON",
        traits: [{ name: "tech" }],
        provenance: { sourceId: "test-book", page: 30 },
      },
      {
        id: "item.snuffer",
        name: "Snuffer",
        item: {
          level: 1,
          price: { credits: 1500 },
          bulk: { kind: "BULK_KIND_NEGLIGIBLE" },
        },
        rarity: "RARITY_COMMON",
        provenance: { sourceId: "test-book", page: 30 },
      },
    ]);
  });

  it("[DATA-048] reads the marks of a row's name", () => {
    const records = gear(
      ["Bright wickU", "1", "2", "L", "1 or 2*"],
      ["Rope, commercial (50 Feet)", "0", "2", "L", "—"],
      ["Matches (10)", "0", "2", "—", "—"],
      ["Horn, commercial (Heavy)", "0", "2", "—", "—"],
      ["Horn, commercial (Handheld)", "0", "2", "—", "—"],
      ["Hood,advanced", "0", "2", "—", "—"],
    );
    expect(records.map(({ id, name }) => [id, name])).toEqual([
      ["item.bright-wick", "Bright wick"],
      ["item.rope", "Rope"],
      ["item.matches", "Matches"],
      ["item.horn-heavy", "Horn, heavy"],
      ["item.horn-handheld", "Horn, handheld"],
      ["item.hood", "Hood"],
    ]);
    expect(records[0]).toMatchObject({
      rarity: "RARITY_UNCOMMON",
    });
    expect(records[0]).not.toHaveProperty("item.hands");
    expect(records[2]).toMatchObject({ item: { unitSize: 10 } });
  });

  it("[DATA-048] notes what it leaves out of a row", () => {
    expect(
      todoOf(
        listOf(
          "Lamps",
          COLUMNS,
          ["Rope (50 Feet)", "0", "2", "L", "1 or 2*"],
          ["Oil", "0", "2", "L", "1"],
        ),
        listOf(
          "Fuel",
          ["Ammunition", "Item Level", "Price", "Magazine", "Bulk"],
          ["Fuel, commercial", "0", "2", "10", "L"],
        ),
      ),
    ).toEqual([
      [
        "# TODO hands: 1 or 2",
        "# TODO name: a size in brackets",
        "# TODO no text",
      ],
      ["# TODO no text"],
      ["# TODO capacity of its magazine", "# TODO no text"],
    ]);
  });

  it("[DATA-048] gives a row the paragraph that names it", () => {
    const [wick, snuffer, box] = recordsOf(
      ITEM,
      printed(
        GEAR,
        { page: "28" },
        ...rules(
          "Lamps burn.",
          "Wick: It burns.",
          "It smells: badly.",
          "Snuffer: It quenches.",
          "Boxes: They hold oil.",
        ),
      ),
      printed(["Goods", "Traits"], {}, ...rules("Snuffer: Not this one.")),
      listOf(
        "Lamps",
        COLUMNS,
        ["Wick", "0", "2", "L", "1"],
        ["Snuffer", "0", "2", "L", "1"],
        ["Box, designer", "0", "2", "L", "1"],
      ),
    );
    const text = (markdown: string) => [
      { origin: "TEXT_ORIGIN_VERBATIM_ORC", markdown, page: 28 },
    ];
    expect(wick!["text"]).toEqual(text("It burns.\n\nIt smells: badly."));
    expect(wick!["provenance"]).toEqual({ sourceId: "test-book", page: 30 });
    expect(snuffer!["text"]).toEqual(text("It quenches."));
    expect(box!["text"]).toEqual(text("They hold oil."));
  });

  const ROW = ["3", "9", "L", "1"];
  const spanning = (pageEnd: number, ...cells: string[][]) =>
    printed(
      [...GEAR, "Lamp List"],
      { page: "30", pdfPage: 31, pageEnd },
      table(...cells),
    );
  const pagesIn = (...blocks: Parameters<typeof draftOf>[1][]) =>
    recordsOf(ITEM, ...blocks).map(({ name, provenance }) => [
      name,
      (provenance as { page?: number }).page,
    ]);

  it("[DATA-048] gives a row the page below whose column headings it stands", () => {
    const blocks = spanning(
      33,
      COLUMNS,
      ["Oil lamp", ...ROW],
      ["Wick lamp, commercial", ...ROW],
      COLUMNS,
      ["Wick lamp, tactical", ...ROW],
      ["Gas lamp", ...ROW],
      COLUMNS,
      ["Arc lamp", ...ROW],
    );
    expect(pagesIn(blocks)).toEqual([
      ["Oil lamp", 30],
      ["Wick lamp", 30],
      ["Gas lamp", 31],
      ["Arc lamp", 32],
    ]);
    expect(todoOf(blocks).flat().join()).not.toContain("page");
  });

  it.each([
    [32, "30 or 31"],
    [33, "30 to 32"],
  ])(
    "[DATA-048] notes the pages of a table up to PDF page %i that doesn't repeat its column headings on each",
    (pageEnd, pages) => {
      const blocks = spanning(
        pageEnd,
        COLUMNS,
        ["Oil lamp", ...ROW],
        ...(pageEnd === 33 ? [COLUMNS] : []),
        ["Gas lamp", ...ROW],
      );
      expect(pagesIn(blocks)).toEqual([
        ["Oil lamp", 30],
        ["Gas lamp", 30],
      ]);
      for (const lines of todoOf(blocks))
        expect(lines).toContain(`# TODO page: ${pages}`);
    },
  );

  it("[DATA-048] drafts the rows of a table of grenades", () => {
    const blocks = listOf(
      "Grenades",
      ["Grenade", "Level", "Price", "Bulk"],
      ["Spark bomb", "1", "9", "L"],
    );
    expect(pagesIn(blocks)).toEqual([["Spark bomb", 30]]);
  });

  it("[DATA-048] makes no record of an item with an entry, or of another table", () => {
    expect(
      recordsOf(
        ITEM,
        item("Oil Lamp", "1", ...rules("Price 5 credits", "It glows.")),
        listOf("Lamps", COLUMNS, ["Oil lamp, commercial", "1", "5", "L", "1"]),
        listOf("Bonuses", COLUMNS, ["+1 oil lamp", "2", "35", "L", "1"]),
        listOf("Grades", ["Grade", "Level", "Price"], ["Tactical", "1", "5"]),
        listOf("Damage", ["Item", "Level"], ["Wick", "1"]),
      ).map(({ id }) => id),
    ).toEqual(["item.oil-lamp"]);
  });
});

describe("weapon of a table row", () => {
  const MELEE = [
    "Weapon (Commercial)",
    "Item Level",
    "Price",
    "Damage",
    "Bulk",
    "Hands",
    "Upgrades",
    "Group",
    "Weapon Traits",
  ];
  const RANGED = MELEE.toSpliced(4, 0, "Range", "Reload").toSpliced(
    8,
    0,
    "Magazine",
    "Expend",
  );
  const weapons = (...rows: string[][]) => listOf("Weapons", ...rows);

  it("[DATA-048] drafts a melee weapon", () => {
    expect(
      recordsOf(
        ITEM,
        weapons(["Martial Melee Weapons"], MELEE, [
          "Snuff rod",
          "0",
          "20",
          "1d8 S",
          "1",
          "2",
          "1",
          "Sword",
          "Analog, thrown 10 ft., deadly d8, professional (Crafting), and versatile P",
        ]),
      ),
    ).toEqual([
      {
        id: "item.snuff-rod",
        name: "Snuff rod",
        item: {
          level: 0,
          price: { credits: 20 },
          bulk: { kind: "BULK_KIND_VALUE", value: 1 },
          hands: 2,
          weapon: {
            damage: { dice: 1, die: 8, damageTypeId: "damage-type.slashing" },
            groupId: "weapon-group.sword",
            upgradeSlots: 1,
            category: "WEAPON_CATEGORY_MARTIAL",
          },
        },
        rarity: "RARITY_COMMON",
        traits: [
          { name: "analog" },
          { name: "thrown", value: "10" },
          { name: "deadly", value: "d8" },
          { name: "professional", value: "crafting" },
          { name: "versatile", value: "P" },
        ],
        provenance: { sourceId: "test-book", page: 30 },
      },
    ]);
  });

  it("[DATA-048] drafts ranged weapons below a heading printed again", () => {
    const row = (name: string, traits: string) => [
      name,
      "1",
      "95",
      "1d8 So",
      "20 ft.",
      "1",
      "L",
      "1",
      "10 charges",
      "2",
      "–",
      "Shock",
      traits,
    ];
    const records = recordsOf(
      ITEM,
      weapons(
        ["Simple Ranged Weapons"],
        RANGED,
        row("Glow gun", "Area (cone), ranged trip"),
        ["Advanced Ranged Weapons"],
        RANGED,
        row("Glare gun", "Area (burst 10 ft.), boost 1d10, volley 30 ft."),
      ),
    );
    expect(records).toMatchObject([
      {
        item: {
          level: 1,
          weapon: {
            damage: { dice: 1, die: 8, damageTypeId: "damage-type.sonic" },
            groupId: "weapon-group.shock",
            range: 20,
            reload: 1,
            magazine: 10,
            expend: 2,
            category: "WEAPON_CATEGORY_SIMPLE",
            area: { shape: "AREA_SHAPE_CONE" },
          },
        },
        traits: [{ name: "area", value: "cone" }, { name: "ranged trip" }],
      },
      {
        item: {
          weapon: {
            category: "WEAPON_CATEGORY_ADVANCED",
            area: { shape: "AREA_SHAPE_BURST", size: 10 },
          },
        },
        traits: [
          { name: "area", value: "burst 10" },
          { name: "boost", value: "1d10" },
          { name: "volley", value: "30" },
        ],
      },
    ]);
  });

  it("[DATA-048] notes the kind of ammunition that a magazine cell prints", () => {
    const row = (name: string, magazine: string) => [
      ...[name, "1", "50", "1d8 So", "20", "1", "1", "2", magazine],
      ...["2", "0", "Shock", "Tech"],
    ];
    const blocks = weapons(
      ["Simple Ranged Weapons"],
      RANGED,
      row("Glow gun", "10 charges"),
      row("Glare gun", "10"),
      row("Gleam gun", "–"),
    );
    const kind = "# TODO magazine: the kind of ammunition has no field";
    expect(todoOf(blocks).map((todo) => todo.includes(kind))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("[DATA-048] notes a boost whose number of dice isn't printed", () => {
    const row = (name: string, traits: string) => [
      name,
      "1",
      "50",
      "1d8 So",
      "20",
      "1",
      "10",
      "2",
      "1",
      "2",
      "0",
      "Shock",
      traits,
    ];
    const { files } = draftOf(
      ITEM,
      weapons(
        ["Simple Ranged Weapons"],
        RANGED,
        row("Glow gun", "Boost d10"),
        row("Glare gun", "Boost 1d10, fatal d10"),
      ),
    );
    const note =
      "# TODO trait value: boost d10, the number of dice isn't printed";
    expect(files.get("item.glow-gun")).toContain(note);
    expect(files.get("item.glare-gun")).not.toContain("trait value");
  });

  it("[DATA-048] makes the modes of a modular weapon", () => {
    const row = (name: string, damage: string, traits: string) => [
      name,
      "0",
      "5",
      damage,
      "1",
      "1",
      "1",
      "Club",
      traits,
    ];
    const blocks = weapons(
      ["Simple Melee Weapons"],
      MELEE,
      row(
        "Lamp pole",
        "1d6 Modular",
        "Reach, modular (P, analog and thrown 20 ft., or So, critical (sonic), powered, and tech)",
      ),
      row("Lamp arc", "1d4 E", "Modular (arc or nonlethal), tech"),
    );
    const [pole, arc] = recordsOf(ITEM, blocks);
    const modular =
      "P, analog and thrown 20 ft., or So, critical (sonic), powered, and tech";
    expect(pole).toMatchObject({
      item: {
        weapon: {
          modes: [
            {
              id: "piercing",
              label: "Piercing",
              damage: { dice: 1, die: 6, damageTypeId: "damage-type.piercing" },
              traits: [
                { name: "reach" },
                { name: "modular", value: modular },
                { name: "analog" },
                { name: "thrown", value: "20" },
              ],
            },
            {
              id: "sonic",
              label: "Sonic",
              damage: { dice: 1, die: 6, damageTypeId: "damage-type.sonic" },
              traits: [
                { name: "reach" },
                { name: "modular", value: modular },
                { name: "critical", value: "sonic" },
                { name: "powered" },
                { name: "tech" },
              ],
            },
          ],
        },
      },
    });
    expect(pole).not.toHaveProperty("item.weapon.damage");
    expect(arc).toMatchObject({
      item: {
        weapon: {
          damage: { damageTypeId: "damage-type.electricity" },
          modes: [
            {
              id: "arc",
              label: "Arc",
              traits: [
                { name: "modular", value: "arc or nonlethal" },
                { name: "tech" },
                { name: "arc" },
              ],
            },
            { id: "nonlethal", label: "Nonlethal" },
          ],
        },
      },
    });
    expect(arc).not.toHaveProperty("item.weapon.modes.0.damage");
  });

  it("[DATA-048] drafts an unarmed attack and a row without values", () => {
    const blocks = [
      listOf(
        "Unarmed Attacks",
        ["Unarmed Attack", "Price", "Damage", "Bulk", "Hands", "Group"],
        ["Elbow", "—", "1d4 B", "—", "1", "Brawling"],
      ),
      weapons(
        ["Martial Melee Weapons"],
        MELEE,
        ["Lamp bash", "–", "–", "1d4 B", "–", "1", "–", "Shield", "–"],
        ["Lamp glove", "0", "1", "1d6", "–", "1", "1", "Shock", "Free-hand"],
        ["Lamp ring", "0", "1", "1d6 X", "–", "0", "1", "Shock", "Free-hand"],
      ),
    ];
    expect(recordsOf(ITEM, ...blocks)).toMatchObject([
      { item: { hands: 1, weapon: { category: "WEAPON_CATEGORY_UNARMED" } } },
      { id: "item.lamp-bash", rarity: "RARITY_COMMON" },
      { item: { hands: 1, weapon: { damage: { dice: 1, die: 6 } } } },
      { item: { hands: 0 } },
    ]);
    expect(recordsOf(ITEM, ...blocks)[1]).not.toHaveProperty("traits");
    expect(todoOf(...blocks)).toEqual([
      // Its table has no column for the level.
      ["# TODO level", "# TODO no text"],
      ["# TODO no text"],
      ["# TODO damage type", "# TODO no text"],
      ["# TODO damage type", "# TODO no text"],
    ]);
  });

  it("[DATA-048] writes a printed 0 and leaves out a dash", () => {
    const row = (name: string, level: string, value: string) => [
      ...[name, level, "1", "1d4 F", `${value} ft.`, value, "1", "2"],
      ...[value, value, value, "Shock", "Tech"],
    ];
    const [none, dash] = recordsOf(
      ITEM,
      weapons(["Simple Ranged Weapons"], RANGED, row("Lamp gun", "0", "0"), [
        "Lamp bow",
        "—",
        "1",
        "1d4 F",
        ...Array<string>(7).fill("—"),
        "Bow",
        "—",
      ]),
    ).map((record) => record["item"]);
    expect(none).toMatchObject({
      level: 0,
      weapon: { range: 0, reload: 0, magazine: 0, expend: 0, upgradeSlots: 0 },
    });
    expect(dash).toEqual({
      price: { credits: 1 },
      bulk: { kind: "BULK_KIND_NEGLIGIBLE" },
      weapon: {
        damage: { dice: 1, die: 4, damageTypeId: "damage-type.fire" },
        groupId: "weapon-group.bow",
        category: "WEAPON_CATEGORY_SIMPLE",
      },
    });
  });

  it("[DATA-048] leaves out a level that a grade doesn't print", () => {
    const lamp = item(
      "Lamp",
      "",
      ...rules("It glows.", "Type commercial; Price 3 credits; Bulk L"),
    );
    expect(recordsOf(ITEM, lamp)[0]!["item"]).toEqual({
      price: { credits: 3 },
      bulk: { kind: "BULK_KIND_LIGHT" },
      variants: [{ grade: "ITEM_GRADE_COMMERCIAL", price: { credits: 3 } }],
    });
    expect(todoOf(lamp)).toEqual([
      ["# TODO level: commercial", "# TODO text: flavor or mechanics"],
    ]);
  });

  it("[DATA-048] notes the values of a weapon that it can't read", () => {
    expect(
      todoOf(
        weapons(["Simple Ranged Weapons"], RANGED, [
          ...["Lamp gun", "0", "1", "1d4 F", "far", "1", "1", "2", "5", "1"],
          ...["1", "Shock", "Area (ring)"],
        ]),
      ),
    ).toEqual([["# TODO area", "# TODO range", "# TODO no text"]]);
  });

  it("[DATA-048] notes that the text of a row can be flavor", () => {
    expect(
      todoOf(
        printed(
          [...GEAR, "Simple"],
          {},
          ...rules("Rod: It is old.", "Wick: It burns."),
        ),
        weapons(["Simple Melee Weapons"], MELEE, [
          "Rod",
          "0",
          "2",
          "1d4 B",
          "1",
          "1",
          "1",
          "Club",
          "Analog",
        ]),
        listOf("Lamps", COLUMNS, ["Wick", "0", "2", "L", "1"]),
      ),
    ).toEqual([
      ["# TODO text: flavor or mechanics"],
      ["# TODO text: flavor or mechanics"],
    ]);
  });
});

describe("armor and shield of a table row", () => {
  it.each([
    ["Light Armor", "ARMOR_CATEGORY_LIGHT"],
    ["Medium Armor", "ARMOR_CATEGORY_MEDIUM"],
    ["Heavy Armor", "ARMOR_CATEGORY_HEAVY"],
    ["Unarmored", "ARMOR_CATEGORY_UNARMORED"],
  ])("[DATA-048] drafts armor of the table %s", (heading, category) => {
    expect(
      recordsOf(
        ITEM,
        listOf(
          heading,
          [
            "Armor (Commercial)",
            "Item Level",
            "Price",
            "AC Bonus",
            "Dex Cap",
            "Check Penalty",
            "Speed Penalty",
            "Strength",
            "Bulk",
            "Upgrades",
            "Group",
            "Armor Traits",
          ],
          ["No armor", ..."————————".split(""), "—", "—", "Exposed"],
          [
            ...["Lamp Suit", "0", "60", "+4", "+1", "–2", "–5", "+3"],
            ...["2", "1", "Plate", "Bulwark, tech"],
          ],
        ),
      ),
    ).toMatchObject([
      {
        id: "item.lamp-suit",
        item: {
          price: { credits: 60 },
          bulk: { kind: "BULK_KIND_VALUE", value: 2 },
          armor: {
            acBonus: 4,
            dexCap: 1,
            checkPenalty: 2,
            speedPenalty: 5,
            upgradeSlots: 1,
            category,
            strengthRequirement: 3,
            groupId: "armor-group.plate",
          },
        },
        traits: [{ name: "bulwark" }, { name: "tech" }],
      },
    ]);
  });

  it("[DATA-048] writes a printed 0 of armor and shields", () => {
    expect(
      recordsOf(
        ITEM,
        listOf(
          "Light Armor",
          [
            ...["Armor", "Level", "Price", "AC Bonus", "Dex Cap"],
            ...["Check Penalty", "Speed Penalty", "Strength", "Upgrades"],
          ],
          ["Lamp Coat", "0", "0", "+0", "+0", "0", "0 ft.", "+0", "0"],
        ),
        listOf(
          "Shields",
          [
            ...["Shield", "Level", "Price", "AC Bonus", "Speed Penalty"],
            ...["Hardness", "HP (BT)"],
          ],
          ["Lid", "0", "0", "+0", "0", "0", "0 (0)"],
        ),
      ).map((record) => record["item"]),
    ).toEqual([
      {
        level: 0,
        price: { credits: 0 },
        armor: {
          acBonus: 0,
          dexCap: 0,
          checkPenalty: 0,
          speedPenalty: 0,
          strengthRequirement: 0,
          upgradeSlots: 0,
          category: "ARMOR_CATEGORY_LIGHT",
        },
      },
      {
        level: 0,
        price: { credits: 0 },
        hands: 1,
        shield: {
          acBonus: 0,
          speedPenalty: 0,
          hardness: 0,
          hp: 0,
          brokenThreshold: 0,
        },
      },
    ]);
  });

  it("[DATA-048] notes the values of armor and shields that it can't read", () => {
    expect(
      todoOf(
        listOf(
          "Suits",
          ["Armor", "Level", "Price", "AC Bonus", "Bulk"],
          ["Lamp Suit", "0", "60", "some", "1"],
        ),
        listOf(
          "Light Armor",
          ["Armor", "Level", "Price", "AC Bonus", "Bulk"],
          ["Lamp Coat", "0", "60", "+1", "1"],
        ),
        listOf(
          "Shields",
          ["Shield", "Level", "Price", "Bulk", "Hardness", "HP (BT)"],
          ["Lid", "0", "15", "L", "hard", "8"],
        ),
      ),
    ).toEqual([
      ["# TODO armor category", "# TODO ac bonus", "# TODO no text"],
      ["# TODO no text"],
      [
        "# TODO hands: not printed, set by the traits",
        "# TODO hit points and broken threshold",
        "# TODO hardness",
        "# TODO no text",
      ],
    ]);
  });

  it("[DATA-048] drafts shields", () => {
    const row = (name: string, ac: string, speed: string, traits: string) => [
      ...[name, "0", "15", ac, speed, "L", "4", "8 (5)"],
      traits,
    ];
    const blocks = listOf(
      "Shields",
      [
        ...["Shield", "Level", "Price", "AC Bonus1", "Speed Penalty", "Bulk"],
        ...["Hardness", "HP (BT)", "Traits"],
      ],
      row("Lid, commercial", "+3/+42", "–10 ft.", "Analog, hefty +2"),
      row("Lens", "+1", "—", "Installed, tech"),
    );
    expect(recordsOf(ITEM, blocks)).toMatchObject([
      {
        id: "item.lid",
        item: {
          hands: 1,
          shield: {
            acBonus: 3,
            coverAcBonus: 4,
            speedPenalty: 10,
            hardness: 4,
            hp: 8,
            brokenThreshold: 5,
          },
        },
        traits: [{ name: "analog" }, { name: "hefty", value: "2" }],
      },
      {
        item: {
          hands: 0,
          shield: { acBonus: 1, hardness: 4, hp: 8, brokenThreshold: 5 },
        },
      },
    ]);
    expect(recordsOf(ITEM, blocks)[0]).not.toHaveProperty("item.variants");
    expect(todoOf(blocks)).toEqual([
      [
        "# TODO hands: not printed, set by the traits",
        "# TODO grade: commercial, not a variant",
        "# TODO no text",
      ],
      ["# TODO hands: not printed, set by the traits", "# TODO no text"],
    ]);
  });
});
