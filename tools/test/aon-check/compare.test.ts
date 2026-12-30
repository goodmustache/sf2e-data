// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { compareItem } from "../../aon-check/compare.ts";
import type { RefContext } from "../../aon-check/crossref.ts";
import type { Located } from "../../aon-check/locate.ts";
import type {
  BlockResult,
  BookBlock,
  BookItem,
  Heading,
  ItemResult,
  ItemRows,
  Segment,
} from "../../aon-check/types.ts";
import type { Block } from "../../extract/types.ts";

const CONTEXT: RefContext = {
  titles: ["starfinder crab core"],
  headings: new Set(["signal flares"]),
};

type Extra = Partial<Omit<Heading, "name">>;
const head = (name: string, extra: Extra = {}): Heading => ({
  name,
  actions: "",
  depth: 2,
  ...extra,
});

// Book blocks.
const bb = (
  kind: Block["kind"],
  text: string,
  extra: Partial<BookBlock> = {},
): BookBlock => ({
  text,
  block: {
    id: "",
    book: "crab-core",
    headings: [],
    entry: "Test Crab",
    kind,
    page: "1",
    pdfPage: 1,
    text,
    class: "orc",
    conf: 1,
    basis: "test",
    textSha: `sha of ${text}`,
    stage: "test",
  },
  ...extra,
});
const para = (text: string): BookBlock => bb("rules", text);
const title = (name: string, extra: Extra = {}): BookBlock =>
  bb("heading", name, { heading: head(name, extra) });
const traitLine = (...traits: string[]): BookBlock =>
  bb("trait-line", traits.join(", "), { traits });
const table = (...cells: string[][]): BookBlock => {
  const made = bb("table", "");
  made.block.cells = cells;
  return made;
};

// Page segments.
const h = (name: string, extra: Extra = {}): Segment => ({
  kind: "heading",
  text: name,
  heading: head(name, extra),
});
const grade = (
  name: string,
  gradeName: string,
  level: string,
  extra: Partial<Heading> = {},
): Segment => ({
  kind: "heading",
  text: `${name} (${gradeName}) Item ${level}`,
  grade: gradeName,
  heading: head(name, { type: "Item", level, ...extra }),
});
const p = (text: string): Segment => ({ kind: "paragraph", text });
const li = (text: string): Segment => ({ kind: "list-item", text });
const ability = (text: string): Segment => ({ kind: "ability", text });
const f = (label: string, value: string): Segment => ({
  kind: "field",
  text: `${label} ${value}`,
  field: { label, value },
});
const t = (...traits: string[]): Segment => ({
  kind: "traits",
  text: traits.join(", "),
  traits,
});
const row = (columns: string[], ...cells: string[]): Segment => ({
  kind: "table-row",
  text: cells.join(" | "),
  row: { columns, cells },
});

const resultOf = (...args: Parameters<typeof compareItem>): ItemResult =>
  compareItem(...args).result;

const NAME = "Test Crab";
const itemOf = (
  blocks: BookBlock[],
  extra: Partial<BookItem> = {},
): BookItem => {
  blocks.forEach((b, i) => (b.block.id = `b${i}`));
  const level = blocks.find((b) => b.heading?.level)?.heading?.level;
  return {
    ...(level !== undefined && { level }),
    id: "crab-core/test-crab",
    book: "crab-core",
    bookTitle: "Crab Core",
    name: NAME,
    actions: "",
    blocks,
    children: [],
    byBlock: false,
    ...extra,
  };
};
const locatedOf = (
  segments: Segment[],
  heading?: Heading,
  notes: string[] = [],
): Located => ({
  segments,
  heading: heading ?? segments[0]?.heading ?? head(NAME),
  notes,
});

/** Compares the blocks and segments below a heading that is the same on both sides. */
const below = (blocks: BookBlock[], segments: Segment[]): ItemResult => {
  const result = resultOf(
    itemOf([title(NAME), ...blocks]),
    [locatedOf([h(NAME), ...segments])],
    CONTEXT,
  );
  expect(result.results[0]).toMatchObject({ block: "b0", result: "match" });
  return { ...result, results: result.results.slice(1) };
};
const compare = (
  blocks: BookBlock[],
  segments: Segment[],
  extra: Partial<BookItem> = {},
): ItemResult =>
  resultOf(itemOf(blocks, extra), [locatedOf(segments)], CONTEXT);
/**
 * Expects work of this size to stay under a second, and to grow no faster than quadratically from a quarter of the
 * size: 16 times is quadratic and 64 cubic. It counts processor time, the least of several runs, because a busy
 * machine makes the clock run on while the work waits.
 */
const expectGrowth = (size: number, work: (size: number) => void): void => {
  const least = [size / 4, size].map((n) => {
    work(n);
    const times = Array.from({ length: 5 }, () => {
      const start = process.cpuUsage();
      work(n);
      const { user, system } = process.cpuUsage(start);
      return user + system;
    });
    return Math.min(...times);
  });
  expect(least[1]! / 1000).toBeLessThan(1000);
  expect(least[1]! / least[0]!).toBeLessThan(48);
};
const names = ({ results }: { results: BlockResult[] }) =>
  results.map((r) => r.result);
const matches = (n: number) => Array.from({ length: n }, () => "match");
/** The results of the blocks alone. */
const ofBlocks = ({ results }: ItemResult) =>
  results.filter((r) => r.block !== undefined).map((r) => r.result);
const expectAll = (result: ItemResult) => {
  expect(ofBlocks(result)).toEqual(matches(ofBlocks(result).length));
  expect(result.confirmed).toBe(true);
};

describe("text that must match", () => {
  it("[AON-007] matches equal blocks and segments and fills in the block's data", () => {
    const result = below([para("The crab digs.")], [p("The crab digs.")]);
    expect(result).toEqual({
      id: "crab-core/test-crab",
      confirmed: true,
      results: [
        {
          item: "crab-core/test-crab",
          block: "b1",
          textSha: "sha of The crab digs.",
          class: "orc",
          result: "match",
          book: "The crab digs.",
          aon: "The crab digs.",
        },
      ],
      notes: [],
      clarifications: [],
    });
  });

  it("[AON-007] matches one block with several whole neighbouring segments", () => {
    expectAll(
      below(
        [para("Usage held in 1 claw; Bulk 1"), para("It digs. It rests.")],
        [
          f("Usage", "held in 1 claw"),
          f("Bulk", "1"),
          p("It digs."),
          p("It rests."),
        ],
      ),
    );
  });

  it("[AON-007] matches a table with several rows", () => {
    const columns = ["Depth", "Speed"];
    expectAll(
      below(
        [table(columns, ["Shallow", "10"], ["Deep", "20"])],
        [row(columns, "Shallow", "10"), row(columns, "Deep", "20")],
      ),
    );
  });

  it("[AON-007] matches fields in another order, in blocks of their own", () => {
    expectAll(
      below(
        [para("Usage held in 1 claw"), para("Price 30 credits; Bulk 1")],
        [
          f("Price", "30 credits"),
          f("Usage", "held in 1 claw"),
          f("Bulk", "1"),
        ],
      ),
    );
  });

  it("[AON-007] matches fields in another order inside one ability's block", () => {
    expectAll(
      below(
        [
          para(
            "Pinch [reaction] Frequency once per day; Trigger A fish passes. Effect The crab pinches.",
          ),
        ],
        [
          ability("Pinch [reaction]"),
          f("Trigger", "A fish passes."),
          f("Frequency", "once per day"),
          f("Effect", "The crab pinches."),
        ],
      ),
    );
  });

  it("[AON-007] matches a nested action whose name the page prints as a heading", () => {
    expectAll(
      below(
        [para("Dig Deep [two-actions] The crab digs.")],
        [
          {
            ...h("Dig Deep", { actions: "two-actions", depth: 3 }),
            text: "Dig Deep [two-actions]",
          },
          p("The crab digs."),
        ],
      ),
    );
  });

  it("[AON-007] matches grades with their own headings and fields", () => {
    expectAll(
      compare(
        [
          title(NAME, { type: "Item", level: "1+" }),
          para("It glows."),
          para("Type commercial; Level 1; Price 10 credits"),
          para("The glow is dim."),
          para("Type tactical; Level 3; Price 60 credits"),
          para("The glow is bright."),
        ],
        [
          h(NAME, { type: "Item", level: "1+" }),
          p("It glows."),
          grade(NAME, "Commercial", "1"),
          f("Price", "10 credits"),
          p("The glow is dim."),
          grade(NAME, "Tactical", "3"),
          f("Price", "60 credits"),
          p("The glow is bright."),
        ],
      ),
    );
  });

  it("[AON-007] ends a run of fields at a grade", () => {
    expectAll(
      below(
        [
          para("Bulk 1; Price 5 credits"),
          para("Type commercial; Level 1; Bulk 2"),
        ],
        [
          f("Price", "5 credits"),
          f("Bulk", "1"),
          grade(NAME, "Commercial", "1", { type: undefined }),
          f("Bulk", "2"),
        ],
      ),
    );
  });

  it("[AON-007] opens no grade at a type line without a level", () => {
    expectAll(
      below(
        [para("Type hybrid; Usage held"), para("Type commercial; Level 1")],
        [
          f("Type", "hybrid"),
          f("Usage", "held"),
          grade(NAME, "Commercial", "1", { type: undefined }),
        ],
      ),
    );
  });

  it("[AON-007] finds the order of many fields after a reference", () => {
    const labels = "Access Area Bulk Cast Cost Defense Hands Range".split(" ");
    const fields = labels.map((label, i) => f(label, String(i)));
    const text = fields.toReversed().map((s) => s.text);
    const result = below(
      [para([text[0] + " (page 12)", ...text.slice(1)].join("; "))],
      fields,
    );
    expect(names(result)).toEqual(["match-ref"]);
  });

  it("[AON-006] joins a block that is only a bullet with the next one", () => {
    const result = below(
      [para("•"), para("The crab digs.")],
      [li("The crab digs.")],
    );
    expect(result.results).toMatchObject([
      { block: "b1", result: "match" },
      { block: "b2", result: "match" },
    ]);
    expect(result.confirmed).toBe(true);
  });

  it("[AON-008] lists the references that the page lacks", () => {
    const result = below(
      [para("The crab signals (see Signal Flares on page 12) and digs.")],
      [p("The crab signals and digs.")],
    );
    expect(result.results).toMatchObject([
      { result: "match-ref", refs: [expect.stringContaining("page 12")] },
    ]);
    expect(result.confirmed).toBe(true);
  });
});

describe("closing marks at the end of a labelled field", () => {
  const trigger = (value: string) => f("Trigger", value);
  const isEqual = (text: string, ...segments: Segment[]): boolean => {
    const { results, confirmed } = below([para(text)], segments);
    expect(confirmed).toBe(results[0]?.result === "match");
    return confirmed;
  };

  it.each([
    ["Trigger A fish passes.", "A fish passes"],
    ["Trigger A fish passes", "A fish passes."],
    ["Trigger A fish passes.", "A fish passes.;"],
    ["Trigger A fish passes.;", "A fish passes"],
    ["Trigger A fish passes,", "A fish passes;"],
    ['Trigger A crab says "dig".', 'A crab says "dig"'],
    ["Trigger A fish fades….", "A fish fades..."],
  ])("[AON-006] ignores them: %s | %s", (text, value) => {
    expect(isEqual(text, trigger(value))).toBe(true);
  });

  it("[AON-006] ignores them at each field of one block", () => {
    const needs = (value: string) => f("Requirements", value);
    for (const text of [
      "Trigger A fish passes. Requirements The crab is wet.",
      "Trigger A fish passes; Requirements The crab is wet",
      "Trigger A fish passes.; Requirements The crab is wet.;",
    ])
      for (const end of ["", ".", ";", ".;"])
        expect(
          isEqual(
            text,
            trigger("A fish passes" + end),
            needs("The crab is wet" + end),
          ),
        ).toBe(true);
  });

  it("[AON-006] ignores them before an effect", () => {
    const text = "Dig Trigger A fish passes. Effect The crab digs.";
    expect(
      isEqual(
        text,
        ability("Dig"),
        trigger("A fish passes"),
        f("Effect", "The crab digs"),
      ),
    ).toBe(true);
  });

  it.each([
    ["Range 30 feet, or more", f("Range", "30 feet"), p("or more")],
    ["Range 30 feet or more", f("Range", "30 feet,"), p("or more")],
    [
      "Effect The crab can't move, attack or hide.",
      f("Effect", "The crab can't move."),
      p("attack or hide."),
    ],
    ["Effect It digs. It rests.", f("Effect", "It digs"), p("It rests.")],
    ["Effect It digs. It rests.", f("Effect", "It digs"), li("It rests.")],
    ["Effect It digs. Pinch", f("Effect", "It digs"), ability("Pinch")],
    [
      "Effect It digs. Success It rests.",
      f("Effect", "It digs"),
      f("Success", "It rests."),
    ],
  ])(
    "[AON-006] compares them before any other text: %s",
    (text, field, next) => {
      expect(isEqual(text, field, next)).toBe(false);
    },
  );

  it("[AON-008] ignores them beside a reference, left out or kept", () => {
    const range = [f("Range", "30 feet"), f("Area", "one reef")];
    const text = "Range 30 feet (page 12). Area one reef.";
    const left = below([para(text)], range);
    expect(names(left)).toEqual(["match-ref"]);
    const kept = [f("Range", "30 feet (page 12)"), f("Area", "one reef")];
    expect(names(below([para(text)], kept))).toEqual(["match"]);
  });

  it.each([
    ["Trigger A fish passes?", "A fish passes"],
    ["Trigger A fish passes!", "A fish passes."],
    ["Trigger A fish passes", "A fish passes?"],
    ["Trigger A fish passes", "A fish passes!"],
    ["Trigger A fish passes…", "A fish passes"],
    ["Trigger A fish passes…", "A fish passes."],
    ["Trigger A fish passes", "A fish passes…"],
    ["Trigger A fish passes…;", "A fish passes;"],
    ["Trigger A fish (or crab)", "A fish (or crab"],
    ['Trigger A crab says "dig."', 'A crab says "dig"'],
    ["Trigger A fish, or a crab, passes", "A fish or a crab, passes."],
    ["Trigger A fish passes. It digs.", "A fish passes It digs"],
    ["Trigger —", "—."],
    ["Trigger .", ";"],
  ])("[AON-006] compares any other mark: %s | %s", (text, value) => {
    expect(isEqual(text, trigger(value))).toBe(false);
  });

  it("[AON-006] compares them in other text", () => {
    const text = "The crab digs.";
    for (const make of [p, li, ability])
      expect(isEqual(text, make("The crab digs"))).toBe(false);
    for (const label of [
      "Critical Success",
      "Success",
      "Failure",
      "Critical Failure",
    ])
      expect(isEqual(`${label} ${text}`, f(label, "The crab digs"))).toBe(
        false,
      );
  });
});

describe("text that must not match", () => {
  /** Neither block may match, and the entry isn't confirmed. */
  const expectNone = (result: ItemResult) => {
    expect(ofBlocks(result).filter((r) => r.startsWith("match"))).toEqual([]);
    expect(result.confirmed).toBe(false);
  };
  const expectOpen = (result: ItemResult, matched: number) => {
    expect(ofBlocks(result).filter((r) => r.startsWith("match"))).toHaveLength(
      matched,
    );
    expect(result.confirmed).toBe(false);
  };

  it("[AON-007] refuses swapped sentences, in one block and in two", () => {
    expectNone(
      below([para("It digs. It rests.")], [p("It rests."), p("It digs.")]),
    );
    const result = below(
      [para("It digs."), para("It rests in mud.")],
      [p("It rests in mud."), p("It digs.")],
    );
    expect(names(result).toSorted()).toEqual(["differs", "match"]);
    expect(result.results.find((r) => r.result === "differs")?.mark).toBe(
      "moved",
    );
    expect(result.confirmed).toBe(false);
  });

  it("[AON-007] refuses a part of a segment", () => {
    expectNone(
      below([para("The crab digs.")], [p("The crab digs. It bites.")]),
    );
    expectNone(
      below([para("The crab digs. It")], [p("The crab digs. It bites.")]),
    );
  });

  it("[AON-007] uses a segment once", () => {
    const result = below(
      [para("The crab digs."), para("The crab digs.")],
      [p("The crab digs.")],
    );
    expect(names(result).toSorted()).toEqual(["book-only", "match"]);
    expect(result.confirmed).toBe(false);
  });

  const graded = (
    texts: [string, string],
    prices = ["10", "60"],
    levels = ["1", "3"],
  ) =>
    below(
      [
        para("Type commercial; Level 1; Price 10 credits"),
        para("The glow is dim."),
        para("Type tactical; Level 3; Price 60 credits"),
        para("The glow is bright."),
      ],
      [
        grade(NAME, "Commercial", levels[0]!, { type: undefined }),
        f("Price", `${prices[0]} credits`),
        ...(texts[0] === "" ? [] : [p(texts[0])]),
        grade(NAME, "Tactical", levels[1]!, { type: undefined }),
        f("Price", `${prices[1]} credits`),
        ...texts[1].split("|").map(p),
      ],
    );
  it("[AON-007] keeps text under its own grade", () => {
    expectAll(graded(["The glow is dim.", "The glow is bright."]));
    expectOpen(graded(["The glow is bright.", "The glow is dim."]), 2);
    expectOpen(graded(["", "The glow is dim.|The glow is bright."]), 3);
  });
  it("[AON-007] keeps two grades of one name apart", () => {
    const text = "The glow is dim and lasts for one day.";
    const result = below(
      [
        para("Type commercial; Level 1"),
        para("Type commercial; Level 2"),
        para(text),
      ],
      [
        grade(NAME, "Commercial", "1", { type: undefined }),
        p(text),
        grade(NAME, "Commercial", "2", { type: undefined }),
      ],
    );
    expect(ofBlocks(result)).toEqual(["match", "match", "differs"]);
  });
  it("[AON-007] refuses swapped prices and levels of neighbouring grades", () => {
    const texts: [string, string] = ["The glow is dim.", "The glow is bright."];
    expectOpen(graded(texts, ["60", "10"]), 2);
    expectOpen(graded(texts, undefined, ["3", "1"]), 2);
    expectOpen(graded(texts, undefined, ["1", "4"]), 3);
  });
  it("[AON-007] refuses one line that covers several grades", () => {
    expectOpen(
      below(
        [para("Type commercial; Level 1; Type tactical; Level 3")],
        [
          grade(NAME, "Commercial", "1", { type: undefined }),
          grade(NAME, "Tactical", "3", { type: undefined }),
        ],
      ),
      0,
    );
  });

  it("[AON-007] refuses swapped column headings", () => {
    expectNone(
      below(
        [table(["Name", "Depth", "Speed"], ["Reef", "10", "20"])],
        [row(["Name", "Speed", "Depth"], "Reef", "10", "20")],
      ),
    );
  });

  const success = f("Success", "The fish is held.");
  const failure = f("Failure", "The fish escapes.");
  it.each([
    ["with an icon", " [one-action]"],
    ["without an icon", ""],
  ])(
    "[AON-007] keeps a degree of success and a field with their ability, %s",
    (_, icon) => {
      const blocks = (field: string) => [
        para(`Pinch${icon} ${field}`),
        para(`Snap${icon}`),
      ];
      for (const field of [
        success,
        f("Frequency", "once per day"),
        f("Trigger", "A fish passes."),
        f("Requirements", "The crab is wet."),
      ]) {
        const pinch = ability(`Pinch${icon}`);
        const snap = ability(`Snap${icon}`);
        expectAll(below(blocks(field.text), [pinch, field, snap]));
        expectOpen(below(blocks(field.text), [pinch, snap, field]), 1);
      }
    },
  );

  it("[AON-007] refuses two degrees of success swapped within an ability", () => {
    const text = `Pinch [one-action] ${success.text} ${failure.text}`;
    const pinch = ability("Pinch [one-action]");
    expectAll(below([para(text)], [pinch, success, failure]));
    expectNone(below([para(text)], [pinch, failure, success]));
    const result = below(
      [para(success.text), para(failure.text)],
      [failure, success],
    );
    expectOpen(result, 1);
    expect(result.results).toContainEqual(
      expect.objectContaining({ result: "differs", mark: "moved" }),
    );
  });

  it("[AON-007] refuses the damage of a Melee and a Ranged line swapped", () => {
    expectNone(
      below(
        [
          para("Melee claw +9, Damage 1d8+4 slashing"),
          para("Ranged spit +7, Damage 2d6 acid"),
        ],
        [
          f("Melee", "claw +9, Damage 2d6 acid"),
          f("Ranged", "spit +7, Damage 1d8+4 slashing"),
        ],
      ),
    );
    expectOpen(
      below(
        [
          para("Melee claw +9"),
          para("Damage 1d8+4 slashing"),
          para("Ranged spit +7"),
          para("Damage 2d6 acid"),
        ],
        [
          f("Melee", "claw +9"),
          f("Damage", "2d6 acid"),
          f("Ranged", "spit +7"),
          f("Damage", "1d8+4 slashing"),
        ],
      ),
      2,
    );
  });

  it("[AON-007] doesn't move a label that is twice in its run", () => {
    expectOpen(
      below(
        [
          para("Usage held"),
          para("Price 10 credits"),
          para("Price 60 credits"),
        ],
        [
          f("Price", "60 credits"),
          f("Usage", "held"),
          f("Price", "10 credits"),
        ],
      ),
      2,
    );
    expectNone(
      below(
        [para("Usage held; Price 10 credits; Price 60 credits")],
        [
          f("Price", "10 credits"),
          f("Usage", "held"),
          f("Price", "60 credits"),
        ],
      ),
    );
  });

  it("[AON-007] doesn't move a label that is once in its run and twice under its heading", () => {
    expectNone(
      below(
        [para("Price 10 credits; Usage held")],
        [
          f("Usage", "held"),
          f("Price", "10 credits"),
          p("It digs."),
          f("Usage", "worn"),
        ],
      ),
    );
    expectAll(
      below(
        [para("Price 10 credits; Usage held"), para("It digs.")],
        [f("Usage", "held"), f("Price", "10 credits"), p("It digs.")],
      ),
    );
  });

  it("[AON-007] sorts nothing in a run that holds a label twice", () => {
    expectNone(
      below(
        [para("Bulk 1; Usage held; Price 10 credits; Price 60 credits")],
        [
          f("Usage", "held"),
          f("Bulk", "1"),
          f("Price", "10 credits"),
          f("Price", "60 credits"),
        ],
      ),
    );
  });

  it("[AON-007] uses a field of a sorted run once", () => {
    expectOpen(
      below(
        [para("Usage held"), para("Usage held")],
        [f("Price", "10 credits"), f("Usage", "held"), f("Bulk", "1")],
      ),
      1,
    );
  });

  it("[AON-007] matches nothing under a grade whose heading doesn't fit the entry's", () => {
    const heading = title(NAME, { type: "Item", level: "1+" });
    const run = (extra: Partial<Heading>) =>
      compare(
        [heading, para("Type Commercial; Level 1"), para("The glow is dim.")],
        [
          h(NAME, { type: "Item", level: "1+" }),
          grade(NAME, "Commercial", "1", extra),
          p("The glow is dim."),
        ],
      );
    expectAll(run({}));
    expectAll(run({ name: "Test Crab (Commercial)" }));
    for (const extra of [
      { type: "Spell" },
      { actions: "one-action" },
      { rest: "(RARE)" },
      { level: undefined },
      { name: "Test Crab (Tactical)" },
    ])
      expectOpen(run(extra), 1);
  });

  it("[AON-007] moves only the known labels", () => {
    expectNone(
      below(
        [para("Shell 10; Price 10 credits")],
        [f("Price", "10 credits"), f("Shell", "10")],
      ),
    );
  });

  it("[AON-007] refuses a trait added or removed, and marks a value on one side", () => {
    expectAll(
      below([traitLine("Crab", "Reach 10 ft.")], [t("reach 10 ft.", "crab")]),
    );
    expectNone(below([traitLine("Crab")], [t("Crab", "Wet")]));
    expectNone(below([traitLine("Crab", "Wet")], [t("Crab")]));
    const result = below(
      [traitLine("Crab", "Tether 30 ft.")],
      [t("Crab", "Tether")],
    );
    expect(result.results).toMatchObject([
      { result: "differs", mark: "trait-value" },
    ]);
    expectNone(result);
  });

  it("[AON-007] never matches a trait line whose traits are unknown", () => {
    expectNone(below([bb("trait-line", "Crab, Wet")], [t("Crab", "Wet")]));
  });

  it("[AON-007] refuses a changed level, also on the second of two headings", () => {
    const full = { type: "Creature", level: "3" };
    expectOpen(
      compare([title(NAME, full)], [h(NAME, { ...full, level: "4" })]),
      0,
    );
    expectOpen(
      compare(
        [title(NAME), title(NAME, full), para("It digs.")],
        [h(NAME), h(NAME, { ...full, level: "4" }), p("It digs.")],
      ),
      2,
    );
  });

  it("[AON-007] refuses another action on a heading", () => {
    expectOpen(
      compare(
        [title(NAME, { actions: "one-action" })],
        [h(NAME, { actions: "two-actions" })],
      ),
      0,
    );
  });

  it("[AON-009] pairs a changed block with the closest segment between its neighbours", () => {
    const result = below(
      [para("It rests."), para("The crab deals 2d6 damage."), para("Tasty.")],
      [p("It rests."), p("The gull sings."), p("The crab deals 2d8 damage.")],
    );
    expect(result.results).toMatchObject([
      { result: "match" },
      { result: "differs", aon: "The crab deals 2d8 damage." },
      { result: "book-only" },
      { result: "aon-only", aon: "The gull sings." },
    ]);
    expect(result.results[1]!.mark).toBeUndefined();
  });

  it("[AON-009] pairs a changed block with nothing before or after its neighbours", () => {
    const changed = para("The crab deals 2d6 damage.");
    const near = p("The crab deals 2d8 damage.");
    const far = p("The crab deals 3d4 acid damage now.");
    const rest = p("It rests.");
    for (const [blocks, segments] of [
      [
        [para("It rests."), changed],
        [near, rest, far],
      ],
      [
        [changed, para("It rests.")],
        [far, rest, near],
      ],
    ] as const)
      expect(
        below([...blocks], [...segments]).results.find(
          (r) => r.result === "differs",
        ),
      ).toMatchObject({ aon: far.text });
  });

  it("[AON-009] counts each repeated word of a changed block", () => {
    const result = below(
      [para("The crab bites the gull and the squid.")],
      [p("The crab grabs the gull near the reef.")],
    );
    expect(names(result)).toEqual(["differs"]);
  });
});

describe("notes", () => {
  const FULL = { type: "Creature", level: "3" };
  const noted = (result: ItemResult, name: string) =>
    result.results
      .filter((r) => r.result === name)
      .map((r) => r.note !== undefined);

  it("[AON-009] sets aside a repeated heading with the same level, type and actions, or none", () => {
    for (const repeat of [h(NAME, FULL), h(NAME)]) {
      const result = compare(
        [title(NAME, FULL), para("It digs.")],
        [h(NAME, FULL), repeat, p("It digs.")],
      );
      expect(noted(result, "aon-only")).toEqual([true]);
      expectAll(result);
    }
    for (const extra of [
      { ...FULL, level: "4" },
      { ...FULL, type: "Hazard" },
      { ...FULL, actions: "reaction" },
    ]) {
      const result = compare(
        [title(NAME, FULL), para("It digs.")],
        [h(NAME, FULL), h(NAME, extra), p("It digs.")],
      );
      expect(noted(result, "aon-only")).toEqual([false]);
      expect(result.confirmed).toBe(false);
    }
  });

  it("[AON-009] sets aside the book's plain heading and caption beside the full heading", () => {
    const result = compare(
      [title(NAME), title(NAME, FULL), bb("caption", NAME), para("It digs.")],
      [h(NAME, FULL), p("It digs.")],
    );
    expect(names(result)).toEqual(["book-only", "match", "book-only", "match"]);
    expect(noted(result, "book-only")).toEqual([true, true]);
    expect(result.confirmed).toBe(true);
  });

  describe("an entry whose name stands above its description", () => {
    const run = (
      first: BookBlock,
      segments: Segment[] = [h(NAME, FULL), p("It digs."), h(NAME, FULL)],
      name = NAME,
    ) =>
      compare(
        [first, para("It digs."), title(NAME, FULL), para("Speed 10 feet")],
        [...segments, ability("Speed 10 feet")],
        { name },
      );
    /** The results of the first heading and of the page's unused segments. */
    const open = ({ results }: ItemResult) =>
      results
        .filter((r) => !r.result.startsWith("match") && r.note === undefined)
        .map((r) => r.block ?? r.aon);

    it("[AON-009] sets the first bare heading aside, and the page's first heading with it", () => {
      const twice = run(title(NAME));
      expect(names(twice)).toEqual([
        "book-only",
        "match",
        "match",
        "match",
        "aon-only",
      ]);
      expect(open(twice)).toEqual([]);
      expect(twice.confirmed).toBe(true);
    });

    it("[AON-009] reports a first heading with a level, type or action, or with another name", () => {
      for (const first of [
        title(NAME, { ...FULL, level: "4" }),
        title(NAME, { type: "Creature" }),
        title(NAME, { actions: "one-action" }),
        title("Tin Crab"),
      ]) {
        const result = run(first);
        expect(open(result)).toContain("b0");
        expect(result.confirmed).toBe(false);
      }
      expect(open(run(title(NAME), undefined, "Tin Crab"))).toContain("b0");
    });

    it("[AON-009] reports the page's first heading when its level differs or the book has no such heading", () => {
      const level = h(NAME, { ...FULL, level: "4" });
      const other = run(title(NAME), [level, p("It digs."), h(NAME, FULL)]);
      expect(open(other)).toEqual([level.text]);
      expect(open(run(para("It rests.")))).toEqual(["b0", NAME]);
    });

    it("[AON-009] compares the text between the two headings", () => {
      const result = run(title(NAME), [
        h(NAME, FULL),
        p("It never digs."),
        h(NAME, FULL),
      ]);
      expect(open(result)).toContain("b1");
      expect(result.confirmed).toBe(false);
      const missing = run(title(NAME), [h(NAME, FULL)]);
      expect(open(missing)).toEqual(["b1"]);
    });

    it("[AON-009] reports a bare heading after an ability", () => {
      const result = compare(
        [title(NAME, FULL), para("Speed 10 feet"), title(NAME), para("Bite")],
        [h(NAME, FULL), ability("Speed 10 feet"), ability("Bite")],
      );
      expect(open(result)).toEqual(["b2"]);
      expect(result.confirmed).toBe(false);
      const page = compare(
        [title(NAME), title(NAME, FULL), para("Speed 10 feet"), para("Bite")],
        [h(NAME, FULL), ability("Speed 10 feet"), h(NAME), ability("Bite")],
      );
      expect(open(page)).toEqual([NAME]);
    });
  });

  it("[AON-009] compares a repeated heading of the book that has a level", () => {
    const result = compare(
      [title(NAME, FULL), title(NAME, { ...FULL, level: "4" })],
      [h(NAME, FULL)],
    );
    expect(noted(result, "book-only")).toEqual([false]);
    expect(result.confirmed).toBe(false);
  });

  it("[AON-009] notes a caption or map label that is only a name", () => {
    const labels = below(
      [bb("caption", "Reef Crab"), bb("map-label", "1 square = 5 feet")],
      [],
    );
    expect(noted(labels, "book-only")).toEqual([true, true]);
    for (const text of [
      "The crab can't be moved.",
      "takes 2d6 damage",
      "a crab here takes 2d6 damage whenever it moves",
    ])
      for (const kind of ["caption", "map-label"] as const)
        expect(noted(below([bb(kind, text)], []), "book-only")).toEqual([
          false,
        ]);
    expect(noted(below([para("Reef Crab")], []), "book-only")).toEqual([false]);
  });

  it("[AON-009] never makes a note of a caption that differs", () => {
    const result = below(
      [bb("caption", "Deep Reef Crab")],
      [p("Deep Reef Crabs")],
    );
    expect(names(result)).toEqual(["differs"]);
    expect(noted(result, "differs")).toEqual([false]);
    expect(result.confirmed).toBe(false);
    // One half of the words in common is enough.
    for (const text of ["Reef Pool", "Reef Crab digs in warm mud"])
      expect(names(below([bb("caption", "Reef Crab")], [p(text)]))).toEqual([
        "differs",
      ]);
  });

  it("[AON-009] sets no other text aside that is only the entry's name", () => {
    const result = below([para(NAME)], []);
    expect(noted(result, "book-only")).toEqual([false]);
    expect(result.confirmed).toBe(false);
  });

  const hands = (first: string, second: string) =>
    below(
      [
        para("Usage held; Hands 1"),
        para("Type commercial; Level 1"),
        para("Type tactical; Level 3"),
      ],
      [
        f("Usage", "held"),
        f("Hands", "1"),
        grade(NAME, "Commercial", "1", { type: undefined }),
        f("Hands", first),
        grade(NAME, "Tactical", "3", { type: undefined }),
        f("Hands", second),
      ],
    );
  it("[AON-009] notes a grade's field that repeats the common part's, and no other", () => {
    const same = hands("1", "1");
    expect(noted(same, "aon-only")).toEqual([true, true]);
    expectAll(same);
    const other = hands("1", "2");
    expect(noted(other, "aon-only")).toEqual([true, false]);
    expect(other.confirmed).toBe(false);
    const added = below(
      [para("Usage held"), para("Type commercial; Level 1")],
      [
        f("Usage", "held"),
        grade(NAME, "Commercial", "1", { type: undefined }),
        f("Hands", "1"),
      ],
    );
    expect(noted(added, "aon-only")).toEqual([false]);
    expect(added.confirmed).toBe(false);
  });

  it("[AON-009] notes a field without a value", () => {
    const result = below(
      [para("Price 1 credit")],
      [f("Price", "1 credit"), f("Range", "—")],
    );
    expect(noted(result, "aon-only")).toEqual([true]);
    expectAll(result);
    const bulky = below(
      [para("Price 1 credit")],
      [f("Price", "1 credit"), f("Usage", "2")],
    );
    expect(noted(bulky, "aon-only")).toEqual([false]);
    expect(bulky.confirmed).toBe(false);
  });

  it("[AON-009] reports an unfilled nested action by the page that it names", () => {
    const action = {
      href: "https://2e.aonsrd.com/actions/7-dig",
      key: "actions/7-dig",
    };
    const result = below([], [{ kind: "placeholder", text: "Dig", action }]);
    expect(result.results).toEqual([
      {
        item: "crab-core/test-crab",
        result: "placeholder",
        aon: "actions/7-dig",
      },
    ]);
    expect(result.confirmed).toBe(false);
  });

  it("[AON-009] never compares a block with an unfilled nested action", () => {
    const result = below(
      [para("Dig Deep")],
      [{ kind: "placeholder", text: "Dig Deep" }],
    );
    expect(names(result)).toEqual(["book-only", "placeholder"]);
  });

  it("[AON-009] compares a repeated heading whose level only resembles the matched one", () => {
    const result = compare(
      [title(NAME, { type: "Item", level: "2" })],
      [
        h(NAME, { type: "Item", level: "2" }),
        h(NAME, { type: "Item", level: "2+" }),
      ],
    );
    expect(noted(result, "aon-only")).toEqual([false]);
    expect(result.confirmed).toBe(false);
  });

  it("[AON-009] doesn't note a field of a grade's ability that equals the common part's", () => {
    const result = below(
      [para("Usage held"), para("Type commercial; Level 1"), para("Dig")],
      [
        f("Usage", "held"),
        grade(NAME, "Commercial", "1", { type: undefined }),
        ability("Dig"),
        f("Usage", "held"),
      ],
    );
    expect(noted(result, "aon-only")).toEqual([false]);
    expect(result.confirmed).toBe(false);
  });

  it("[AON-009] doesn't note a grade's field that equals one of an ability in an entry that is an action", () => {
    const action = { actions: "one-action" };
    const result = compare(
      [
        title(NAME, action),
        para("Dig"),
        para("Hands 1"),
        para("Type commercial; Level 1"),
      ],
      [
        h(NAME, action),
        ability("Dig"),
        f("Hands", "1"),
        grade(NAME, "Commercial", "1", { type: undefined }),
        f("Hands", "1"),
      ],
    );
    expect(ofBlocks(result)).toEqual(matches(4));
    expect(noted(result, "aon-only")).toEqual([false]);
    expect(result.confirmed).toBe(false);
  });
});

describe("a block id's item", () => {
  const byBlock = (
    blocks: BookBlock[],
    segments: Segment[],
    name = "Copper Shell",
  ) => compare(blocks, segments, { byBlock: true, name });

  it("[AON-006] compares the printed name with the heading and the rest with the text", () => {
    expectAll(
      byBlock(
        [para("Copper Shell: It glows."), para("It hums.")],
        [h("Copper Shell"), p("It glows."), p("It hums.")],
      ),
    );
    const other = byBlock(
      [para("Tin Shell: It glows.")],
      [h("Copper Shell"), p("It glows.")],
    );
    expect(ofBlocks(other)).toEqual(["differs"]);
    const printed = byBlock(
      [para("Tin Shell: It glows.")],
      [h("Copper Shell"), p("Tin Shell: It glows.")],
    );
    expect(ofBlocks(printed)).not.toContain("match");
    const icon = byBlock(
      [para("Copper Shell: It glows.")],
      [h("Copper Shell", { actions: "one-action" }), p("It glows.")],
    );
    expect(ofBlocks(icon)).toEqual(["differs"]);
  });

  it("[AON-006] compares the action icon of the printed name with the heading's", () => {
    const run = (actions: string) =>
      byBlock(
        [para("Copper Shell [two-actions]: It glows.")],
        [h("Copper Shell", { actions }), p("It glows.")],
      );
    expectAll(run("two-actions"));
    for (const actions of ["one-action", ""])
      expect(ofBlocks(run(actions))).toEqual(["differs"]);
  });

  it("[AON-009] notes only what the heading adds to the printed name", () => {
    const run = (extra: Extra) =>
      byBlock(
        [para("Copper Shell: It glows.")],
        [h("Copper Shell", extra), p("It glows.")],
      ).results[0]!;
    expect(run({ type: "Item", level: "1" }).note).toBe(
      "the page's heading adds Item 1",
    );
    expect(run({}).note).toBeUndefined();
  });

  it("[AON-009] notes nothing under a grade or an unfilled nested action", () => {
    const run = (...segments: Segment[]) =>
      byBlock(
        [para("Copper Shell: It glows.")],
        [h("Copper Shell"), p("It glows."), ...segments],
      ).results.slice(-1)[0]!;
    const results = [
      run(
        grade("Copper Shell (Commercial)", "Commercial", "", {
          level: undefined,
        }),
        p("It hums."),
      ),
      run(h("Tin Shell"), {
        kind: "placeholder",
        text: "Dig",
        action: { href: "", key: "actions/1-dig" },
      }),
    ];
    expect(results.map((r) => r.result)).toEqual(["aon-only", "placeholder"]);
    for (const { note } of results) expect(note).toBeUndefined();
  });

  it("[AON-009] notes the page's fields and other sections", () => {
    const result = byBlock(
      [para("Copper Shell: It glows.")],
      [
        h("Copper Shell", { type: "Spell", level: "1" }),
        f("Usage", "held"),
        p("It glows."),
        h("Tin Shell"),
        p("It hums."),
      ],
    );
    expect(names(result)).toEqual(["match", ...Array(3).fill("aon-only")]);
    expectAll(result);
  });

  it("[AON-009] never notes a table or a label that it doesn't know", () => {
    for (const extra of [
      row(["Depth", "Speed"], "Deep", "20"),
      f("Glow", "bright"),
    ]) {
      const result = byBlock(
        [para("Copper Shell: It glows.")],
        [h("Copper Shell", { type: "Spell" }), p("It glows."), extra],
      );
      expect(result.results.at(-1)!.note).toBeUndefined();
      expect(result.confirmed).toBe(false);
    }
  });

  it("[AON-007] doesn't match text under another heading", () => {
    const result = byBlock(
      [para("Copper Shell: It glows.")],
      [h("Copper Shell"), h("Tin Shell"), p("It glows.")],
    );
    expect(ofBlocks(result)).not.toContain("match");
    expect(result.confirmed).toBe(false);
  });

  it("[AON-009] reports paragraphs, list items and rules fields that the blocks don't cover", () => {
    for (const extra of [
      p("It hums."),
      li("It hums."),
      f("Effect", "It hums."),
      f("Critical Success", "It hums."),
    ]) {
      const result = byBlock(
        [para("Copper Shell: It glows.")],
        [h("Copper Shell"), p("It glows."), extra],
      );
      expect(result.results.at(-1)).toMatchObject({ result: "aon-only" });
      expect(result.results.at(-1)!.note).toBeUndefined();
      expect(result.confirmed).toBe(false);
    }
  });
});

describe("choosing the page's part", () => {
  const FULL = { type: "Creature", level: "3" };
  it("[AON-005] keeps the part with the most matches and names it", () => {
    const item = itemOf([title(NAME, FULL), para("It digs.")]);
    const wrong = locatedOf([
      h(NAME, { type: "Spell", level: "2" }),
      p("It flies."),
    ]);
    const right = locatedOf([h(NAME, FULL), p("It digs.")], undefined, [
      "a note",
    ]);
    for (const parts of [
      [wrong, right],
      [right, wrong],
    ]) {
      const { result, used } = compareItem(item, parts, CONTEXT);
      expect(parts[used]).toBe(right);
      expectAll(result);
      expect(result.notes).toEqual([
        "a note",
        `compared with the heading "${NAME} Creature 3", not with "${NAME} Spell 2"`,
      ]);
    }
  });

  it("[AON-005] keeps the part with the fewest differences among equal matches", () => {
    const item = itemOf([title(NAME, FULL), para("It digs.")]);
    const more = locatedOf([
      h(NAME, { type: "Spell", level: "2" }),
      p("It digs."),
      p("It flies."),
    ]);
    const fewer = locatedOf([
      h(NAME, { type: "Feat", level: "2" }),
      p("It digs."),
    ]);
    for (const parts of [
      [more, fewer],
      [fewer, more],
    ])
      expect(parts[compareItem(item, parts, CONTEXT).used]).toBe(fewer);
  });

  it("[AON-005] compares nothing without a part", () => {
    const { result, used } = compareItem(itemOf([title(NAME)]), [], CONTEXT);
    expect(used).toBe(-1);
    expect(names(result)).toEqual(["wrong-page"]);
    expect(result.confirmed).toBe(false);
  });

  it("[AON-005] accepts segments with and without the part's heading, and compares its parsed name", () => {
    const heading = head(NAME, { type: "Item", level: "3" });
    const blocks = [
      title(NAME, { type: "Item", level: "3" }),
      para("It digs."),
    ];
    const printed: Segment = {
      kind: "heading",
      text: "Old Crab Item 3",
      heading,
    };
    for (const segments of [[p("It digs.")], [printed, p("It digs.")]])
      expectAll(
        resultOf(itemOf(blocks), [locatedOf(segments, heading)], CONTEXT),
      );
  });
});

describe("nothing on the page or in the book goes unreported", () => {
  const FULL = { type: "Creature", level: "3" };
  /** The parts that a page has for the entry's name: each such heading down to the next one that isn't deeper. */
  const partsOf = (segments: Segment[]): Located[] =>
    segments.flatMap((s, i) => {
      if (s.heading?.name !== NAME || s.grade !== undefined) return [];
      const { depth } = s.heading;
      const end = segments.findIndex(
        (o, k) => k > i && o.heading !== undefined && o.heading.depth <= depth,
      );
      return [locatedOf(segments.slice(i, end < 0 ? undefined : end))];
    });
  const inner = (extra: Extra = {}) => h(NAME, { ...extra, depth: 3 });
  const open = (result: ItemResult) =>
    result.results
      .filter((r) => r.result === "aon-only" && r.note === undefined)
      .map((r) => r.aon);

  it("[AON-005] reports what stands above and below an inner heading of the same name", () => {
    const item = itemOf([title(NAME, FULL), para("The crab digs.")]);
    for (const outer of [h(NAME), h(NAME, { ...FULL, level: "4" })]) {
      const parts = partsOf([
        outer,
        p("The crab can't swim."),
        inner(FULL),
        p("The crab digs."),
      ]);
      expect(parts).toHaveLength(2);
      for (const order of [parts, parts.toReversed()]) {
        const { result, used } = compareItem(item, order, CONTEXT);
        expect(order[used]).toBe(parts[0]);
        expect(ofBlocks(result)).toEqual(["match", "match"]);
        expect(open(result)).toEqual([NAME, "The crab can't swim."]);
        expect(result.confirmed).toBe(false);
        expect(result.notes).toEqual([]);
      }
    }
    const copies = partsOf([h(NAME), inner(FULL), p("The crab digs.")]).map(
      (part) => ({ ...part, segments: part.segments.map((s) => ({ ...s })) }),
    );
    expectAll(resultOf(item, copies, CONTEXT));
    const twice = resultOf(
      item,
      [copies[0]!, structuredClone(copies[0]!)],
      CONTEXT,
    );
    expectAll(twice);
    expect(twice.notes).toEqual([]);
  });

  it("[AON-007] reads grades under the inner of two headings", () => {
    const item = itemOf([
      title(NAME, { type: "Item", level: "1+" }),
      para("Type commercial; Level 1"),
      para("The glow is dim."),
    ]);
    const parts = partsOf([
      h(NAME),
      inner({ type: "Item", level: "1+" }),
      grade(NAME, "Commercial", "1", { depth: 4 }),
      p("The glow is dim."),
    ]);
    expectAll(resultOf(item, parts, CONTEXT));
  });

  it("[AON-005] names the separate parts that it didn't use", () => {
    const item = itemOf([title(NAME, FULL), para("The crab digs.")]);
    const result = resultOf(
      item,
      partsOf([
        h(NAME, { type: "Spell", level: "2" }),
        p("It flies."),
        h(NAME, FULL),
        p("The crab digs."),
      ]),
      CONTEXT,
    );
    expectAll(result);
    expect(result.notes).toEqual([
      `compared with the heading "${NAME} Creature 3", not with "${NAME} Spell 2"`,
    ]);
  });

  it("[AON-005] reports the text of another part unless its heading has another type", () => {
    const item = itemOf([title(NAME, FULL), para("The crab digs.")]);
    const run = (other: Segment, used: Segment = h(NAME, FULL)) => {
      const parts = [
        locatedOf([other, p("The crab can't swim.")]),
        locatedOf([used, p("The crab digs.")]),
      ];
      const result = resultOf(item, parts, CONTEXT);
      expect(resultOf(item, parts.toReversed(), CONTEXT)).toEqual(result);
      expect(result.notes).toHaveLength(1);
      return result;
    };
    for (const other of [
      h(NAME),
      h(NAME, { level: "3" }),
      h(NAME, { ...FULL, level: "4" }),
      h(NAME, { type: "creature", level: "4" }),
    ]) {
      const result = run(other);
      expect(ofBlocks(result)).toEqual(["match", "match"]);
      expect(open(result)).toEqual([other.text, "The crab can't swim."]);
      expect(result.confirmed).toBe(false);
    }
    expectAll(run(h(NAME, { type: "Spell", level: "4" })));

    // Without a type on the used heading, the other may be the same entry.
    const plain = resultOf(
      itemOf([title(NAME), para("The crab digs.")]),
      [
        locatedOf([h(NAME, FULL), p("The crab can't swim.")]),
        locatedOf([h(NAME), p("The crab digs.")]),
      ],
      CONTEXT,
    );
    expect(open(plain)).toEqual([NAME, "The crab can't swim."]);
    expect(plain.confirmed).toBe(false);
  });

  it("[AON-005] looks for the type on the inner headings of each part too", () => {
    const item = itemOf([title(NAME, FULL), para("The crab digs.")]);
    const run = (used: Segment[], other: Segment[]) =>
      resultOf(
        item,
        [
          locatedOf([...used, p("The crab digs.")]),
          locatedOf([...other, p("The crab can't swim.")]),
        ],
        CONTEXT,
      );
    const spell = h(NAME, { type: "Spell", level: "4" });
    expectAll(run([h(NAME), inner(FULL)], [spell]));
    const mixed = run([h(NAME, FULL)], [spell, inner({ ...FULL, level: "4" })]);
    expect(open(mixed)).toHaveLength(3);
    expect(mixed.confirmed).toBe(false);
  });

  it("[AON-005] reports an action's page in another part as a placeholder", () => {
    const action = { href: "", key: "actions/1-dig" };
    const result = resultOf(
      itemOf([title(NAME, FULL)]),
      [
        locatedOf([h(NAME, FULL)]),
        locatedOf([h(NAME), { kind: "placeholder", text: "Dig", action }]),
      ],
      CONTEXT,
    );
    expect(result.results.at(-1)).toMatchObject({
      result: "placeholder",
      aon: action.key,
    });
  });

  it("[AON-009] never notes a block that the page lacks for a block id", () => {
    for (const block of [
      bb("caption", "10 feet"),
      bb("map-label", "Reef Crab"),
      bb("caption", NAME),
      title(NAME),
    ]) {
      const result = compare(
        [para("Test Crab: It digs in warm mud."), block],
        [h(NAME), p("It digs in warm mud."), f("Range", "20 feet")],
        { byBlock: true },
      );
      expect(result.results[1]).toMatchObject({ result: "book-only" });
      expect(result.results[1]!.note).toBeUndefined();
      expect(result.confirmed).toBe(false);
    }
  });

  it("[AON-009] notes no caption or map label that could be a sentence", () => {
    const noted = (text: string) =>
      (["caption", "map-label"] as const).map(
        (kind) => below([bb(kind, text)], []).results[0]!.note !== undefined,
      );
    for (const text of [
      "CRABS CAN'T ENTER THE WATER",
      "Crabs Take Double Damage",
      "Crabs Can Not Swim",
      "CRABS CAN’T SWIM",
      "No Crabs",
      "Takes 2 Damage",
      "Speed: Double",
      "The Old Crab of Mud",
    ])
      expect([text, noted(text)]).toEqual([text, [false, false]]);
    for (const text of [
      "Reef Crab",
      "THE DEEP POOL",
      "Crab of the Reef",
      "10 feet",
    ])
      expect([text, noted(text)]).toEqual([text, [true, true]]);
  });

  const COLUMNS = ["Depth", "Speed"];
  const rows = [
    row(COLUMNS, "Shallow", "10"),
    row(COLUMNS, "Deep", "20"),
    row(COLUMNS, "Abyss", "30"),
  ];
  it("[AON-009] reports the other rows of a table that a block matched", () => {
    const blocks = [
      para("Test Crab: It digs."),
      table(COLUMNS, ["Shallow", "10"], ["Deep", "20"]),
    ];
    const run = (segments: Segment[]) =>
      compare(blocks, [h(NAME), p("It digs."), ...segments], { byBlock: true });
    expectAll(run(rows.slice(0, 2)));
    const more = run(rows);
    expect(open(more)).toEqual(["Abyss | 30"]);
    expect(more.confirmed).toBe(false);
    expect(open(run([rows[2]!, ...rows.slice(0, 2)]))).toEqual(["Abyss | 30"]);
    expect(
      open(run([rows[2]!, f("Trigger", "a crab"), ...rows.slice(0, 2)])),
    ).toEqual(["Abyss | 30"]);
  });

  it("[AON-009] reports the other fields of a run that a block matched", () => {
    const result = compare(
      [para("Test Crab: It digs."), para("Price 1 credit")],
      [h(NAME), p("It digs."), f("Price", "1 credit"), f("Usage", "held")],
      { byBlock: true },
    );
    expect(open(result)).toEqual(["Usage held"]);
    expect(result.confirmed).toBe(false);
  });

  it("[AON-009] reports a repeated subheading that could move text to another section", () => {
    const long = [
      ["Attack", "It bites."],
      ["Defense", "It hides."],
      ["Attack", "It gains 5 temporary Hit Points."],
    ] as const;
    const texts = [long[0][0], long[0][1], long[1][0], long[1][1], long[2][1]];
    const block = (text: string) =>
      text.endsWith(".") ? para(text) : title(text);
    const segment = (text: string) => (text.endsWith(".") ? p(text) : h(text));
    const page = below(texts.map(block), long.flat().map(segment));
    expect(open(page)).toEqual(["Attack"]);
    expect(page.confirmed).toBe(false);
    const book = below(long.flat().map(block), texts.map(segment));
    expect(book.results.filter((r) => r.result === "book-only")).toEqual([
      expect.not.objectContaining({ note: expect.anything() }),
    ]);
    expect(book.confirmed).toBe(false);
    // Without text between them, the last sentence would still change its section.
    const bare = below(
      [title("Attack"), title("Defense"), para("It bites.")],
      [h("Attack"), h("Defense"), h("Attack"), p("It bites.")],
    );
    expect(bare.confirmed).toBe(false);
  });

  it("[AON-009] sets aside a heading printed again after a caption", () => {
    const run = (between: BookBlock) =>
      below([between, title(NAME), para("It digs.")], [p("It digs.")]);
    expect(run(bb("caption", "Reef Crab")).confirmed).toBe(true);
    expect(run(para("It swims.")).confirmed).toBe(false);
  });

  it("[AON-009] sets aside a caption with the entry's name anywhere", () => {
    expectAll(
      ((result) => ({
        ...result,
        results: result.results.filter((r) => r.result !== "book-only"),
      }))(below([para("It digs."), bb("caption", NAME)], [p("It digs.")])),
    );
    expect(
      below([para("It digs."), title(NAME)], [p("It digs.")]).confirmed,
    ).toBe(false);
  });

  it("[AON-007] never matches a trait line with a segment whose traits are unknown", () => {
    for (const traits of [undefined, []]) {
      const result = below(
        [bb("trait-line", "", { traits: [] })],
        [{ kind: "traits", text: "Wet", traits }],
      );
      expect(ofBlocks(result)).not.toContain("match");
      expect(result.confirmed).toBe(false);
    }
  });

  it("[AON-009] compares a run-in name with the fuller of two headings, and rarity is a difference", () => {
    const run = (...headings: Segment[]) =>
      compare([para("Test Crab: It digs.")], [...headings, p("It digs.")], {
        byBlock: true,
      });
    expectAll(run(h(NAME), inner({ type: "Spell", level: "7" })));
    expect(run(h(NAME, { rest: "(RARE)" })).confirmed).toBe(false);
    expect(run(h(NAME), inner({ rest: "(RARE)" })).confirmed).toBe(false);
  });

  it("[AON-006] shows a bullet that stands alone on the page with its text", () => {
    const result = below([para("• It digs.")], [p("•"), p("It digs.")]);
    expect(result.results).toMatchObject([
      { result: "match", aon: "•\nIt digs." },
    ]);
    expectAll(result);
  });

  it("[AON-009] gives every block and every segment one result", () => {
    let seed = 7;
    const below1 = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const pick = <T>(list: readonly T[]): T => list[below1(list.length)]!;
    const labels = ["Price", "Usage", "Bulk", "Effect", "Success", "Range"];
    let confirmed = 0;
    for (let round = 0; round < 600; round++) {
      const byBlock = below1(3) === 0;
      const segments: Segment[] = [h(NAME, { depth: 1 })];
      const blocks: BookBlock[] = byBlock ? [] : [title(NAME)];
      const size = 1 + below1(10);
      for (let i = 0; i < size; i++) {
        const text = `The crab ${pick(["digs", "rests", "hides"])} in pool ${i}.`;
        const label = pick(labels);
        const [segment, block] = pick<() => [Segment, BookBlock]>([
          () => [p(text), para(text)],
          () => [li(text), para(text)],
          () => [ability(`Dig ${i}`), para(`Dig ${i}`)],
          () => [f(label, `${i}`), para(`${label} ${i}`)],
          () => [
            t("Crab", `Reach ${i} ft.`),
            traitLine(`Reach ${i} ft.`, "Crab"),
          ],
          () => [
            row(COLUMNS, `Pool ${i}`, "10"),
            table(COLUMNS, [`Pool ${i}`, "10"]),
          ],
          () => [h(`Part ${i}`, { depth: 3 }), title(`Part ${i}`)],
          () => [
            {
              ...h(NAME, { depth: 1 + below1(2), level: `${i}` }),
              text: `${NAME} ${i}`,
            },
            title(NAME, { level: `${i}` }),
          ],
          () => [
            grade(NAME, `Grade ${i}`, `${100 + i}`, {
              type: undefined,
              depth: 3,
            }),
            para(`Type grade ${i}; Level ${100 + i}`),
          ],
          () => [
            {
              kind: "placeholder",
              text,
              action: { href: "", key: `actions/${i}-dig` },
            },
            para(text),
          ],
        ])();
        const change = below1(12);
        if (change !== 0) segments.push(segment);
        if (change !== 1) blocks.push(block);
        if (change === 2) blocks.push(bb("caption", NAME));
        if (change === 3) blocks.push(para("•"));
        if (change === 4) blocks.reverse();
        if (change === 5) segments.push(p(`The gull sings ${i} times.`));
      }
      if (byBlock) blocks.unshift(para(`${NAME}: It waits.`));
      if (byBlock) segments.splice(1, 0, p("It waits."));
      const result = resultOf(
        itemOf(blocks, { byBlock }),
        partsOf(segments),
        CONTEXT,
      );
      expect(result.results.flatMap((r) => r.block ?? []).toSorted()).toEqual(
        blocks.map((b) => b.block.id).toSorted(),
      );
      // The blocks that share a result with a bullet repeat its text.
      const bullets = new Set(
        blocks.filter((b) => b.text === "•").map((b) => b.block.id),
      );
      const reported = result.results
        .filter(
          // The heading's level is reported beside the heading.
          ({ note }) => !note?.startsWith("the heading's level:"),
        )
        .filter(
          (r) =>
            r.block === undefined ||
            !bullets.has(r.block) ||
            r.result === "aon-only",
        )
        .flatMap((r) => r.aon?.split("\n") ?? []);
      const expected = segments.flatMap((s) =>
        // A part that isn't compared shows a grade's heading as printed.
        s.grade === undefined || reported.includes(s.text)
          ? [s.action?.key ?? s.text]
          : [`Type ${s.grade.toLowerCase()}`, `Level ${s.heading!.level}`],
      );
      // A matched run-in name stands for the page's heading, whose text no result shows.
      if (byBlock && result.results[0]!.result === "match") {
        const level = /adds (\S+)$/.exec(result.results[0]!.note ?? "")?.[1];
        reported.push(level === undefined ? NAME : `${NAME} ${level}`);
      }
      expect(reported.toSorted()).toEqual(expected.toSorted());
      if (!result.confirmed) continue;
      confirmed++;
      if (!byBlock)
        for (const r of result.results)
          if (r.result === "aon-only") expect(r.note).toMatch(/^repeats /);
    }
    expect(confirmed).toBeGreaterThan(20);
  });

  it(
    "[AON-007] takes no more than quadratic time on texts that nearly match",
    { timeout: 60_000 },
    () => {
      expectGrowth(200, (size) => {
        below(
          Array.from({ length: size }, () =>
            para("The crab digs in warm mud."),
          ),
          Array.from({ length: size * 1.5 }, () =>
            p("The crab digs in cold mud."),
          ),
        );
      });
      const labels =
        "Access Area Bulk Cast Cost Defense Duration Frequency Hands Price Range Usage";
      expectGrowth(60, (size) => {
        below(
          [para(`(page 12) ${"The crab digs in warm mud. ".repeat(size)}`)],
          [
            ...Array.from({ length: size / 2 }, (_, i) =>
              p(`It waits ${i} days.`),
            ),
            ...labels.split(" ").map((label) => f(label, "1")),
          ],
        );
      });
    },
  );
});

it(
  "[AON-007] compares 200 blocks with 300 segments in no more than quadratic time",
  { timeout: 60_000 },
  () => {
    expectGrowth(200, (size) => {
      const blocks = Array.from({ length: size }, (_, i) =>
        para(
          i % 2 === 0
            ? `Crab ${i} digs. Crab ${i} rests.`
            : `Crab ${i} waits near reef ${i}.`,
        ),
      );
      const segments = blocks.flatMap((b, i) =>
        i % 2 === 0
          ? [p(`Crab ${i} digs.`), p(`Crab ${i} rests.`)]
          : [p(b.text)],
      );
      expect(segments).toHaveLength(size * 1.5);
      expectAll(below(blocks, segments));
    });
  },
);

describe("the place where an action's page begins or ends", () => {
  const NAP = {
    url: { href: "https://2e.aonsrd.com/actions/7-nap", key: "actions/7-nap" },
  };
  const nap = (...segments: Segment[]): Segment[] =>
    segments.map((s) => ({ ...s, page: NAP, stretch: 1 }));
  const later = (...segments: Segment[]): Segment[] =>
    segments.map((s) => ({ ...s, stretch: 2 }));
  const COLUMNS = ["Crab", "Legs"];

  it("[AON-007] is never inside a table", () => {
    const book = table(COLUMNS, ["Reef", "8"], ["Moon", "6"]);
    const rows = [row(COLUMNS, "Reef", "8"), row(COLUMNS, "Moon", "6")];
    expectAll(below([book], nap(...rows)));
    const split = [...nap(rows[0]!), ...later(rows[1]!)];
    expect(below([book], split).confirmed).toBe(false);
  });

  it("[AON-007] is never passed by starting inside a run of fields", () => {
    const text = para("Frequency once; Duration 1 day; Range 5 feet");
    const fields = [f("Range", "5 feet"), f("Duration", "1 day")];
    const frequency = f("Frequency", "once");
    expectAll(below([text], [frequency, ...fields]));
    const result = below([text], [...nap(frequency), ...later(...fields)]);
    expect(ofBlocks(result)).toEqual(["differs"]);
  });

  it("[AON-007] splits a run of fields, so each page's own may be sorted", () => {
    const text = para("Duration 1 day; Range 5 feet");
    const own = later(f("Range", "5 feet"), f("Duration", "1 day"));
    expectAll(
      below(
        [para("Frequency once"), text],
        [...nap(f("Frequency", "once")), ...own],
      ),
    );
  });

  it("[AON-009] keeps the fields of an action of the same name out of the common part", () => {
    const segments = [
      h(NAME),
      p("It digs."),
      ...nap(h(NAME), f("Range", "5 feet")),
      ...later(
        grade(NAME, "Minor", "1", { type: undefined }),
        f("Range", "5 feet"),
      ),
    ];
    const { results } = compare([title(NAME)], segments);
    expect(results.map((r) => r.note)).not.toContain(
      "repeats the common part's field",
    );
  });

  it("[AON-009] keeps a nested action's text under the headings of the outer one", () => {
    const inner = { url: NAP.url, outer: NAP };
    const doze = [h("Doze", { actions: "one-action" }), p("It dozes.")];
    const { results } = compare(
      [para(`${NAME} [one-action]: It digs.`)],
      [
        h(NAME, { actions: "one-action" }),
        p("It digs."),
        ...nap(h("Nap")),
        ...doze.map((s) => ({ ...s, page: inner, stretch: 2 })),
      ],
      { byBlock: true },
    );
    expect(results.at(-1)).toMatchObject({
      aon: "It dozes.",
      note: "under another heading",
    });
  });

  it("[AON-006] keeps an action's heading from being the entry's", () => {
    const block = para(`${NAME} [one-action]: It digs.`);
    const second = [h(NAME, { actions: "one-action" }), p("It digs.")];
    const checked = (segments: Segment[]) =>
      ofBlocks(compare([block], segments, { byBlock: true }));
    expect(checked([h(NAME), ...second])).toEqual(["match"]);
    expect(checked([h(NAME), ...nap(...second)])).not.toContain("match");
  });

  it("[AON-005] doesn't make a part of the page of its own inner one", () => {
    const text = [h(NAME, { depth: 3 }), p("It digs.")];
    const result = resultOf(
      itemOf([title(NAME), para("It naps."), title(NAME), para("It digs.")]),
      [
        locatedOf([h(NAME), ...nap(p("It naps.")), ...later(...text)]),
        locatedOf(text),
      ],
      CONTEXT,
    );
    expectAll(result);
    expect(names(result)).toEqual(matches(4));
  });
});

describe("paragraphs that the page prints as one", () => {
  const NOTE = "printed as one paragraph with its neighbours";
  const A = "The crab digs 3 feet, or more.";
  const B = "It doesn't rest; it gains +2 to Digging.";
  const C = "Then it naps.";
  const D = "It wakes at dawn.";
  const NAP = {
    url: { href: "https://2e.aonsrd.com/actions/7-nap", key: "actions/7-nap" },
  };
  const all = (...texts: string[]) => p(texts.join(" "));
  const expectJoined = (result: ItemResult, texts: string[]): void => {
    expectAll(result);
    expect(result.results.filter((r) => r.note === NOTE)).toMatchObject(
      texts.map((book) => ({ book, aon: texts.join(" ") })),
    );
  };
  const expectOpen = (result: ItemResult): void => {
    expect(result.confirmed).toBe(false);
    expect(result.results.map((r) => r.note)).not.toContain(NOTE);
  };

  it.each([[[A, B]], [[A, B, C]], [[A, B, C, D]]])(
    "[AON-007] match together: %j",
    (texts) => {
      expectJoined(below(texts.map(para), [all(...texts)]), texts);
    },
  );

  it("[AON-007] match between blocks that match alone", () => {
    const blocks = ["It swims.", A, B, "Range 5 feet", "It sings."].map(para);
    const segments = [
      p("It swims."),
      all(A, B),
      f("Range", "5 feet"),
      p("It sings."),
    ];
    expectJoined(below(blocks, segments), [A, B]);
  });

  it("[AON-007] match in two runs next to each other", () => {
    const result = below([A, B, C, D].map(para), [all(A, B), all(C, D)]);
    expectAll(result);
    expect(result.results.map((r) => r.aon)).toEqual([
      `${A} ${B}`,
      `${A} ${B}`,
      `${C} ${D}`,
      `${C} ${D}`,
    ]);
  });

  it.each(["rules", "flavor", "sidebar"] as const)(
    "[AON-007] match for blocks of the kind %s",
    (kind) => {
      expectJoined(below([bb(kind, A), bb(kind, B)], [all(A, B)]), [A, B]);
    },
  );

  it("[AON-007] match under their own grade only", () => {
    const minor = para("Type minor; Level 1");
    const major = para("Type major; Level 5");
    const graded = (name: string, level: string) =>
      grade(NAME, name, level, { type: undefined });
    const run = (...segments: Segment[]) =>
      below(
        [minor, para(A), para(B), major, para(C)],
        [graded("Minor", "1"), ...segments],
      );
    expectJoined(run(all(A, B), graded("Major", "5"), p(C)), [A, B]);
    expectOpen(run(graded("Major", "5"), all(A, B), p(C)));
  });

  it("[AON-007] end where another grade begins", () => {
    const line = "Type major; Level 5";
    const blocks = [para("Type minor; Level 1"), para(A), para(line), para(B)];
    const minor = grade(NAME, "Minor", "1", { type: undefined });
    const major = grade(NAME, "Major", "5", { type: undefined });
    expectOpen(below(blocks, [minor, all(A, line, B)]));
    expectOpen(below(blocks, [minor, all(A, line, B), major]));
  });

  it("[AON-007] match on an action's page and never across its end", () => {
    const nap = (s: Segment): Segment => ({ ...s, page: NAP, stretch: 1 });
    const later = (s: Segment): Segment => ({ ...s, stretch: 2 });
    const blocks = [A, B, C].map(para);
    const result = below(blocks, [nap(all(A, B)), later(p(C))]);
    expectJoined(result, [A, B]);
    expect(result.results.map((r) => r.url)).toEqual([
      NAP.url.href,
      NAP.url.href,
      undefined,
    ]);
    expectOpen(below(blocks, [nap(all(A, "It")), later(all(B.slice(3), C))]));
  });

  it("[AON-006] match after the name of a block id, and never with another name", () => {
    const run = (name: string, heading = h(NAME)) =>
      compare([para(`${name}: ${A}`), para(B)], [heading, all(A, B)], {
        byBlock: true,
      });
    const result = run(NAME, h(NAME, { type: "Hazard" }));
    expectAll(result);
    expect(result.results.map((r) => r.note)).toEqual([
      `${NOTE}; the page's heading adds Hazard`,
      NOTE,
    ]);
    expectAll(run(NAME));
    expectOpen(run("Other Crab"));
    // The whole paragraph, name included, doesn't make up for the page's other heading.
    expectOpen(
      compare(
        [para(`Other Crab: ${A}`), para(B)],
        [h(NAME), all(`Other Crab: ${A}`, B)],
        { byBlock: true },
      ),
    );
  });

  it("[AON-007] match one by one when the page has both", () => {
    const { results } = below([para(A), para(B)], [all(A, B), p(A), p(B)]);
    expect(results.map(({ result, note }) => [result, note])).toEqual([
      ["match", undefined],
      ["match", undefined],
      ["aon-only", undefined],
    ]);
    const after = below([para(A), para(B)], [p(A), p(B), all(A, B)]);
    expect(after.results.map((r) => r.note)).not.toContain(NOTE);
  });

  it.each([
    ["a word", "digs", "rests"],
    ["a digit", "3", "4"],
    ["a sign", "+2", "-2"],
    ["a lost sign", "+2", "2"],
    ["a capital", "Digging", "digging"],
    ["a full stop inside", "more. It", "more It"],
    ["the last full stop", "naps.", "naps"],
    ["a comma", "feet, or", "feet or"],
    ["a semicolon", "rest; it", "rest, it"],
    ["a removed not", "doesn't", "does"],
    ["a space", "crab digs", "crabdigs"],
  ])("[AON-007] never match with a change: %s", (_, from, to) => {
    const text = [A, B, C].join(" ");
    expect(text).toContain(from);
    expectOpen(below([A, B, C].map(para), [p(text.replace(from, to))]));
  });

  it.each([
    ["swapped", [B, A, C], [all(A, B, C)]],
    ["missing in the book", [A, C], [all(A, B, C)]],
    ["missing at the book's end", [A, B], [all(A, B, C)]],
    ["missing at the book's start", [B, C], [all(A, B, C)]],
    ["extra in the book", [A, B, C], [all(A, C)]],
    ["with only a part in one paragraph", [A, B, C], [all(A, B), p("It")]],
    ["in two paragraphs", [A, B, C], [p("The crab"), p("digs."), p(C)]],
    ["cut elsewhere", [A, B, C], [all(A, "It"), all("doesn't rest.", C)]],
  ])("[AON-007] don't match when %s", (_, texts, segments) => {
    expect(below(texts.map(para), segments).confirmed).toBe(false);
  });

  it("[AON-007] never match a paragraph that another block used", () => {
    const whole = [A, B].join(" ");
    for (const texts of [
      [A, B, whole],
      [whole, A, B],
    ]) {
      const result = below(texts.map(para), [p(whole)]);
      expectOpen(result);
      const matched = result.results.filter((r) => r.result === "match");
      expect(matched.map((r) => r.book)).toEqual([whole]);
    }
    for (const segments of [
      [all(A, "C"), p(A)],
      [p(A), all(A, "C")],
    ]) {
      const { results } = below([para(A), para("C")], segments);
      expect(results.map((r) => r.result).sort()).toEqual([
        "aon-only",
        "match",
        "match",
      ]);
    }
  });

  it("[AON-009] stay open when their paragraph stands in another place", () => {
    const long = [C, C, D, D, A, B].join(" ");
    const result = below([para(long), para(A), para(B)], [all(A, B), p(long)]);
    expectOpen(result);
    expect(result.results[0]).toMatchObject({ result: "match" });
    expect(result.results.map((r) => r.mark)).not.toContain("moved");
  });

  it.each([
    ["a bullet", para("•")],
    ["a text with a bullet", para("• It hums.")],
    ["a text with another bullet", para("▪ It hums.")],
    ["a heading", title("It hums.")],
    ["a trait line", traitLine("It hums.")],
    [
      "a rules block read as a heading",
      bb("rules", "It hums.", { heading: head("It hums.") }),
    ],
    [
      "a rules block read as a trait line",
      bb("rules", "It hums.", { traits: ["It hums."] }),
    ],
    ["a table", table(["It hums."])],
    ["a caption", bb("caption", "It hums.")],
    ["a map label", bb("map-label", "It hums.")],
    ["a list", bb("list", "It hums.")],
    ["a degree of success", bb("outcome", "It hums.")],
    ["a statistics block", bb("stat-block", "It hums.")],
    ["a block without letters", para("—")],
    ["an empty block", para("")],
  ])("[AON-007] end at %s", (_, block) => {
    const between = block.text === "•" ? [A, B] : [A, block.text, B];
    const blocks = [para(A), block, para(B)];
    expectOpen(below(blocks, [all(...between)]));
    expectOpen(below(blocks, [all(A, B)]));
    // A bullet alone and the text after it are one block, which may match.
    if (block.text === "•") return;
    expectOpen(below([block, para(A)], [p([block.text, A].join(" ").trim())]));
  });

  it.each([
    ["list item", li],
    ["ability", ability],
    ["heading", h],
    ["field", (text: string) => f("The", text.replace("The ", ""))],
    ["table row", (text: string) => row(["Crab"], text)],
  ])("[AON-007] never match a page's %s", (_, made) => {
    expectOpen(below([para(A), para(B)], [made([A, B].join(" "))]));
  });

  it("[AON-007] never match with a page reference left out or reworded", () => {
    const run = (book: string, page: string) =>
      resultOf(
        itemOf([title(NAME), para(A), para(book), para(C)]),
        [locatedOf([h(NAME), all(A, page, C)])],
        { ...CONTEXT, headings: new Set(["flares & smoke"]) },
      );
    const book = "It hums (see Flares & Smoke on page 12).";
    expect(run(book, book).confirmed).toBe(true);
    expectOpen(run(book, "It hums."));
    expectOpen(run(book, "It hums (see Flares & Smoke)."));
    expectOpen(run(book, "It hums (see Flares Smoke on page 12)."));
  });

  it(
    "[AON-007] are found in a long entry in no more than quadratic time",
    { timeout: 60_000 },
    () => {
      expectGrowth(400, (size) => {
        const texts = Array.from(
          { length: size },
          (_, i) => `The crab digs ${i}.`,
        );
        const segments = Array.from({ length: size / 4 }, (_, i) =>
          all(...texts.slice(i * 4, i * 4 + 4)),
        );
        expectAll(below(texts.map(para), segments));
      });
    },
  );
});

describe("a paragraph that covers several grades", () => {
  const NOTE = "split into paragraphs that the page prints under its grades";
  const A = "You need a claw kit to dig.";
  const B = "A tactical test crab adds a +1 item bonus.";
  const C = "An advanced test crab adds a +2 item bonus.";
  const top = h(NAME, { type: "Item", level: "0+" });
  const commercial = grade(NAME, "Commercial", "0");
  const tactical = grade(NAME, "Tactical", "3");
  const advanced = grade(NAME, "Advanced", "5");
  const split = (text: string, segments: Segment[]): ItemResult =>
    compare([para(`${NAME}: ${text}`)], [top, ...segments], { byBlock: true });
  const expectSplit = (result: ItemResult, ...pieces: string[]): void => {
    expect(result.results[0]).toMatchObject({
      block: "b0",
      result: "match",
      aon: pieces.join("\n"),
    });
    expect(result.results[0]!.note).toContain(NOTE);
    // No table has the item here, so its statistics differ, and nothing else keeps it from being confirmed.
    for (const { result: kind, note } of result.results.slice(1))
      if (kind === "differs")
        expect(note).toMatch(/: no row or matching block/);
      else expect([kind, note]).toEqual(["aon-only", expect.any(String)]);
  };
  const expectDiffers = (result: ItemResult): void => {
    expect(result.confirmed).toBe(false);
    expect(ofBlocks(result)).toEqual(["differs"]);
    expect(result.results[0]!.note ?? "").not.toContain(NOTE);
  };

  it("[AON-014] matches when each part stands under the grade it names", () => {
    expectSplit(
      split(`${A} ${B} ${C}`, [
        f("Hands", "2"),
        p(A),
        commercial,
        f("Frequency", "one reef"),
        tactical,
        f("Frequency", "every reef"),
        p(B),
        advanced,
        p(C),
      ]),
      A,
      B,
      C,
    );
  });

  it("[AON-014] matches parts of several sentences", () => {
    const more = `${B} It hums.`;
    expectSplit(
      split(`${A} It is red. ${more}`, [
        p(`${A} It is red.`),
        tactical,
        p(more),
      ]),
      `${A} It is red.`,
      more,
    );
  });

  it("[AON-014] matches a first part under the grade it names", () => {
    expectSplit(split(`${B} ${C}`, [tactical, p(B), advanced, p(C)]), B, C);
    expectDiffers(split(`${A} ${C}`, [tactical, p(A), advanced, p(C)]));
  });

  it("[AON-014] reads signs in a grade's name as printed", () => {
    const other = "A crab-king's (mk.2) test crab has claws.";
    const king = grade(NAME, "Crab-King's (Mk.2)", "9");
    expectSplit(split(`${A} ${other}`, [p(A), king, p(other)]), A, other);
    const wrong = "A crab-king's (mkx2) test crab has claws.";
    expectDiffers(split(`${A} ${wrong}`, [p(A), king, p(wrong)]));
  });

  it("[AON-014] matches in an entry's own paragraph", () => {
    const result = compare(
      [title(NAME, { type: "Item", level: "0+" }), para(`${A} ${B}`)],
      [top, p(A), tactical, p(B)],
    );
    expect(result.results[1]).toMatchObject({ result: "match", note: NOTE });
  });

  it("[AON-008] lists the references that a part leaves out", () => {
    const result = split(`${A.slice(0, -1)} (page 12). ${B}`, [
      p(A),
      tactical,
      p(B),
    ]);
    expect(result.results[0]).toMatchObject({
      result: "match-ref",
      refs: ["(page 12)"],
    });
    expect(result.results[0]!.note).toContain(NOTE);
  });

  it("[AON-014] prefers the match of the whole paragraph", () => {
    const { results } = split(`${B} ${C}`, [
      p(`${B} ${C}`),
      tactical,
      p(B),
      advanced,
      p(C),
    ]);
    expect(results[0]).toMatchObject({ result: "match", aon: `${B} ${C}` });
    expect(results[0]!.note).not.toContain(NOTE);
  });

  it.each<[string, string, Segment[]]>([
    ["under the wrong grade", `${A} ${B}`, [p(A), commercial, p(B), tactical]],
    [
      "under each other's grades",
      `${A} ${B} ${C}`,
      [p(A), advanced, p(B), tactical, p(C)],
    ],
    [
      "that names no grade",
      `${A} It adds a +1 item bonus.`,
      [p(A), tactical, p("It adds a +1 item bonus.")],
    ],
    [
      "that names its grade only inside another word",
      `${A} A non-tactical test crab has claws.`,
      [p(A), tactical, p("A non-tactical test crab has claws.")],
    ],
    [
      "that names another grade too",
      `${A} A tactical test crab adds more than an advanced one.`,
      [
        p(A),
        tactical,
        p("A tactical test crab adds more than an advanced one."),
        advanced,
      ],
    ],
    [
      "that names a later grade but stands in the common part",
      `${A} ${B}`,
      [p(A), p("Other text."), p(B), tactical],
    ],
    [
      "in another order",
      `${A} ${B} ${C}`,
      [p(A), advanced, p(C), tactical, p(B)],
    ],
    [
      "that is only part of the page's paragraph",
      `${A} ${B}`,
      [p(A), tactical, p(`${B} It hums.`)],
    ],
    [
      "whose first one is only part of the page's paragraph",
      `${A} ${B}`,
      [p(`It is red. ${A}`), tactical, p(B)],
    ],
    [
      "whose signs differ",
      `${A} ${B}`,
      [p(A), tactical, p(B.replace("+1", "-1"))],
    ],
    ["that is the whole paragraph", B, [p(A), tactical, p(B)]],
    [
      "with text left over at the end",
      `${A} ${B} It hums.`,
      [p(A), tactical, p(B)],
    ],
    [
      "with text left over in the middle",
      `${A} It hums. ${B}`,
      [p(A), tactical, p(B)],
    ],
    [
      "with text left over at the start",
      `It hums. ${A} ${B}`,
      [p(A), tactical, p(B)],
    ],
    ["that isn't a paragraph", `${A} ${B}`, [p(A), tactical, li(B)]],
    [
      "under another heading after the grade",
      `${A} ${B}`,
      [p(A), tactical, h("Rust", { depth: 3 }), p(B)],
    ],
    [
      "after an abbreviation",
      "The kit digs 30 ft. Tactical test crabs add more.",
      [p("The kit digs 30 ft."), tactical, p("Tactical test crabs add more.")],
    ],
    [
      "after initials",
      "The kit is by C.R. Tactical test crabs add more.",
      [p("The kit is by C.R."), tactical, p("Tactical test crabs add more.")],
    ],
    [
      "after an ellipsis",
      "The kit digs… Tactical test crabs add more.",
      [p("The kit digs…"), tactical, p("Tactical test crabs add more.")],
    ],
    [
      "inside a sentence",
      "The kit digs, Tactical test crabs add more.",
      [p("The kit digs,"), tactical, p("Tactical test crabs add more.")],
    ],
    [
      "before a lower-case word",
      "The kit digs. tactical test crabs add more.",
      [p("The kit digs."), tactical, p("tactical test crabs add more.")],
    ],
  ])("[AON-014] differs with a part %s", (_, text, segments) => {
    expectDiffers(split(text, segments));
  });

  it("[AON-014] doesn't split a paragraph that matches whole at another place", () => {
    const other = "It is a red kit that hums and digs.";
    const result = compare(
      [
        title(NAME, { type: "Item", level: "0+" }),
        para(other),
        para(`${B} ${C}`),
      ],
      [top, p(`${B} ${C}`), p(other), tactical, p(B), advanced, p(C)],
    );
    expect(result.confirmed).toBe(false);
    for (const { note } of result.results)
      expect(note ?? "").not.toContain(NOTE);
  });

  it(
    "[AON-014] takes no more than quadratic time on parts that repeat",
    { timeout: 60_000 },
    () => {
      expectGrowth(24, (size) => {
        const result = split(`${A}${` ${B}`.repeat(size)} It hums.`, [
          p(A),
          tactical,
          ...Array.from({ length: size * 2 }, () => p(B)),
        ]);
        expectDiffers(result);
      });
    },
  );

  it.each<[string, string, string]>([
    ["the name", NAME, "The tactical test crab is red."],
    ["the plural", NAME, "Tactical test crabs have claws."],
    [
      "a name with a possessive",
      "Crab's Claw",
      "A tactical crab's claw adds +1.",
    ],
    [
      "the two words of Medkit",
      "Medkit",
      "A tactical medical toolkit adds +1.",
    ],
    [
      "the plural of the two words",
      "Medkit",
      "Tactical medical toolkits add +1.",
    ],
  ])("[AON-014] reads the grade before %s", (_, name, text) => {
    const result = compare(
      [para(`${name}: ${A} ${text}`)],
      [
        h(name, { type: "Item", level: "0+" }),
        p(A),
        grade(name, "Tactical", "3"),
        p(text),
      ],
      { byBlock: true, name },
    );
    expectSplit(result, A, text);
  });

  it.each<[string, string, string]>([
    ["of something else", NAME, "You can fit it to tactical weapons."],
    ["of something else at the start", NAME, "Tactical weapons fit it."],
    ["of a longer word", NAME, "A tactical test crabber has claws."],
    ["at the end of a sentence", NAME, "It digs like a tactical test crab."],
    [
      "after another subject",
      NAME,
      "It adds +2. A tactical test crab adds +1.",
    ],
    ["in a comparison", NAME, "Unlike a tactical test crab, all others hum."],
    [
      "after the item in another form",
      NAME,
      "An official test crab beats a tactical one.",
    ],
    [
      "beside another grade",
      NAME,
      "A tactical or superior test crab has claws.",
    ],
    [
      "before another grade",
      NAME,
      "A tactical test crab or superior one hums.",
    ],
    [
      "before a sentence about a grade without a heading",
      NAME,
      "A tactical test crab adds +1. A superior test crab adds +3.",
    ],
    [
      "in a sentence that adds a grade without a heading",
      NAME,
      "A tactical test crab adds +1, as well as a superior one.",
    ],
    [
      "that belongs to the item's name",
      "Tactical Crab",
      "The tactical crab has claws.",
    ],
    ["before a longer name", NAME, "A tactical test crab cage has claws."],
    ["before a longer plural", NAME, "Tactical test crabs cage has claws."],
    [
      "before a longer name with a hyphen",
      NAME,
      "A tactical test crab-cage has claws.",
    ],
    [
      "before a word that may be part of a name",
      NAME,
      "A tactical test crab can adds +1.",
    ],
    ["before a possessive", NAME, "The tactical test crab's cage has claws."],
    [
      "before a name without its possessive",
      "Crab's Claw",
      "A tactical crab claw adds +1.",
    ],
    [
      "before words like Medkit's",
      "Medkit",
      "Tactical medium toolkits add +1.",
    ],
    ["before another kit", "Medkit", "A tactical medic kit adds +1."],
    [
      "before words that a name contracts",
      "Crabkit",
      "Tactical crabby toolkits add +1.",
    ],
  ])("[AON-014] differs with a grade's word %s", (_, name, text) => {
    const result = compare(
      [para(`${name}: ${A} ${text}`)],
      [
        h(name, { type: "Item", level: "0+" }),
        p(A),
        grade(name, "Tactical", "3"),
        p(text),
      ],
      { byBlock: true, name },
    );
    expectDiffers(result);
  });

  it.each(["Ltd", "Inc", "Corp", "Co", "Prof"])(
    "[AON-014] doesn't split after %s.",
    (word) => {
      const first = `The kit is by Crab ${word}.`;
      expectDiffers(split(`${first} ${B}`, [p(first), tactical, p(B)]));
    },
  );

  it(
    "[AON-014] takes no more than quadratic time on many parts and a reference",
    { timeout: 60_000 },
    () => {
      expectGrowth(200, (size) => {
        const pieces = Array.from(
          { length: size },
          (_, i) => `${B.slice(0, -1)} on day ${i}.`,
        );
        const result = split(`${A} ${pieces.join(" ")} It hums (page 12).`, [
          p(A),
          tactical,
          ...pieces.map((text) => p(text)),
        ]);
        expectDiffers(result);
      });
    },
  );

  it("[AON-014] reports the page's text that no part covers", () => {
    const { confirmed, results } = split(`${A} ${B}`, [
      p(A),
      p("It hums."),
      tactical,
      p(B),
    ]);
    expect(confirmed).toBe(false);
    expect(results.filter((r) => r.block === undefined)).toContainEqual(
      expect.objectContaining({ result: "aon-only", aon: "It hums." }),
    );
  });

  it("[AON-014] doesn't split a paragraph that the book prints under a grade", () => {
    const result = compare(
      [
        title(NAME, { type: "Item", level: "0+" }),
        para("Type tactical; Level 3"),
        para(`${B} ${C}`),
      ],
      [top, tactical, p(B), advanced, p(C)],
    );
    expect(ofBlocks(result)).toEqual(["match", "match", "differs"]);
  });

  it("[AON-014] doesn't split between an entry's page and an action's", () => {
    const result = split(`${A} ${B}`, [
      p(A),
      tactical,
      { ...p(B), stretch: 1 },
    ]);
    expectDiffers(result);
  });
});

describe("[AON-012] an item's rows beside its blocks", () => {
  const STATISTICS = { Level: "1", Price: "30", Bulk: "L" };
  const rowsOf = (values: Record<string, string> = STATISTICS): ItemRows => {
    const { block } = table(["Item", "Level"], [NAME, "1"]);
    return {
      family: "gear",
      rows: [
        {
          block: { ...block, id: "gear#table-1" },
          row: 1,
          cell: NAME,
          name: NAME,
          statistics: Object.entries(values).map(([label, value]) => ({
            label,
            value,
          })),
          problems: [],
        },
      ],
      problems: [],
    };
  };
  const heading = h(NAME, { type: "Item", level: "1" });
  const printed = () => title(NAME, { type: "Item", level: "1" });
  const page = (price = "30 credits"): Segment[] => [
    heading,
    f("Price", price),
    f("Bulk", "L"),
    p("The crab digs."),
  ];
  const blocks = () => [printed(), para("The crab digs.")];
  const equipment = (rows: ItemRows | undefined): Partial<BookItem> => ({
    entryType: "ITEM",
    level: "1",
    ...(rows !== undefined && { rows }),
  });
  const open = ({ results }: ItemResult) =>
    results
      .filter(({ result, note }) => result !== "match" && note === undefined)
      .concat(results.filter(({ blocking }) => blocking === true));

  it("adds a result for each cell, and confirms the item when all agree", () => {
    const result = compare(blocks(), page(), equipment(rowsOf()));
    expect(names(result)).toEqual(matches(5));
    expect(result.results.map(({ cell }) => cell?.column)).toEqual([
      undefined,
      undefined,
      "Level",
      "Price",
      "Bulk",
    ]);
    expect(result.confirmed).toBe(true);
  });

  it("reports a wrong cell once, with the page's field", () => {
    const result = compare(blocks(), page("31 credits"), equipment(rowsOf()));
    expect(result.results.filter((r) => r.result !== "match")).toMatchObject([
      { result: "differs", book: "30", aon: "31 credits" },
    ]);
    expect(result.confirmed).toBe(false);
  });

  it("isn't confirmed by a note that is blocking", () => {
    const rows = rowsOf({ ...STATISTICS, Hands: "—" });
    const result = compare(blocks(), page(), equipment(rows));
    expect(open(result)).toMatchObject([
      { result: "book-only", blocking: true, cell: { column: "Hands" } },
    ]);
    expect(result.confirmed).toBe(false);
  });

  it("needs a block that matches beside the rows", () => {
    const rows = rowsOf();
    rows.rows[0]!.grade = "tactical";
    const result = compare(
      [bb("caption", "Reef Crab")],
      [grade(NAME, "Tactical", "1"), ...page().slice(1, 3)],
      equipment(rows),
    );
    expect(names(result)).toEqual(["book-only", ...matches(3)]);
    // The caption is only a note, so nothing else keeps the item from being confirmed.
    expect(open(result)).toEqual([]);
    expect(result.confirmed).toBe(false);
  });

  it.each([undefined, rowsOf()])(
    "never notes a statistic of a block id's page that nothing covers",
    (rows) => {
      const result = compare(
        [para("The crab digs.")],
        [...page(), f("Hands", "1"), row(["Grade", "Level"], "Tactical", "2")],
        { ...equipment(rows), byBlock: true },
      );
      const about = result.results.filter(
        ({ aon }) => aon === "Hands 1" || aon === "Tactical | 2",
      );
      expect(about.map((r) => r.result)).toEqual(["differs", "differs"]);
      expect(result.confirmed).toBe(false);
    },
  );

  it("reports a statistic once that a block differs from", () => {
    const result = compare(
      [printed(), para("Price 31 credits")],
      [heading, f("Price", "30 credits")],
      equipment(undefined),
    );
    expect(names(result)).toEqual(["match", "differs"]);
  });

  it("notes a statistic of a grade that repeats the matched common one", () => {
    const run = (bulk: string) =>
      compare(
        [printed(), para("Bulk L"), para("Type tactical; Level 1")],
        [
          heading,
          f("Bulk", "L"),
          grade(NAME, "Tactical", "1"),
          f("Bulk", bulk),
        ],
        equipment(undefined),
      );
    expectAll(run("L"));
    expect(names(run("1"))).toEqual([...matches(3), "differs"]);
  });

  it("compares a statistic in the text and in the row", () => {
    const text = (price: string) => [printed(), para(`Price ${price}`)];
    const segments = [heading, f("Price", "30 credits"), f("Bulk", "L")];
    const of = (price: string, cell: string) =>
      compare(
        text(price),
        segments,
        equipment(rowsOf({ ...STATISTICS, Price: cell })),
      );
    expect(of("30 credits", "30").confirmed).toBe(true);
    expect(of("31 credits", "30").confirmed).toBe(false);
    expect(of("30 credits", "31").confirmed).toBe(false);
  });

  it("[AON-009] reports a dash that says something below an ability too", () => {
    const run = (label: string) =>
      compare(
        blocks(),
        [...page(), h("Reef", { depth: 3 }), f(label, "—")],
        equipment(rowsOf()),
      );
    for (const label of ["Hands", "Reload"]) {
      const result = run(label);
      expect(result.confirmed).toBe(false);
      expect(result.results.filter(({ aon }) => aon === `${label} —`)).toEqual([
        expect.objectContaining({ result: "differs" }),
      ]);
    }
    const [note] = open(run("Range")).filter(({ aon }) => aon === "Range —");
    expect(note).toBeUndefined();
  });

  it("compares no field below an ability or another heading", () => {
    for (const inner of [ability("Pinch"), h("Reef", { depth: 3 })]) {
      const result = compare(
        blocks(),
        [heading, p("The crab digs."), inner, f("Price", "30 credits")],
        equipment(rowsOf({ Level: "1", Price: "30" })),
      );
      const price = result.results.find(({ cell }) => cell?.column === "Price");
      expect(price?.result).toBe("book-only");
      expect(result.confirmed).toBe(false);
    }
  });

  it("chooses the part of the page by its blocks, not by its rows", () => {
    const text = [printed(), para("The crab digs."), para("It rests.")];
    const right = locatedOf([
      heading,
      p("The crab digs."),
      p("It rests."),
      f("Price", "31 credits"),
    ]);
    const wrong = locatedOf([
      heading,
      f("Price", "30 credits"),
      f("Bulk", "L"),
      p("The crab digs."),
    ]);
    const item = itemOf(text, equipment(rowsOf()));
    expect(compareItem(item, [wrong, right], CONTEXT).used).toBe(1);
    expect(compareItem(item, [right, wrong], CONTEXT).used).toBe(0);
  });

  it("chooses between parts with equal blocks by what stays open", () => {
    const right = locatedOf(page());
    const wrong = locatedOf(page("31 credits"));
    const item = itemOf(blocks(), equipment(rowsOf()));
    expect(compareItem(item, [wrong, right], CONTEXT).used).toBe(1);
  });
});
