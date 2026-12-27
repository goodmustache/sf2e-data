// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { SweepBlock } from "../../reserved-sweep/corpus.ts";
import { entryInfo } from "../../reserved-sweep/entries.ts";

let n = 0;
function blk(
  kind: SweepBlock["kind"],
  text: string,
  o: Partial<SweepBlock> = {},
): SweepBlock {
  n += 1;
  return {
    book: "bk",
    id: `b${n}`,
    kind,
    class: "orc",
    entry: "/x/qorvel",
    headings: ["Qorvel"],
    page: "1",
    text,
    ...o,
  };
}
const info = (bs: SweepBlock[], entry = "/x/qorvel") =>
  entryInfo(bs).get(entry)!;

describe("[DATA-032] entryInfo", () => {
  it.each([
    "ZANDRITH FEAT 3+",
    "ZANDRITH ITEM 12",
    "ZANDRITH SPELL 1",
    "ZANDRITH CANTRIP 1",
    "ZANDRITH CREATURE 4",
    "ZANDRITH HAZARD 2",
    "ZANDRITH STARSHIP 3",
    "ZANDRITH VEHICLE 1",
    "ZANDRITH BACKGROUND",
    "ZANDRITH RITUAL 5",
    "ZANDRITH DISEASE 2",
    "ZANDRITH COMPUTER 1",
    "ZANDRITH RESEARCH 2",
    "ZANDRITH ARMOR 1",
    "ZANDRITH WEAPON 1",
    "ZANDRITH DRONE 1",
  ])("[DATA-032] heading suffix %s counts", (h) => {
    expect(info([blk("heading", h)]).counted).toBe(true);
  });
  it("[DATA-032] plain heading does not count", () => {
    expect(info([blk("heading", "Zandrith")]).counted).toBe(false);
  });
  it("[DATA-032] heritage paths count and grant lore", () => {
    for (const entry of ["/a/heritages/vey", "/a/vey-heritages/mora"]) {
      const i = info([blk("rules", "plain", { entry })], entry);
      expect(i.counted).toBe(true);
      expect(i.grantsLore).toBe(true);
    }
  });
  it("[DATA-032] a DEDICATION heading counts its sibling entries", () => {
    const m = entryInfo([
      blk("heading", "QORVEL DEDICATION", { entry: "/a/arch/dedication" }),
      blk("rules", "x", { entry: "/a/arch@1" }),
    ]);
    expect(m.get("/a/arch@1")!.counted).toBe(true);
  });
  it("[DATA-032] trait line counts", () => {
    expect(info([blk("trait-line", "Uncommon")]).counted).toBe(true);
  });
  it('[DATA-032] the trait line "Neighborhood" alone does not count', () => {
    const box = blk("trait-line", "NEIGHBORHOOD");
    expect(info([box]).counted).toBe(false);
    expect(info([box, blk("trait-line", "Uncommon")]).counted).toBe(true);
    expect(info([blk("trait-line", "UNCOMMON NEIGHBORHOOD")]).counted).toBe(
      true,
    );
    expect(info([blk("trait-line", "Neighborhood Watch")]).counted).toBe(true);
  });
  it("[DATA-032] label-led rules and stat blocks count unless class reserved", () => {
    expect(info([blk("rules", "Trigger You fall")]).counted).toBe(true);
    expect(info([blk("stat-block", "Speed 30 feet")]).counted).toBe(true);
    expect(
      info([blk("rules", "Trigger You fall", { class: "reserved" })]).counted,
    ).toBe(false);
    expect(info([blk("rules", "Nothing here")]).counted).toBe(false);
  });
  it("[DATA-032] LANGUAGES headings count and set langs", () => {
    for (const h of ["LANGUAGES", "Additional Languages"]) {
      const i = info([blk("heading", h)]);
      expect(i.counted && i.langs).toBe(true);
    }
  });
  it("[DATA-032] flags: spell, noRules, research, spellList, hack", () => {
    expect(info([blk("heading", "Q SPELL 3")]).spell).toBe(true);
    expect(info([blk("heading", "Q CREATURE 3")]).noRules).toBe(true);
    expect(info([blk("heading", "Q RESEARCH 3+")]).research).toBe(true);
    expect(
      info(
        [blk("rules", "x", { entry: "/a/spell-lists/q" })],
        "/a/spell-lists/q",
      ).spellList,
    ).toBe(true);
    expect(
      info(
        [blk("rules", "x", { entry: "/a/hacking/sample-stat-blocks/q" })],
        "/a/hacking/sample-stat-blocks/q",
      ).hack,
    ).toBe(true);
  });
  it("[DATA-032] grantsLore for BACKGROUND and FEAT headings only", () => {
    expect(info([blk("heading", "Q BACKGROUND")]).grantsLore).toBe(true);
    expect(info([blk("heading", "Q FEAT 1")]).grantsLore).toBe(true);
    expect(info([blk("heading", "Q ITEM 1")]).grantsLore).toBe(false);
  });
});
