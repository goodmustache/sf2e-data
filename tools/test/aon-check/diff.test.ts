// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { wordDiff } from "../../aon-check/diff.ts";

describe("wordDiff", () => {
  it.each([
    ["The moth hums.", "The moth hums.", "The moth hums."],
    [
      "The moth does not hum twice.",
      "The moth does hum twice.",
      "The moth does [-not-] hum twice.",
    ],
    ["Hum twice.", "Hum loudly twice.", "Hum {+loudly+} twice."],
    [
      "Deal 2d6 cold damage.",
      "Deal 3d6 fire damage.",
      "Deal [-2d6 cold-] {+3d6 fire+} damage.",
    ],
    ["A moth.", "", "[-A moth.-]"],
    ["", "A moth.", "{+A moth.+}"],
    ["", "", ""],
  ])("[AON-009] marks the words of %j against %j", (book, aon, diff) => {
    expect(wordDiff(book, aon)).toBe(diff);
  });

  it("[AON-009] keeps the longest common run of words", () => {
    expect(wordDiff("a b c d", "b c d a")).toBe("[-a-] b c d {+a+}");
    expect(wordDiff("b c a", "a b c")).toBe("{+a+} b c [-a-]");
  });
});
