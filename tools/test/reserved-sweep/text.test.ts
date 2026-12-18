// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  containsWord,
  findWord,
  fold,
  titleCase,
} from "../../reserved-sweep/text.ts";

describe("[DATA-032] text helpers", () => {
  it("[DATA-032] fold turns curly quotes straight and collapses whitespace", () => {
    expect(fold("Qorvel\u2019s  \u201Cgate\u201D\n\u2018x\u2018")).toBe(
      "Qorvel's \"gate\" 'x'",
    );
  });
  it("[DATA-032] titleCase changes only all-caps words", () => {
    expect(titleCase("ZANDRITH OF THE VEY")).toBe("Zandrith of the Vey");
    expect(titleCase("QORVEL-BORN")).toBe("Qorvel-Born");
    expect(titleCase("Vey Mora")).toBe("Vey Mora");
    expect(titleCase("OF THE ZANDRITH")).toBe("Of the Zandrith");
  });
  it("[DATA-032] findWord needs letter and number boundaries", () => {
    expect(findWord("Qorvelian", "Qorvel", 0)).toBe(-1);
    expect(findWord("the Qorvel's", "Qorvel", 0)).toBe(4);
    expect(findWord("\u00E9Qorvel", "Qorvel", 0)).toBe(-1);
    expect(findWord("Qorvel2", "Qorvel", 0)).toBe(-1);
    expect(findWord("Qorvelian Qorvel", "Qorvel", 0)).toBe(10);
    expect(findWord("Qorvel Qorvel", "Qorvel", 1)).toBe(7);
  });
  it("[DATA-032] containsWord", () => {
    expect(containsWord("a Vey Mora b", "Vey Mora")).toBe(true);
    expect(containsWord("Vey Morass", "Vey Mora")).toBe(false);
  });
});
