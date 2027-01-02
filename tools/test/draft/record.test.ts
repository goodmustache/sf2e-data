// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { FEAT } from "../../draft/feat.ts";
import {
  costOf,
  type DraftType,
  draftType,
  idsOf,
  type Labels,
  readEntry,
} from "../../draft/record.ts";
import { entriesOf, headingsOf } from "../../corpus-text.ts";
import type { Block, Glyph } from "../../extract/types.ts";
import { type Line, printed, rules, traits } from "./helpers-draft.ts";

const LABELS: Labels = { Trigger: "field", Range: "text", Area: "text" };

const read = (...lines: Line[]) =>
  readEntry(
    entriesOf(printed(["Lamps", "Glow"], { page: "7" }, ...lines))[0]!,
    { labels: LABELS },
  );

const feat = (name: string, page: string, ...lines: Line[]): Block[] =>
  printed(
    ["Feats", name],
    { entryType: "FEAT", level: "1", page },
    traits("GENERAL"),
    ...lines,
  );

describe("readEntry", () => {
  it("[DATA-045] takes a labelled line with a field out of the text and keeps the others", () => {
    const got = read(
      ...rules("Range 5 feet; Area a lamp", "Trigger It is dark.", "It glows."),
    );
    const id = (line: number) => `b/lamps/glow@p7#rules-${line}`;
    expect(got.fields).toEqual(
      new Map([
        ["Range", { id: id(1), text: "5 feet", page: "7" }],
        ["Area", { id: id(1), text: "a lamp", page: "7" }],
        ["Trigger", { id: id(2), text: "It is dark.", page: "7" }],
      ]),
    );
    expect(got.markdown).toBe("Range 5 feet; Area a lamp\n\nIt glows.");
  });

  it("[DATA-056] keeps the skills after a semicolon in a line of secondary checks", () => {
    const [entry] = entriesOf(
      printed(
        ["Lamps", "Glow"],
        {},
        ...rules(
          "Primary Check Lamps; Secondary Checks Oil; Wick Lore",
          "It glows.",
        ),
      ),
    );
    const { fields, markdown } = readEntry(entry!, {
      labels: { "Primary Check": "field", "Secondary Checks": "field" },
    });
    expect([...fields].map(([label, { text }]) => [label, text])).toEqual([
      ["Primary Check", "Lamps"],
      ["Secondary Checks", "Oil; Wick Lore"],
    ]);
    expect(markdown).toBe("It glows.");
  });

  it("[DATA-045] keeps a whole line in the text when one of its labels has no field", () => {
    const got = read(...rules("Trigger Dusk falls; Range 5 feet", "It glows."));
    expect(got.fields.get("Trigger")?.text).toBe("Dusk falls");
    expect(got.markdown).toBe("Trigger Dusk falls; Range 5 feet\n\nIt glows.");
  });

  it("[DATA-045] reads a label only at the head of an entry", () => {
    const got = read(...rules("It glows.", "Trigger It glows again."));
    expect(got.fields.size).toBe(0);
    expect(got.markdown).toBe("It glows.\n\nTrigger It glows again.");
  });

  it.each([
    ["without a full stop", "Wattage 40 watts"],
    ["before a sentence", "Wattage You need a socket."],
    ["after a known one", "Range 5 feet; Wattage 40"],
  ])("[DATA-045] fails on an unknown label %s", (_, line) => {
    expect(() => read(...rules(line, "It glows."))).toThrow(
      /^b\/lamps\/glow@p7: unknown label in b\/lamps\/glow@p7#rules-1$/,
    );
  });

  it("[DATA-045] reads a sentence with a capitalised second word as text", () => {
    expect(read(...rules("Choose Arcana or Lamps.")).markdown).toBe(
      "Choose Arcana or Lamps.",
    );
  });

  it("[DATA-045] reads a paragraph of sentences whose end is missing as text", () => {
    const text = "It glows. Lamps near you glow as if";
    expect(read(...rules(text)).markdown).toBe(text);
  });

  it.each(["It glows (dimly).", "It says, “Glow!”", "Choose one:"])(
    "[DATA-045] sees that %j ends",
    (text) => {
      expect(read(...rules(text)).markdown).toBe(text);
    },
  );

  it("[DATA-045] fails on an unknown block kind", () => {
    expect(() => read({ kind: "form", text: "Secret words" })).toThrow(
      /^b\/lamps\/glow@p7: unknown block kind form in b\/lamps\/glow@p7#form-1$/,
    );
  });

  it("[DATA-045] lets a type say what it does with a block kind", () => {
    const [entry] = entriesOf(
      printed(
        ["Lamps", "Glow"],
        {},
        { kind: "form", text: "Dropped" },
        { kind: "flavor", text: "Kept." },
      ),
    );
    expect(
      readEntry(entry!, {
        labels: {},
        kinds: { form: "skip", flavor: "text" },
      }).markdown,
    ).toBe("Kept.");
  });

  it("[DATA-045] leaves out captions and writes tables as Markdown", () => {
    const got = read(
      ...rules("Choose:"),
      { kind: "caption", text: "Glow: A Lamp" },
      {
        kind: "table",
        cells: [["Lamp", "Light"], ["Old | new", ""], ["Banner"]],
      },
    );
    expect(got.markdown).toBe(
      "Choose:\n\n| Lamp | Light |\n| --- | --- |\n| Old \\| new |  |\n| Banner |  |",
    );
  });

  it.each([
    [
      "one item to a paragraph",
      ["Pick:", "• Alto", "• Bass", "It hums."],
      "Pick:\n\n- Alto\n- Bass\n\nIt hums.",
    ],
    [
      "several in one paragraph",
      ["Pick one: • a hum • a hymn. It is slow."],
      "Pick one:\n\n- a hum\n- a hymn. It is slow.",
    ],
    [
      "a bullet on its own line",
      ["Pick:", "•", "Alto.", "•", "• Bass."],
      "Pick:\n\n- Alto.\n- Bass.",
    ],
    ["a bullet with no text", ["It hums.", "•"], "It hums."],
    [
      "no bullet",
      ["It hums.", "- Alto", "It is 3 •4."],
      "It hums.\n\n- Alto\n\nIt is 3 •4.",
    ],
  ])(
    "[DATA-045] writes printed bullets as a Markdown list: %s",
    (_, lines, want) => {
      const { markdown } = readEntry(
        entriesOf(
          printed(["Lamps", "Glow"], { page: "7" }, ...rules(...lines)),
        )[0]!,
        {},
      );
      expect(markdown).toBe(want);
    },
  );

  it("[DATA-045] leaves the bullets in a table's cells as they are", () => {
    const table: Line = { kind: "table", cells: [["Lamp"], ["• Old • new"]] };
    expect(read(...rules("It glows.", "•"), table).markdown).toBe(
      "It glows.\n\n| Lamp |\n| --- |\n| • Old • new |",
    );
  });

  it("[DATA-045] gives the text the page of its first paragraph", () => {
    const got = read({ kind: "rules", text: "It glows.", page: "8" });
    expect(got.page).toBe("8");
  });
});

describe("costOf", () => {
  it.each([
    [["one-action"], { kind: "ACTION_KIND_ACTIONS", actions: 1 }],
    [["three-actions"], { kind: "ACTION_KIND_ACTIONS", actions: 3 }],
    [["reaction"], { kind: "ACTION_KIND_REACTION" }],
    [["free-action"], { kind: "ACTION_KIND_FREE" }],
    [
      ["one-action", "three-actions"],
      { kind: "ACTION_KIND_RANGE", actions: 1, maxActions: 3 },
    ],
    [["reaction", "one-action"], undefined],
    [[], undefined],
  ] as [Glyph[], unknown][])("[DATA-045] reads the icons %j", (icons, cost) => {
    expect(costOf(icons)).toEqual(cost);
  });
});

describe("draftType", () => {
  const draft = (...blocks: Block[][]) =>
    draftType(FEAT, entriesOf(blocks.flat()), "test-book");

  it("[DATA-045] notes icons that no action cost holds at the top of the record", () => {
    const blocks = feat("Glow", "4", ...rules("It glows."));
    blocks[0]!.actions = ["reaction", "one-action"];
    expect(draft(blocks).files.get("feat.glow")).toMatch(
      /^# TODO actions: \[reaction\], \[one-action\]\nid: feat\.glow\n/,
    );
  });

  it("[DATA-045] notes a block that the corpus marks for review and a missing page", () => {
    const blocks = feat("Glow", "4", ...rules("It glows."));
    for (const b of blocks) b.page = null;
    blocks[2]!.needsReview = ["gap"];
    const text = draft(blocks).files.get("feat.glow")!;
    expect(text).toMatch(
      /^# TODO needs review: b\/feats\/glow@p4#rules-2\n# TODO no printed page\n/,
    );
    expect(text).not.toContain("page:");
  });

  it("[DATA-045] writes long text folded, one paragraph to a block", () => {
    const long = `It ${"glows and ".repeat(12)}glows: always.`;
    expect(
      draft(feat("Glow", "4", ...rules(long, "Off."))).files.get("feat.glow"),
    ).toContain("    markdown: >-\n      It glows and");
  });

  it("[DATA-045] folds text of more than 60 characters and keeps the lines of a table", () => {
    const of = (length: number) => `${"a".repeat(length - 1)}.`;
    const table: Line = {
      kind: "table",
      cells: [["Lamp"], ["Old"]],
    };
    const text = draft(
      feat("Glow", "4", ...rules(of(60))),
      feat("Lamp", "4", ...rules(of(61))),
      feat("Oil", "4", table),
    ).files;
    expect(text.get("feat.glow")).toContain(`    markdown: ${of(60)}\n`);
    expect(text.get("feat.lamp")).toContain(
      `    markdown: >-\n      ${of(61)}\n`,
    );
    expect(text.get("feat.oil")).toContain(
      "    markdown: |-\n      | Lamp |\n      | --- |\n      | Old |\n",
    );
  });

  it("[DATA-045] writes neither of two entries with one id, and the others", () => {
    const { files, failures } = draft(
      feat("Glow", "4", ...rules("It glows.")),
      feat("Lamp", "5", ...rules("Wattage 40")),
      feat("Glow", "9", ...rules("It glows.")),
      feat("Oil", "9", ...rules("It burns.")),
    );
    expect([...files.keys()]).toEqual(["feat.oil"]);
    expect(failures).toEqual([
      "feat.glow: two entries have this id, on pages 4 and 9",
      "b/feats/lamp@p5: unknown label in b/feats/lamp@p5#rules-2",
    ]);
  });

  it("[DATA-045] lists ids with the printed name, type and page", () => {
    const { rows, failures } = idsOf(
      FEAT,
      entriesOf(
        [
          feat("Glow", "4"),
          feat("Oil Lamp", "5"),
          feat("Glow", "9"),
          feat("Glow", "10"),
        ].flat(),
      ),
    );
    expect(rows).toEqual([["feat.oil-lamp", "Oil Lamp", "feat", "5"]]);
    expect(failures).toEqual([
      "feat.glow: 3 entries have this id, on pages 4, 9 and 10",
    ]);
  });
});

describe("a type of its own", () => {
  const plain = (over: Partial<DraftType>): DraftType => ({
    name: "lamp",
    field: "lamp",
    labels: { Range: "text" },
    select: (entries) => entries.map((entry) => [entry]),
    body: () => ({}),
    ...over,
  });
  const lamp = (name: string, ...lines: Line[]) =>
    printed(["Lamps", name], { page: "7" }, ...lines);
  const draft = (type: DraftType, ...blocks: Block[][]) =>
    draftType(type, entriesOf(blocks.flat()), "test-book");
  const titled = lamp(
    "Glow",
    ...rules("Lady Lantern", "Range 5 feet", "It glows."),
  );

  it("[DATA-045] keeps a first line without a label in the text when the type says so", () => {
    const { files, failures } = draft(plain({ headLine: "text" }), titled);
    expect(failures).toEqual([]);
    expect(files.get("lamp.glow")).toMatch(
      /Lady Lantern\s+Range 5 feet\s+It glows\./,
    );
    expect(files.get("lamp.glow")).not.toContain("TODO");
  });

  it("[DATA-045] leaves it out with a TODO when the type says that", () => {
    const { files, failures } = draft(plain({ headLine: "todo" }), titled);
    expect(failures).toEqual([]);
    const text = files.get("lamp.glow")!;
    expect(text).toMatch(
      /^# TODO left out: b\/lamps\/glow@p7#rules-1\nid: lamp\.glow\n/,
    );
    expect(text).not.toContain("Lantern");
    expect(text).toContain("Range 5 feet");
  });

  it.each([
    ["the type says nothing", undefined, ["Lady Lantern", "It glows."]],
    ["it is the second line", "todo", ["Lady Lantern", "Wattage 40"]],
    ["it follows a label", "text", ["Range 5 feet", "Wattage 40"]],
  ] as const)(
    "[DATA-045] fails on a line without a label when %s",
    (_, headLine, lines) => {
      const { files, failures } = draft(
        plain({ headLine }),
        lamp("Glow", ...rules(...lines)),
      );
      expect(files.size).toBe(0);
      expect(failures[0]).toMatch(
        /: unknown label in b\/lamps\/glow@p7#rules-/,
      );
    },
  );

  it("[DATA-045] writes a value that two fields share in full both times", () => {
    const shared = { feet: 5 };
    const { files } = draft(
      plain({ body: () => ({ range: shared, reach: shared }) }),
      lamp("Glow", ...rules("It glows.")),
    );
    expect(files.get("lamp.glow")).toMatch(
      /range:\n +feet: 5\n +reach:\n +feet: 5\n/,
    );
  });

  it("[DATA-045] leaves apostrophes out of ids, also those of an owner", () => {
    const blocks = [
      printed(["Oil’s", "Lamp's Glow"], { page: "7" }, ...rules("It glows.")),
      printed(["Wick", "Lamp's Glow"], { page: "8" }, ...rules("It glows.")),
    ];
    const type = plain({ owner: (entry) => headingsOf(entry).at(-2) });
    expect([...draft(type, ...blocks).files.keys()]).toEqual([
      "lamp.lamps-glow-oils",
      "lamp.lamps-glow-wick",
    ]);
  });

  it("[DATA-045] leaves the brackets of a printed name out of the name and id", () => {
    const blocks = lamp("Glow (Dim (Red)) Lamp (Oil)", ...rules("It glows."));
    expect(draft(plain({}), blocks).files.get("lamp.glow-lamp")).toMatch(
      /^id: lamp\.glow-lamp\nname: Glow Lamp\n/,
    );
    expect(idsOf(plain({}), entriesOf(blocks)).rows).toEqual([
      ["lamp.glow-lamp", "Glow (Dim (Red)) Lamp (Oil)", "lamp", "7"],
    ]);
  });

  it("[DATA-045] keeps the brackets for a type that tells entries apart by them", () => {
    const { files } = draft(
      plain({ keepsBrackets: true }),
      lamp("Glow (Dim)", ...rules("It glows.")),
      lamp("Glow (Bright)", ...rules("It glows.")),
    );
    expect([...files.keys()]).toEqual(["lamp.glow-dim", "lamp.glow-bright"]);
    expect(files.get("lamp.glow-dim")).toContain("name: Glow (Dim)\n");
  });

  it("[DATA-045] drafts a record from the row of a table that has no entry", () => {
    const LAMP: DraftType = {
      name: "lamp",
      field: "lamp",
      labels: {},
      kinds: { table: "skip" },
      select: (entries) =>
        entries.flatMap((entry) =>
          entry.blocks.flatMap((of) =>
            (of.cells ?? []).slice(1).map((cells, i) => [
              {
                id: `${of.id}-row-${i + 1}`,
                name: cells[0]!,
                page: of.page ?? "",
                blocks: [{ ...of, cells: [of.cells![0]!, cells] }],
              },
            ]),
          ),
        ),
      body: ({ entry }) => ({ price: entry.blocks[0]!.cells![1]![1] }),
    };
    const table = printed(
      ["Lamps", "Oil Lamps"],
      { page: "60" },
      {
        kind: "table",
        cells: [
          ["Lamp", "Price"],
          ["Old Lamp", "3"],
        ],
      },
    );
    const { files } = draftType(LAMP, entriesOf(table), "test-book");
    expect(files.get("lamp.old-lamp")).toBe(
      '# TODO no text\nid: lamp.old-lamp\nname: Old Lamp\nlamp:\n  price: "3"\nrarity: RARITY_COMMON\nprovenance:\n  sourceId: test-book\n  page: 60\n',
    );
  });
});

it("[DATA-045] writes a type's fields beside the body and its own traits", () => {
  const type: DraftType = {
    ...FEAT,
    beside: ({ traits }, { todo }) => {
      todo.push("lamps");
      return {
        traits: traits.map((name) => ({ name, value: "2" })),
        effects: [{ id: "glow" }],
      };
    },
  };
  const { files } = draftType(
    type,
    entriesOf(feat("Glow", "7", ...rules("It glows."))),
    "test-book",
  );
  expect(files.get("feat.glow")).toBe(`# TODO lamps
id: feat.glow
name: Glow
feat:
  level: 1
  category: FEAT_CATEGORY_GENERAL
traits:
  - name: general
    value: "2"
rarity: RARITY_COMMON
effects:
  - id: glow
text:
  - origin: TEXT_ORIGIN_VERBATIM_ORC
    markdown: It glows.
    page: 7
provenance:
  sourceId: test-book
  page: 7
`);
});
