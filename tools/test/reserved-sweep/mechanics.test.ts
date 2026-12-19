// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { SweepBlock } from "../../reserved-sweep/corpus.ts";
import { entryInfo } from "../../reserved-sweep/entries.ts";
import { selectMechanics, sentences } from "../../reserved-sweep/mechanics.ts";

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
const run = (bs: SweepBlock[]) => selectMechanics(bs, entryInfo(bs));
const texts = (bs: SweepBlock[]) => run(bs).map((m) => m.text);
const counted = blk("trait-line", "Uncommon");

describe("[DATA-032] sentences", () => {
  it("[DATA-032] keeps only marker sentences", () => {
    expect(
      sentences(
        "Plain words. You gain +2 here. Roll 2d6 now. Make a DC 5 check. Make a DC 15 check. Nothing again.",
      ),
    ).toBe(
      "You gain +2 here. Roll 2d6 now. Make a DC 5 check. Make a DC 15 check.",
    );
    expect(sentences("Nothing. Zandrith.")).toBe("");
  });
});

describe("[DATA-032] selectMechanics", () => {
  it("[DATA-032] skips class reserved and skip-phrase heading paths", () => {
    expect(
      texts([blk("trait-line", "Zandrith", { class: "reserved" })]),
    ).toEqual([]);
    for (const h of [
      "ORC Notice",
      "Credits",
      "Table of Contents",
      "Example of Play",
      "Sample Character",
      "Available Now",
    ]) {
      expect(
        texts([blk("trait-line", "Zandrith", { headings: ["A", h] })]),
      ).toEqual([]);
    }
  });
  it("[DATA-032] Population is skipped in table, stat block and rules", () => {
    expect(texts([blk("table", "Population 5")])).toEqual([]);
    expect(texts([counted, blk("stat-block", "Speed 5 Population")])).toEqual([
      "Uncommon",
    ]);
    expect(texts([counted, blk("rules", "Trigger Population")])).toEqual([
      "Uncommon",
    ]);
  });
  it("[DATA-032] headings count only in rules entries, title-cased and named", () => {
    expect(run([blk("heading", "ZANDRITH OF VEY")])).toEqual([]);
    const r = run([blk("heading", "ZANDRITH OF VEY FEAT 1")]);
    expect(r[0]!.text).toBe("Zandrith of Vey Feat 1");
    expect(r[0]!.name).toBe(true);
  });
  it("[DATA-032] trait lines, tables and outcomes are whole and folded", () => {
    expect(
      texts([
        blk("trait-line", "Qorvel\u2019s  mark"),
        blk("table", "a | b"),
        blk("outcome", "Success Vey"),
      ]),
    ).toEqual(["Qorvel's mark", "a | b", "Success Vey"]);
  });
  it("[DATA-032] stat blocks only in rules entries; label-led whole; long no-digit text sentence-filtered", () => {
    expect(texts([blk("stat-block", "AC 20 Zandrith")])).toEqual([]);
    expect(texts([counted, blk("stat-block", "AC 20 Zandrith")])).toEqual([
      "Uncommon",
      "AC 20 Zandrith",
    ]);
    const long = `${"word ".repeat(26)}ends. You gain a bonus. Done.`;
    expect(texts([counted, blk("stat-block", long)])).toEqual([
      "Uncommon",
      "You gain a bonus.",
    ]);
  });
  it("[DATA-032] Description-led stat blocks are never mechanics, even glued to a capital word", () => {
    expect(
      texts([counted, blk("stat-block", "Description A Zandrith")]),
    ).toEqual(["Uncommon"]);
    expect(texts([counted, blk("stat-block", "DescriptionZandrith")])).toEqual(
      ["Uncommon", "DescriptionZandrith"].slice(0, 1),
    );
    expect(
      texts([counted, blk("stat-block", "Descriptions of Qorvel")]),
    ).toEqual(["Uncommon", "Descriptions of Qorvel"]);
  });
  it("[DATA-032] forms: short without period is a name, longer is sentence-filtered", () => {
    const r = run([blk("form", "VEY MORA")]);
    expect(r[0]!.name).toBe(true);
    expect(r[0]!.text).toBe("Vey Mora");
    expect(texts([blk("form", "Short sentence ends.")])).toEqual([]);
    expect(
      texts([
        blk(
          "form",
          "You gain a +1 bonus to checks, as long as Qorvel is near you today.",
        ),
      ]),
    ).toHaveLength(1);
  });
  it("[DATA-032] glossary blocks count only as trait definitions", () => {
    const g = { headings: ["Glossary"], entry: "/g" };
    expect(texts([blk("rules", "Qorvel (trait) You gain a bonus", g)])).toEqual(
      ["Qorvel (trait) You gain a bonus"],
    );
    expect(texts([blk("rules", "Qorvel 12, 40, 55", g)])).toEqual([]);
    expect(texts([blk("rules", "Qorvel (trait) 12, 40, 55", g)])).toEqual([]);
    expect(texts([blk("rules", "Qorvel Vey", g)])).toEqual([]);
  });
  it("[DATA-032] a glossary block keeps only the trait definitions, however its entries end", () => {
    const g = { headings: ["Glossary"], entry: "/g" };
    expect(
      texts([
        blk(
          "rules",
          "Qorvel Ward Nickname for parts of Vey Mora. 78-81 zandrith (trait) Creatures with this trait gain a +1 bonus. Wanderer Hall Old meeting place.",
          g,
        ),
      ]),
    ).toEqual(["zandrith (trait) Creatures with this trait gain a +1 bonus."]);
    expect(
      texts([
        blk(
          "rules",
          "Qorvel Hall A district. 12 brisk (trait) An effect with this trait is quick. Vey Mora A place. 40",
          g,
        ),
      ]),
    ).toEqual(["brisk (trait) An effect with this trait is quick."]);
    expect(
      texts([
        blk(
          "rules",
          "Qorvel Hall A district. 12 brisk (trait) An effect is quick. Vey Mora A place. 40 zandrith (trait) Creatures gain a +1 bonus. Wanderer Hall Old place.",
          g,
        ),
      ]),
    ).toEqual([
      "brisk (trait) An effect is quick. zandrith (trait) Creatures gain a +1 bonus.",
    ]);
    expect(
      texts([
        blk(
          "rules",
          "zandrith (trait) wandering aliens from the Qorvel system.",
          g,
        ),
      ]),
    ).toEqual(["zandrith (trait) wandering aliens from the Qorvel system."]);
    expect(
      texts([
        blk(
          "rules",
          "Qorvel Station A place of note. 12 Vey Mora A distant world. 18–21, 40",
          g,
        ),
      ]),
    ).toEqual([]);
    expect(
      texts([
        blk(
          "rules",
          "Qorvel Hall A place. 12 brisk (trait) Pages 18, 20, 40, 55",
          g,
        ),
      ]),
    ).toEqual([]);
    expect(
      texts([blk("errata-item", "Wanderer (trait) You gain a bonus.", g)]),
    ).toEqual(["Wanderer (trait) You gain a bonus."]);
  });
  it("[DATA-032] a trait definition with no sentence end stops at a page reference, the next trait definition or the block end", () => {
    const g = { headings: ["Glossary"], entry: "/g" };
    expect(
      texts([
        blk(
          "rules",
          "zandrith (trait) wandering aliens 78-81 Vey Mora A place. 12 Wanderer Hall Old place.",
          g,
        ),
      ]),
    ).toEqual(["zandrith (trait) wandering aliens"]);
    expect(
      texts([
        blk(
          "rules",
          "Qorvel Hall A district zandrith (trait) wandering aliens Vey Mora Hall brisk (trait) quick things Wanderer Hall",
          g,
        ),
      ]),
    ).toEqual([
      "zandrith (trait) wandering aliens Vey Mora Hall brisk (trait) quick things Wanderer Hall",
    ]);
    expect(
      texts([
        blk(
          "rules",
          "zandrith (trait) wandering aliens 124–125 Vey Mora A place.",
          g,
        ),
      ]),
    ).toEqual(["zandrith (trait) wandering aliens"]);
    expect(
      texts([
        blk(
          "rules",
          "Qorvel Hall A district zandrith (trait) wandering aliens of Vey Mora",
          g,
        ),
      ]),
    ).toEqual(["zandrith (trait) wandering aliens of Vey Mora"]);
  });
  it.each([
    ["the block start", "vey mora (trait) Slow."],
    ["a sentence end", "A place. vey mora (trait) Slow."],
    ["a page number", "Qorvel Hall A place 12, 40 vey mora (trait) Slow."],
    ["a page range", "Qorvel Hall A place 78–81 vey mora (trait) Slow."],
  ])(
    "[DATA-032] a trait name of several lowercase words is kept whole after %s",
    (_n, text) => {
      const g = { headings: ["Glossary"], entry: "/g" };
      expect(texts([blk("rules", text, g)])).toEqual([
        "vey mora (trait) Slow.",
      ]);
    },
  );
  it.each([
    ["capitalized text", "Qorvel Hall a district zandrith (trait) Slow."],
    ["a capitalized last word", "big Zandrith (trait) Slow."],
  ])(
    "[DATA-032] a trait name after %s keeps only its last word",
    (_n, text) => {
      const g = { headings: ["Glossary"], entry: "/g" };
      expect(texts([blk("rules", text, g)])[0]?.toLowerCase()).toBe(
        "zandrith (trait) slow.",
      );
    },
  );
  it("[DATA-032] a trait name with a curly apostrophe is kept whole", () => {
    const g = { headings: ["Glossary"], entry: "/g" };
    expect(
      texts([
        blk("rules", "vey\u2019s reach (trait) Slow.", g),
        blk("rules", "Qorvel Hall vey\u2019s (trait) Slow.", g),
      ]),
    ).toEqual(["vey's reach (trait) Slow.", "vey's (trait) Slow."]);
  });
  it("[DATA-032] a trait definition with no end before the next trait shares no word with it", () => {
    const g = { headings: ["Glossary"], entry: "/g" };
    expect(
      texts([
        blk("rules", "vey mora (trait) slow things brisk (trait) Quick.", g),
      ]),
    ).toEqual(["vey mora (trait) slow things brisk (trait) Quick."]);
  });
  it("[DATA-032] glossary blocks of other kinds, or marked by id, contribute nothing unless trait definitions", () => {
    const g = { headings: ["Glossary"], entry: "/g" };
    expect(
      texts([
        blk("trait-line", "Qorvel", g),
        blk("table", "Qorvel | Vey", g),
        blk("outcome", "Qorvel", g),
      ]),
    ).toEqual([]);
    expect(
      texts([
        blk("trait-line", "Qorvel", { id: "bk/glossary#1", entry: "/g" }),
      ]),
    ).toEqual([]);
    expect(
      texts([
        blk("rules", "Qorvel (trait) You gain a bonus", {
          id: "bk/glossary#2",
          entry: "/g",
        }),
      ]),
    ).toEqual(["Qorvel (trait) You gain a bonus"]);
    expect(
      texts([blk("rules", "Qorvel Vey", { id: "bk/glossary#3", entry: "/g" })]),
    ).toEqual([]);
  });
  it("[DATA-032] rules blocks by entry flag", () => {
    const e = (h: string) => blk("heading", h);
    expect(texts([e("Q SPELL 1"), blk("rules", "Plain Zandrith.")])).toEqual([
      "Q Spell 1",
      "Plain Zandrith.",
    ]);
    expect(texts([e("Q CREATURE 1"), blk("rules", "You gain +2.")])).toEqual([
      "Q Creature 1",
    ]);
    expect(texts([blk("rules", "Plain.")])).toEqual([]);
    const sp = blk("rules", "Zandrith", { entry: "/a/spell-lists/q" });
    expect(texts([sp])).toEqual(["Zandrith"]);
    const hk = (s: string) =>
      blk("rules", "Vey whole", {
        entry: "/a/hacking/sample-stat-blocks/q",
        id: s,
      });
    expect(texts([hk("x#rules-1")])).toEqual([]);
    expect(texts([hk("x#rules-2")])).toEqual(["Vey whole"]);
  });
  it("[DATA-032] label-led rules kept whole, Usage prefix sentence-filtered", () => {
    expect(texts([counted, blk("rules", "Trigger Qorvel acts")])).toEqual([
      "Uncommon",
      "Trigger Qorvel acts",
    ]);
    expect(
      texts([
        counted,
        blk(
          "rules",
          "Usage held in 1 hand; Bulk L Zandrith is here. You gain a bonus.",
        ),
      ]),
    ).toEqual(["Uncommon", "You gain a bonus."]);
  });
  it("[DATA-032] other rules blocks keep marker sentences only", () => {
    expect(
      texts([
        counted,
        blk(
          "rules",
          "Plain. You gain +2 now. Roll 2d6 now. Make a DC 5 check. Nothing.",
        ),
      ]),
    ).toEqual([
      "Uncommon",
      "You gain +2 now. Roll 2d6 now. Make a DC 5 check.",
    ]);
  });
  it("[DATA-032] RESEARCH entries: sidebars, stat blocks, later rules whole; #rules-1 ordinary", () => {
    const h = blk("heading", "Q RESEARCH 1");
    expect(texts([h, blk("sidebar", "Zandrith plain")])).toContain(
      "Zandrith plain",
    );
    expect(texts([h, blk("stat-block", "Zandrith plain")])).toContain(
      "Zandrith plain",
    );
    expect(
      texts([h, blk("rules", "Zandrith plain", { id: "x#rules-2" })]),
    ).toContain("Zandrith plain");
    expect(
      texts([h, blk("rules", "Zandrith plain.", { id: "x#rules-1" })]),
    ).toEqual(["Q Research 1"]);
  });
  it("[DATA-032] sidebars and flavor outside research are not mechanics", () => {
    expect(
      texts([counted, blk("sidebar", "Qorvel"), blk("flavor", "Vey")]),
    ).toEqual(["Uncommon"]);
  });
});
