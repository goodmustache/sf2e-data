// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  equalParts,
  pageRefs,
  type RefContext,
} from "../../aon-check/crossref.ts";
import type { Segment } from "../../aon-check/types.ts";

const CONTEXT: RefContext = {
  titles: ["starfinder crab core", "pathfinder reef guide"],
  headings: new Set(["signal flares", "hover", "area 51", "hide or seek"]),
};
const p = (text: string): Segment => ({ kind: "paragraph", text });
const f = (label: string, value: string, end = ""): Segment => ({
  kind: "field",
  text: `${label} ${value}${end}`,
  field: { label, value },
});
const compare = (book: string, ...parts: (string | Segment)[]) =>
  equalParts(
    book,
    parts.map((x) => (typeof x === "string" ? p(x) : x)),
    CONTEXT,
  );
const SAME = { equal: true, refs: [] };
const DIFFERENT = { equal: false, refs: [] };

describe("equalParts without references", () => {
  it("[AON-007] joins whole neighbouring parts", () => {
    expect(
      compare("The crab digs. It rests.", "The crab digs.", "It rests."),
    ).toEqual(SAME);
    expect(
      compare(
        "Pinch [one-action] The crab digs.",
        "Pinch [one-action]",
        "The crab digs.",
      ),
    ).toEqual(SAME);
    expect(compare("The crab digs.", "The crab digs.", "It rests.")).toEqual(
      DIFFERENT,
    );
    expect(compare("The crab digs. It rests.", "The crab digs.")).toEqual(
      DIFFERENT,
    );
    expect(compare("The crabdigs.", "The crab", "digs.")).toEqual(DIFFERENT);
  });

  it("[AON-007] never accepts nothing, a placeholder or a table row", () => {
    expect(compare("")).toEqual(DIFFERENT);
    expect(compare("•", "•")).toEqual(DIFFERENT);
    expect(compare("Pinch", { kind: "placeholder", text: "Pinch" })).toEqual(
      DIFFERENT,
    );
    expect(compare("Deep 4", { kind: "table-row", text: "Deep 4" })).toEqual(
      DIFFERENT,
    );
  });

  it("[AON-007] never skips an empty part", () => {
    expect(compare("The crab digs.", "", "The crab digs.")).toEqual(DIFFERENT);
  });

  it("[AON-006] ignores a comma or semicolon between two fields only", () => {
    expect(
      compare(
        "Range 30 feet; Targets 1 crab",
        f("Range", "30 feet"),
        f("Targets", "1 crab"),
      ),
    ).toEqual(SAME);
    expect(
      compare(
        "Range 30 feet Targets 1 crab",
        f("Range", "30 feet", ","),
        f("Targets", "1 crab"),
      ),
    ).toEqual(SAME);
    expect(
      compare(
        "Cast [reaction]; Range 30 feet",
        f("Cast", "[reaction]"),
        f("Range", "30 feet"),
      ),
    ).toEqual(SAME);
    expect(
      compare(
        "Range 30 feet. Targets 1 crab",
        f("Range", "30 feet"),
        f("Targets", "1 crab"),
      ),
    ).toEqual(DIFFERENT);
    expect(
      compare(
        "Range 30 feet;; Targets 1 crab",
        f("Range", "30 feet"),
        f("Targets", "1 crab"),
      ),
    ).toEqual(DIFFERENT);
    expect(compare("Range 30 feet;", f("Range", "30 feet"))).toEqual(DIFFERENT);
    expect(
      compare(
        "Range 30 feet; The crab digs.",
        f("Range", "30 feet"),
        "The crab digs.",
      ),
    ).toEqual(DIFFERENT);
  });

  it.each<[string, Segment["kind"]]>([
    ["a paragraph", "paragraph"],
    ["a list item", "list-item"],
    ["an ability", "ability"],
  ])("[AON-007] compares punctuation where %s ends", (_name, kind) => {
    const parts: Segment[] = [
      { kind, text: "salt" },
      { kind, text: "foam" },
    ];
    expect(compare("salt, foam", ...parts)).toEqual(DIFFERENT);
    expect(compare("salt foam", ...parts)).toEqual(SAME);
  });

  it("[AON-006] ignores case in a field's label only", () => {
    expect(compare("RANGE 30 feet", f("Range", "30 feet"))).toEqual(SAME);
    expect(compare("Range 30 Feet", f("Range", "30 feet"))).toEqual(DIFFERENT);
    expect(compare("RANGE 30 feet", "Range 30 feet")).toEqual(DIFFERENT);
  });

  it("[AON-006] reads any dash that is a whole field as no value", () => {
    expect(
      compare("Bulk –; Hands 1", f("Bulk", "—", ";"), f("Hands", "1")),
    ).toEqual(SAME);
    expect(compare("Bulk —", f("Bulk", "–"))).toEqual(SAME);
    expect(compare("Bulk –", f("Bulk", ""))).toEqual(DIFFERENT);
    expect(compare("Bulk", f("Bulk", "—"))).toEqual(DIFFERENT);
    expect(compare("Bulk 1 – 2", f("Bulk", "1 — 2"))).toEqual(DIFFERENT);
    expect(compare("–", "—")).toEqual(DIFFERENT);
  });

  it("[AON-006] compares a run-in name with the heading and the rest with the text", () => {
    const named = (over = {}): Segment => ({
      kind: "heading",
      text: "Copper Shell",
      heading: { name: "Copper Shell", actions: "", depth: 2, ...over },
    });
    expect(
      compare("COPPER SHELL: The crab digs.", named(), "The crab digs."),
    ).toEqual(SAME);
    expect(
      compare("Copper Shells: The crab digs.", named(), "The crab digs."),
    ).toEqual(DIFFERENT);
    expect(
      compare("Copper Shell: The crab rests.", named(), "The crab digs."),
    ).toEqual(DIFFERENT);
    expect(compare("Copper Shell:", named())).toEqual(DIFFERENT);
    for (const over of [
      { level: "3" },
      { type: "Item" },
      { actions: "reaction" },
      { rest: "(RARE)" },
    ])
      expect(
        compare("Copper Shell: The crab digs.", named(over), "The crab digs."),
      ).toEqual(DIFFERENT);
  });
});

describe("equalParts with references", () => {
  it.each([
    ["(page 12)", "It digs (page 12) now.", "It digs now."],
    ["(on page 12)", "It digs (on page 12).", "It digs."],
    [
      "(see page 12)",
      "It digs (see page 12), then rests.",
      "It digs, then rests.",
    ],
    [
      "(see Signal Flares on page 12)",
      "It digs (see Signal Flares on page 12).",
      "It digs.",
    ],
    ["(Signal Flares page 12)", "It digs (Signal Flares page 12).", "It digs."],
    [
      "(as described in Signal Flares on page 12)",
      "It digs (as described in Signal Flares on page 12).",
      "It digs.",
    ],
    [
      "(as explained in Signal Flares on page 12)",
      "It digs (as explained in Signal Flares on page 12).",
      "It digs.",
    ],
    ["(Crab Core 209)", "It digs (Crab Core 209).", "It digs."],
    [
      "(Starfinder Crab Core 209)",
      "It digs (Starfinder Crab Core 209).",
      "It digs.",
    ],
    ["(Reef Guide 9)", "It digs (Reef Guide 9).", "It digs."],
    [
      "; page 12",
      "Speed 5 feet (tethered; page 12), swim 20 feet",
      "Speed 5 feet (tethered), swim 20 feet",
    ],
    ["on page 12", "Use the table on page 12 to dig.", "Use the table to dig."],
    ["see page 12", "To dig deeper, see page 12.", "To dig deeper,."],
    ["on pages 12-14", "Use the tables on pages 12–14.", "Use the tables."],
    [
      "on pages 12 and 14",
      "Use the tables on pages 12 and 14.",
      "Use the tables.",
    ],
    [
      "on pages 12, 14-15, and 20",
      "Use the tables on pages 12, 14–15, and 20.",
      "Use the tables.",
    ],
    [
      "on pages 12 and 14",
      "Use the tables on pages 12 and 14, then dig.",
      "Use the tables, then dig.",
    ],
    [
      "on pages 12-14",
      "Use the tables on pages 12–14 to dig.",
      "Use the tables to dig.",
    ],
    [
      "on page 12 of Crab Core",
      "Use the table on page 12 of Crab Core.",
      "Use the table.",
    ],
  ])("[AON-008] accepts that the page lacks %s", (ref, book, aon) => {
    expect(compare(book, aon)).toEqual({ equal: true, refs: [ref] });
    expect(compare(book, book)).toEqual(SAME);
  });

  it.each([
    ["It digs (see Signal Flares on page 12).", "It digs (see Signal Flares)."],
    ["It digs (see Signal Flares on page 12).", "It digs (Signal Flares)."],
    ["It digs (see page 12).", "It digs (page 12)."],
    [
      "It digs (as described in Signal Flares on page 12).",
      "It digs (Signal Flares).",
    ],
    ["It digs (Crab Core 209).", "It digs (Crab Core)."],
    ["To dig, see page 12 of Crab Core.", "To dig, see Crab Core."],
    ["Use the table on page 12 of Crab Core.", "Use the table of Crab Core."],
    ["It digs (see Area 51 on page 12).", "It digs (see Area 51)."],
    ["It digs (see Area 51 on page 12).", "It digs (Area 51)."],
    ["It digs (Area 51 page 12).", "It digs (Area 51)."],
  ])("[AON-008] accepts a reference's own words: %s", (book, aon) => {
    const result = compare(book, aon);
    expect(result.equal).toBe(true);
    expect(result.refs).toHaveLength(1);
  });

  it.each([
    ["other link text", "It digs (page 12).", "It digs (Signal Flares)."],
    [
      "other words in a sentence",
      "Use the table on page 12.",
      "Use the table in Chapter Two.",
    ],
    ["another page", "It digs (page 12).", "It digs (page 13)."],
    [
      "an added number",
      "It digs (see Signal Flares on page 12).",
      "It digs (see Signal Flares 3).",
    ],
    [
      "a page number that loses its word",
      "The holes on page 12 collapse.",
      "The holes 12 collapse.",
    ],
    [
      "a word that only led to the page",
      "The lamps are on page 12.",
      "The lamps are on.",
    ],
    [
      "own words without the parenthesis",
      "It digs (see Signal Flares on page 12).",
      "It digs Signal Flares.",
    ],
    [
      "own words in another order",
      "It digs (see Signal Flares on page 12).",
      "It digs (Flares Signal).",
    ],
    [
      "a parenthesis with a rule and a page",
      "It digs (needing a DC 40 test, as described on page 12).",
      "It digs.",
    ],
    [
      "that parenthesis without its page",
      "It digs (needing a DC 40 test, as described on page 12).",
      "It digs (needing a DC 40 test, as described).",
    ],
    [
      "a rule before a comma",
      "It digs (tethered, page 12).",
      "It digs (tethered).",
    ],
    [
      "a missing rule before a page",
      "It digs (tethered; page 12).",
      "It digs.",
    ],
    [
      "a changed rule before a page",
      "It digs (tethered; page 12).",
      "It digs (hover).",
    ],
    [
      "a name in lower case, which may be a rule",
      "It flies (hover on page 12).",
      "It flies.",
    ],
    [
      "a title that is no heading",
      "It digs (see Mud Pies on page 12).",
      "It digs.",
    ],
    ["an unknown book", "It digs (Mud Core 12).", "It digs."],
    ["a title alone", "It digs (Signal Flares).", "It digs."],
    ["a chapter", "It digs (see Chapter 3).", "It digs."],
    ["a whole missing sentence", "It digs. See page 12.", "It digs."],
    [
      "a whole missing sentence with a rule",
      "It digs. It rests on page 12.",
      "It digs.",
    ],
    [
      "a changed word beside a reference",
      "It digs 5 feet (page 12).",
      "It digs 6 feet.",
    ],
    [
      "changed punctuation beside a reference",
      "It digs (page 12), then rests.",
      "It digs then rests.",
    ],
    [
      "a count after a page",
      "Use the table on page 12, 3 crabs dig.",
      "Use the table crabs dig.",
    ],
    [
      "a count after pages",
      "Use the tables on pages 12, 3 crabs dig.",
      "Use the tables crabs dig.",
    ],
    [
      "a count that reads as a last page",
      "Use the tables on pages 12 and 3 crabs dig.",
      "Use the tables crabs dig.",
    ],
    [
      "a higher count after pages",
      "Use the tables on pages 12 and 30 crabs dig.",
      "Use the tables crabs dig.",
    ],
    [
      "a higher count after pages that stay",
      "Use the tables on pages 12 and 30 feet of rope.",
      "Use the tables on pages 12 feet of rope.",
    ],
    [
      "a count after a longer list",
      "Use the tables on pages 12, 14, and 30 crabs dig.",
      "Use the tables crabs dig.",
    ],
    [
      "a series of counts after pages",
      "Use the tables on pages 12 and 30, 40, or 50 crabs dig.",
      "Use the tables, 40, or 50 crabs dig.",
    ],
    [
      "two counts after pages, joined by a comma and a word",
      "Use the tables on pages 12 and 30, or 40 crabs dig.",
      "Use the tables, or 40 crabs dig.",
    ],
    [
      "a list before a count, with the count kept",
      "Use the tables on pages 12, 14, and 30 crabs dig.",
      "Use the tables, 14, and 30 crabs dig.",
    ],
    [
      "a range as a count after pages",
      "Use the tables on pages 12–14 and 20–30 crabs dig.",
      "Use the tables crabs dig.",
    ],
    [
      "a count after pages, before an icon",
      "Use the tables on pages 12 and 30 [reaction] to dig.",
      "Use the tables [reaction] to dig.",
    ],
    [
      "a length after pages",
      "Use the tables on pages 12 and 30' poles.",
      "Use the tables' poles.",
    ],
    [
      "a count after pages in a parenthesis",
      "It digs (on pages 12 and 30 crabs).",
      "It digs.",
    ],
    [
      "pages in a parenthesis with a rule",
      "It digs (tethered; pages 12 and 30 crabs).",
      "It digs (tethered).",
    ],
    [
      "a page given twice",
      "Use the tables on pages 12 and 12.",
      "Use the tables.",
    ],
    [
      "a number joined to one page",
      "Use the table on page 12–30 crabs dig.",
      "Use the table crabs dig.",
    ],
    [
      "a page in a parenthesis around another",
      "It digs (tethered (hover) on page 12).",
      "It digs (tethered (hover)).",
    ],
    [
      "a joining word alone",
      "Use the tables on pages 12 and 14.",
      "Use the tables and.",
    ],
    [
      "a joining word of a title alone",
      "It digs (see Hide or Seek on page 12).",
      "It digs (or).",
    ],
    [
      "a title's number without its title",
      "It digs (see Area 51 on page 12).",
      "It digs (51).",
    ],
    [
      "a title's number changed to the page's",
      "It digs (see Area 51 on page 12).",
      "It digs (see Area 12).",
    ],
    [
      "a title with the page's number",
      "It digs (see Area 51 on page 12).",
      "It digs (see Area 51 12).",
    ],
    ["a leading word alone", "It digs (see page 12).", "It digs (see)."],
    ["an empty parenthesis", "It digs (see page 12).", "It digs ()."],
    [
      "own words after another bracket",
      "It digs (see Signal Flares on page 12).",
      "It digs [Signal Flares).",
    ],
    [
      "own words joined by a hyphen",
      "It digs (see Signal Flares on page 12).",
      "It digs (see Signal-Flares).",
    ],
    [
      "a distance that begins with a number",
      "It rests on page 12-foot stilts.",
      "It rests foot stilts.",
    ],
    [
      "a block that is only a reference",
      "(see Signal Flares on page 12)",
      "(see Signal Flares)",
    ],
    ["a block that is only references", "(page 12) (page 13).", "(page 12)."],
  ])("[AON-008] refuses %s", (_name, book, aon) => {
    expect(compare(book, aon)).toEqual(DIFFERENT);
  });

  it("[AON-008] accepts a reference's own words in a field's value", () => {
    expect(
      compare(
        "Range 5 (see Signal Flares on page 12)",
        f("Range", "5 (see Signal Flares)"),
      ),
    ).toEqual({ equal: true, refs: ["(see Signal Flares on page 12)"] });
  });

  it("[AON-008] lists only the references left out", () => {
    expect(
      compare(
        "Digs (page 12) and rests (page 13).",
        "Digs (page 12) and rests.",
      ),
    ).toEqual({
      equal: true,
      refs: ["(page 13)"],
    });
  });

  it("[AON-008] finds a reference beside an icon, at the start and at a boundary", () => {
    expect(
      compare(
        "Pinch [reaction] (page 12) It digs.",
        "Pinch [reaction]",
        "It digs.",
      ).equal,
    ).toBe(true);
    expect(compare("(page 12) It digs.", "It digs.").equal).toBe(true);
    expect(
      compare("Range 5 (page 12); Bulk 1", f("Range", "5"), f("Bulk", "1"))
        .equal,
    ).toBe(true);
    expect(
      compare(
        "It digs (see Signal Flares on page 12).",
        "It digs (see Signal",
        "Flares).",
      ).equal,
    ).toBe(false);
  });

  it("[AON-008] handles many references in one text", () => {
    const book = `Start ${"(page 12) ".repeat(300)}end`;
    expect(compare(book, "Start end").refs).toHaveLength(300);
    expect(compare(book, `Start ${"(page 12) ".repeat(150)}stop`)).toEqual(
      DIFFERENT,
    );
  });
});

describe("pageRefs", () => {
  it("[AON-008] gives each reference's place", () => {
    const text = "Dig (page 12) or hide (tethered; page 13) on page 14.";
    const refs = pageRefs(text, CONTEXT);
    expect(refs.map((r) => r.text)).toEqual([
      "(page 12)",
      "; page 13",
      "on page 14",
    ]);
    for (const r of refs) expect(text.slice(r.start, r.end)).toBe(r.text);
  });
});
