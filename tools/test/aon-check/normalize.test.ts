// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  normalizeCell,
  normalizeDistance,
  normalizeLabel,
  normalizePrice,
  normalizeText,
  sameHeading,
  sameTraits,
  splitTraits,
} from "../../aon-check/normalize.ts";
import type { Heading } from "../../aon-check/types.ts";

const heading = (over: Partial<Heading> = {}): Heading => ({
  name: "Copper Wave",
  actions: "",
  depth: 1,
  ...over,
});

describe("normalizeText", () => {
  it.each([
    ["a run of whitespace", " one\n two\u00a0\t three ", "one two three"],
    [
      "a space after a hyphen between letters",
      "a half- built hut",
      "a half-built hut",
    ],
    ["curly quotes", "“the crab’s ‘den’”", "\"the crab's 'den'\""],
    ["the ellipsis character", "wait… go", "wait... go"],
    ["an en dash", "3–5 crabs", "3-5 crabs"],
    ["a minus", "a −2 penalty", "a -2 penalty"],
    ["a non-breaking hyphen", "half‑built", "half-built"],
    [
      "spaces around an icon",
      "Pinch [one-action] The crab",
      "Pinch[one-action]The crab",
    ],
    ["a leading bullet", "• The crab pinches.", "The crab pinches."],
    [
      "a thousands separator",
      "1,250 pearls or 1,000,000",
      "1250 pearls or 1000000",
    ],
  ])("[AON-006] gives %s one form", (_name, text, normal) => {
    expect(normalizeText(text)).toBe(normal);
  });

  it.each([
    ["a digit", "gains 12 pearls", "gains 13 pearls"],
    ["a die", "2d6 damage", "2d8 damage"],
    ["a sign", "a +2 bonus", "a –2 bonus"],
    ["a missing sign", "a +2 bonus", "a 2 bonus"],
    ["a unit", "30 feet", "30 miles"],
    ["a hyphen", "a re-formed crab", "a reformed crab"],
    ["a hyphen against a space", "a half-built hut", "a half built hut"],
    ["a comma", "sand, salt and foam", "sand salt and foam"],
    ["a capital in prose", "the Crab rests", "the crab rests"],
    ["a removed not", "it can not swim", "it can swim"],
    ["an em dash against an en dash", "salt—foam", "salt–foam"],
    ["a removed dash", "salt – foam", "salt foam"],
    ["another icon", "Pinch [one-action]", "Pinch [reaction]"],
    ["a missing icon", "Pinch [one-action]", "Pinch"],
    [
      "to against or between icons",
      "[one-action] to [two-actions]",
      "[one-action] or [two-actions]",
    ],
    ["a comma before two digits", "tables 1,25", "tables 125"],
    ["a comma before four digits", "tables 1,2500", "tables 12500"],
    [
      "a comma with a space before three digits",
      "tables 1, 250",
      "tables 1250",
    ],
    ["a space after a hyphen before a digit", "low- 5", "low-5"],
    ["a space after an en dash between letters", "salt– foam", "salt–foam"],
    ["a bullet inside the text", "salt • foam", "salt foam"],
    ["brackets that hold no icon", "Pinch [ red ] now", "Pinch[ red ]now"],
  ])("[AON-006] keeps %s different", (_name, a, b) => {
    expect(normalizeText(a)).not.toBe(normalizeText(b));
  });

  it("[AON-006] ignores case in a label only", () => {
    expect(normalizeLabel("COPPER  WAVE")).toBe(normalizeLabel("Copper Wave"));
    expect(normalizeText("COPPER")).not.toBe(normalizeText("Copper"));
  });

  it("[AON-006] reads any dash that is a whole cell as no value", () => {
    expect(normalizeCell("–")).toBe(normalizeCell(" — "));
    expect(normalizeCell("-")).toBe(normalizeCell("—"));
    expect(normalizeCell("—")).not.toBe(normalizeCell(""));
    expect(normalizeCell("a — b")).not.toBe(normalizeCell("a – b"));
  });
});

describe("sameHeading", () => {
  it("[AON-007] ignores case and depth", () => {
    expect(
      sameHeading(
        heading({ name: "COPPER WAVE", type: "SPELL", level: "3" }),
        heading({ type: "Spell", level: "3", depth: 2 }),
      ),
    ).toEqual({ equal: true });
  });

  it("[AON-007] reads 3rd as Level 3", () => {
    expect(
      sameHeading(
        heading({ level: "3RD" }),
        heading({ type: "Level", level: "3" }),
      ),
    ).toEqual({ equal: true });
    expect(
      sameHeading(
        heading({ level: "3RD" }),
        heading({ type: "Level", level: "4" }),
      ).equal,
    ).toBe(false);
    expect(
      sameHeading(
        heading({ level: "3RD" }),
        heading({ type: "Item", level: "3" }),
      ).equal,
    ).toBe(false);
  });

  it("[AON-007] notes 2 against 2+", () => {
    const two = heading({ type: "Item", level: "2" });
    const plus = heading({ type: "Item", level: "2+" });
    for (const result of [sameHeading(two, plus), sameHeading(plus, two)]) {
      expect(result.equal).toBe(true);
      expect(result.note).toContain("2+");
    }
    expect(sameHeading(two, heading({ type: "Item", level: "3+" })).equal).toBe(
      false,
    );
  });

  it.each(["Upgrade", "Augmentation", "Crystal"])(
    "[AON-007] notes %s in the book against Item on AoN, not the reverse",
    (type) => {
      const book = heading({ type, level: "3" });
      const aon = heading({ type: "Item", level: "3" });
      expect(sameHeading(book, aon)).toEqual({
        equal: true,
        note: expect.stringContaining("Item") as string,
      });
      expect(sameHeading(aon, book).equal).toBe(false);
    },
  );

  it.each<[string, Partial<Heading>, Partial<Heading>]>([
    ["another name", {}, { name: "Copper Waves" }],
    [
      "Cantrip against Spell",
      { type: "Cantrip", level: "1" },
      { type: "Spell", level: "1" },
    ],
    ["a type on one side", { type: "Feat", level: "1" }, { level: "1" }],
    ["another level", { level: "1" }, { level: "2" }],
    ["a level on one side", { level: "1" }, {}],
    ["a level's sign", { level: "–1" }, { level: "1" }],
    ["a sign before AoN's level", { level: "2" }, { level: "+2" }],
    ["a sign before the book's level", { level: "+2" }, { level: "2" }],
    ["a sign before a level with a plus", { level: "2+" }, { level: "+2" }],
    [
      "to against or",
      { actions: "one-action to three-actions" },
      { actions: "one-action or three-actions" },
    ],
    ["a missing action", { actions: "reaction" }, {}],
    ["an unequal rest", { rest: "(RARE)" }, {}],
  ])("[AON-007] refuses %s", (_name, book, aon) => {
    expect(sameHeading(heading(book), heading(aon))).toEqual({ equal: false });
  });

  it("[AON-005] ignores Background after a background's name", () => {
    const plain = heading();
    const typed = heading({ type: "Background" });
    const named = heading({ name: "Copper Wave Background" });
    for (const [a, b] of [
      [plain, named],
      [named, plain],
      [typed, named],
      [plain, typed],
    ] as const)
      expect(sameHeading(a, b).equal).toBe(true);
    expect(sameHeading(heading({ type: "Feat" }), named).equal).toBe(false);
  });
});

describe("traits", () => {
  it("[AON-007] splits at commas outside brackets", () => {
    expect(splitTraits("damp, tether (rope, chain), Slow")).toEqual([
      "damp",
      "tether (rope, chain)",
      "Slow",
    ]);
    expect(splitTraits("tether (rope [wet], chain), slow")).toEqual([
      "tether (rope [wet], chain)",
      "slow",
    ]);
    expect(splitTraits("  ")).toEqual([]);
  });

  it("[AON-007] ignores order and case", () => {
    expect(
      sameTraits(["DAMP", "tether 30 ft."], ["Tether 30 ft.", "damp"]),
    ).toEqual({ equal: true });
  });

  it("[AON-007] marks a value on one side only", () => {
    const marked = { equal: false, mark: "trait-value" };
    expect(sameTraits(["damp", "tether 30 ft."], ["damp", "tether"])).toEqual(
      marked,
    );
    expect(sameTraits(["tether"], ["tether 30 ft."])).toEqual(marked);
  });

  it.each([
    ["an added trait", ["damp"], ["damp", "slow"]],
    ["a removed trait", ["damp", "slow"], ["damp"]],
    ["a repeated trait", ["damp", "damp"], ["damp"]],
    ["another value", ["tether 30 ft."], ["tether 20 ft."]],
  ])("[AON-007] refuses %s", (_name, book, aon) => {
    expect(sameTraits(book, aon)).toEqual({ equal: false });
  });

  it.each([
    ["a number", "capacity 4, 6, reload 1", "capacity 4, reload 1, 6"],
    [
      "a number, beside a plain trait",
      "capacity 4, 6, damp",
      "capacity 4, damp, 6",
    ],
    [
      "a word",
      "switchable red, blue, tunable salt",
      "switchable red, tunable salt, blue",
    ],
    [
      "two words",
      "switchable red, deep blue, tunable salt",
      "switchable red, tunable salt, deep blue",
    ],
  ])("[AON-007] refuses %s moved to another trait", (_name, book, aon) => {
    expect(sameTraits(splitTraits(book), splitTraits(aon))).toEqual({
      equal: false,
    });
    expect(sameTraits(splitTraits(book), splitTraits(book))).toEqual({
      equal: true,
    });
  });

  it("[AON-007] marks a value on one side only beside another value", () => {
    expect(
      sameTraits(["reload 1", "tether 30 ft."], ["reload 1", "tether"]),
    ).toEqual({ equal: false, mark: "trait-value" });
  });

  it("[AON-007] compares as one string when a value holds commas", () => {
    const whole = ["damp", "switchable A, C, E, or F"];
    expect(
      sameTraits(splitTraits("damp, switchable A, C, E, or F"), whole).equal,
    ).toBe(true);
    expect(sameTraits(["damp", "switchable A, E, C, or F"], whole).equal).toBe(
      false,
    );
    expect(
      sameTraits(
        splitTraits(
          "switchable red, green, or blue, tunable salt, foam, or sand",
        ),
        splitTraits(
          "switchable red, foam, or blue, tunable salt, green, or sand",
        ),
      ).equal,
    ).toBe(false);
  });
});

describe("prices and distances of a shared table", () => {
  it.each([
    ["1,200", "1200 credits"],
    ["+650", "+650 credits"],
    ["–", "—"],
  ])("[AON-012] reads %s and %s as one price", (book, aon) => {
    expect(normalizePrice(book)).toBe(normalizePrice(aon));
  });

  it.each([
    ["12", "13 credits"],
    ["12", "+12 credits"],
    ["12", "12 credits each"],
    ["12", "12 Credits"],
    ["", "credits"],
  ])("[AON-012] keeps the prices %s and %s apart", (book, aon) => {
    expect(normalizePrice(book)).not.toBe(normalizePrice(aon));
  });

  it.each([
    ["15 feet", "15 ft."],
    ["–5 feet", "-5 ft."],
    ["thrown 1,200 feet", "thrown 1200 ft."],
  ])("[AON-012] reads %s and %s as one distance", (book, aon) => {
    expect(normalizeDistance(book)).toBe(normalizeDistance(aon));
  });

  it.each([
    ["15 feet", "16 ft."],
    ["15 feet", "15 ft"],
    ["six feet", "six ft."],
    ["15 feetless", "15 ft.less"],
  ])("[AON-012] keeps the distances %s and %s apart", (book, aon) => {
    expect(normalizeDistance(book)).not.toBe(normalizeDistance(aon));
  });
});
