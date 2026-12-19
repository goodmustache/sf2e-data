// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { MechBlock } from "../../reserved-sweep/mechanics.ts";
import { derivePhrases } from "../../reserved-sweep/phrases.ts";
import { titleCase } from "../../reserved-sweep/text.ts";

let n = 0;
function mb(text: string, name = false): MechBlock {
  n += 1;
  return {
    block: {
      book: "bk",
      id: `b${n}`,
      kind: name ? "heading" : "rules",
      class: "orc",
      entry: "e",
      headings: [],
      page: "1",
      text,
    },
    text: name ? titleCase(text) : text,
    name,
  } satisfies MechBlock;
}

describe("derivePhrases", () => {
  it('[DATA-032] derives "Qorvel Reach" from heading "QORVEL REACH FEAT 4"', () => {
    expect(
      derivePhrases([mb("QORVEL REACH FEAT 4", true)], ["Qorvel"]),
    ).toEqual(["Qorvel Reach"]);
  });
  it("[DATA-032] removes an action tag and the type suffix after it, but no word of the name", () => {
    expect(
      derivePhrases([mb("QORVEL SPELL [one-action] FEAT 4", true)], ["Qorvel"]),
    ).toEqual(["Qorvel Spell"]);
  });
  it("[DATA-032] restores listed casing in the heading", () => {
    expect(derivePhrases([mb("ABCCORP AGENT", true)], ["AbcCorp"])).toEqual([
      "AbcCorp Agent",
    ]);
  });
  it("[DATA-032] drops phrases over six words, single words and a phrase equal to a listed term", () => {
    const long = mb("Qorvel One Two Three Four Five Six", true);
    expect(
      derivePhrases(
        [long, mb("Qorvel", true), mb("Vey Mora", true)],
        ["Qorvel", "Vey Mora"],
      ),
    ).toEqual([]);
  });
  it("[DATA-032] drops headings with characters outside the phrase pattern", () => {
    expect(derivePhrases([mb("Qorvel Reach (x)", true)], ["Qorvel"])).toEqual(
      [],
    );
  });
  it("[DATA-032] adds the casing found in a rules sentence", () => {
    const out = derivePhrases(
      [
        mb("Qorvel Reach", true),
        mb("You use qorvel reach, or Qorvel reach, and Qorvel Reach."),
      ],
      ["Qorvel"],
    );
    expect(out).toEqual(["Qorvel Reach", "Qorvel reach", "qorvel reach"]);
  });
  it("[DATA-032] adds other casings of a listed multi-word term", () => {
    expect(
      derivePhrases(
        [mb("Hail Vey mora and Vey Mora and VEY MORA.")],
        ["Vey Mora"],
      ),
    ).toEqual(["VEY MORA", "Vey mora"]);
  });
  it("[DATA-032] ignores casings inside longer words", () => {
    expect(
      derivePhrases([mb("xvey mora and vey morass")], ["Vey Mora"]),
    ).toEqual([]);
  });
  it("[DATA-032] keepListed keeps derived phrases that are listed terms", () => {
    const mech = [mb("Qorvel Reach", true)];
    expect(derivePhrases(mech, ["Qorvel", "Qorvel Reach"])).toEqual([]);
    expect(
      derivePhrases(mech, ["Qorvel", "Qorvel Reach"], { keepListed: true }),
    ).toEqual(["Qorvel Reach"]);
  });
});
