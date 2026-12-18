// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { matchTerms } from "../../reserved-sweep/match.ts";
import type { MechBlock } from "../../reserved-sweep/mechanics.ts";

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
    text,
    name,
  } satisfies MechBlock;
}

describe("matchTerms", () => {
  it("[DATA-032] shields a bare hit inside a longer phrase hit", () => {
    const h = matchTerms([mb("Qorvel Reach")], ["Qorvel", "Qorvel Reach"]);
    expect(h.get("Qorvel Reach")).toMatchObject({ own: 1, shielded: 0 });
    expect(h.get("Qorvel")).toMatchObject({ own: 0, shielded: 1 });
  });
  it("[DATA-032] counts an unshielded bare hit elsewhere as own and records the first block", () => {
    const a = mb("Qorvel Reach"),
      b = mb("the Qorvel"),
      c = mb("Qorvel again");
    const h = matchTerms([a, b, c], ["Qorvel", "Qorvel Reach"]);
    expect(h.get("Qorvel")).toMatchObject({ own: 2, shielded: 1 });
    expect(h.get("Qorvel")?.first).toBe(b.block);
    expect(h.get("Qorvel Reach")?.first).toBe(a.block);
  });
  it("[DATA-032] name blocks match case-insensitively, others do not", () => {
    const h = matchTerms(
      [mb("qorvel here"), mb("qorvel here", true)],
      ["Qorvel"],
    );
    expect(h.get("Qorvel")).toMatchObject({ own: 1 });
  });
  it("[DATA-032] requires whole words", () => {
    expect(
      matchTerms([mb("Qorvels and xQorvel")], ["Qorvel"]).get("Qorvel")?.own,
    ).toBe(0);
  });
  it("[DATA-032] matches an apostrophe twin in folded text", () => {
    expect(
      matchTerms([mb("Vey's Gate opens")], ["Vey's Gate"]).get("Vey's Gate")
        ?.own,
    ).toBe(1);
  });
  it("[DATA-032] counts repeated hits in one block", () => {
    expect(
      matchTerms([mb("Zandrith, Zandrith")], ["Zandrith"]).get("Zandrith")?.own,
    ).toBe(2);
  });
});
