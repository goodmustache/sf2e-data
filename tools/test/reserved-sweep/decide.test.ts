// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { SweepBlock } from "../../reserved-sweep/corpus.ts";
import { decide } from "../../reserved-sweep/decide.ts";
import type { ReservedTerm } from "../../reserved.ts";

let n = 0;
function blk(
  entry: string,
  kind: SweepBlock["kind"],
  text: string,
): SweepBlock {
  n += 1;
  return {
    book: "bk",
    id: `b${n}`,
    kind,
    class: "orc",
    entry,
    headings: [],
    page: "1",
    text,
  };
}
const feat = (
  entry: string,
  title: string,
  ...rules: string[]
): SweepBlock[] => [
  blk(entry, "heading", `${title} FEAT 1`),
  ...rules.map((r) => blk(entry, "rules", r)),
];
const T = (
  term: string,
  allowAsName: boolean,
  pinned?: string,
): ReservedTerm => ({ term, allowAsName, ...(pinned ? { pinned } : {}) });
const terms = (r: { entries: ReservedTerm[] }): string[] =>
  r.entries.map((e) => `${e.term}=${e.allowAsName}`);

describe("decide", () => {
  it("[DATA-032] an own hit makes a term true and records the first block", () => {
    const b = feat("e1", "WANDERER", "You are trained in Qorvel.");
    const r = decide([T("Qorvel", false)], b);
    expect(terms(r)).toEqual(["Qorvel=true"]);
    expect(r.changes).toEqual([
      { op: "~", term: "Qorvel", from: false, to: true, at: b[1] },
    ]);
  });
  it("[DATA-032] a listed term without a hit becomes false", () => {
    const r = decide(
      [T("Qorvel", true)],
      feat("e1", "WANDERER", "You are trained in Skill."),
    );
    expect(terms(r)).toEqual(["Qorvel=false"]);
    expect(r.changes).toEqual([
      { op: "~", term: "Qorvel", from: true, to: false },
    ]);
  });
  it("[DATA-032] a multi-word term with a true casing twin is true", () => {
    const b = feat(
      "e1",
      "WANDERER",
      "You are trained in Vey Mora.",
      "You gain a bonus on vey mora checks.",
    );
    expect(
      terms(decide([T("Vey Mora", true), T("vey mora", false)], b)),
    ).toEqual(["Vey Mora=true", "vey mora=true"]);
  });
  it("[DATA-032] a listed casing twin of a phrase with an own hit stays as its own true entry", () => {
    const b = feat("e1", "WANDERER", "You are trained in Qorvel Reach.");
    expect(
      terms(decide([T("Qorvel Reach", false), T("Qorvel reach", false)], b)),
    ).toEqual(["Qorvel Reach=true", "Qorvel reach=true"]);
  });
  it("[DATA-032] a pinned false term with an own hit stays false with no change", () => {
    const r = decide(
      [T("Qorvel", false, "hand call")],
      feat("e1", "WANDERER", "You are trained in Qorvel."),
    );
    expect(r.entries).toEqual([T("Qorvel", false, "hand call")]);
    expect(r.changes).toEqual([]);
  });
  it("[DATA-032] a pinned true term absent from the corpus stays, with no change", () => {
    const r = decide(
      [T("Zandrith", true, "hand call")],
      feat("e1", "WANDERER", "You are trained in Skill."),
    );
    expect(r.entries).toEqual([T("Zandrith", true, "hand call")]);
    expect(r.changes).toEqual([]);
  });
  it("[DATA-032] a pinned true bare term makes a phrase containing it redundant", () => {
    const b = feat("e1", "WANDERER", "You are trained in Qorvel Reach.");
    const r = decide(
      [T("Qorvel", true, "hand call"), T("Qorvel Reach", false)],
      b,
    );
    expect(terms(r)).toEqual(["Qorvel=true"]);
    expect(r.changes).toEqual([
      { op: "-", term: "Qorvel Reach", why: "redundant" },
    ]);
  });
  it("[DATA-032] a true phrase whose contained terms are all true is dropped", () => {
    const b = feat(
      "e1",
      "WANDERER",
      "You are trained in Qorvel Reach and Qorvel.",
    );
    const r = decide([T("Qorvel", true), T("Qorvel Reach", true)], b);
    expect(terms(r)).toEqual(["Qorvel=true"]);
  });
  it("[DATA-032] a true phrase with a false contained term is kept", () => {
    const b = feat("e1", "WANDERER", "You are trained in Qorvel Reach.");
    expect(
      terms(decide([T("Qorvel", false), T("Qorvel Reach", true)], b)),
    ).toEqual(["Qorvel=false", "Qorvel Reach=true"]);
  });
  it("[DATA-032] a false phrase holding a false term is dropped, unless a true term covers it", () => {
    const b = feat("e1", "WANDERER", "You are trained in Skill.");
    const r = decide([T("Qorvel", false), T("Qorvel Reach", false)], b);
    expect(terms(r)).toEqual(["Qorvel=false"]);
    const c = feat("e1", "WANDERER", "You are trained in Qorvel Reach.");
    expect(
      terms(
        decide(
          [T("Qorvel", false), T("Reach", true), T("Qorvel Reach", false)],
          c,
        ),
      ),
    ).toContain("Qorvel Reach=true");
  });
  it("[DATA-032] a false phrase whose false term is covered by a true term inside it is kept", () => {
    const b = feat("e1", "WANDERER", "You are trained in Skill.");
    const r = decide(
      [
        T("Qorvel", false),
        T("Vey Qorvel", true, "x"),
        T("Vey Qorvel Reach", false),
      ],
      b,
    );
    expect(terms(r)).toEqual([
      "Qorvel=false",
      "Vey Qorvel=true",
      "Vey Qorvel Reach=false",
    ]);
  });
  it("[DATA-032] adds a derived phrase with evidence", () => {
    const b = feat("e1", "QORVEL REACH", "You are trained in Qorvel Reach.");
    const r = decide([T("Qorvel", false)], b);
    expect(terms(r)).toEqual(["Qorvel=false", "Qorvel Reach=true"]);
    expect(r.changes).toContainEqual({
      op: "+",
      term: "Qorvel Reach",
      value: true,
      at: b[0],
    });
  });
  it("[DATA-032] drops a listed phrase with no hit that a heading derives and that holds another listed term", () => {
    const b = [blk("e1", "heading", "VEY MORA GLIMMER FEAT 1")];
    const r = decide(
      [
        T("Vey", true, "x"),
        T("Vey Mora Glimmer", true),
        T("Vey Mora Glimmer Feat", true),
      ],
      b,
    );
    expect(r.changes).toContainEqual({
      op: "-",
      term: "Vey Mora Glimmer",
      why: "no hit",
    });
  });
  it("[DATA-032] a no-hit single word is never dropped, only made false", () => {
    const r = decide(
      [T("Qorvel", true), T("Zandrith", true)],
      feat("e1", "WANDERER", "You are trained in Skill."),
    );
    expect(terms(r)).toEqual(["Qorvel=false", "Zandrith=false"]);
  });
  it("[DATA-032] a listed phrase without a hit that no heading derives becomes false", () => {
    const r = decide(
      [T("Vey", true), T("Vey Mora", true)],
      feat("e1", "WANDERER", "You are trained in Vey."),
    );
    expect(terms(r)).toEqual(["Vey=true", "Vey Mora=false"]);
    expect(r.changes.some((c) => c.op === "-")).toBe(false);
  });
  const bg = (grants: boolean): SweepBlock[] => [
    blk(
      "e1",
      "heading",
      grants ? "ZANDRITH SCOUT BACKGROUND" : "ZANDRITH SCOUT ITEM 1",
    ),
    blk("e1", "rules", "You are trained in Zandrith Lore."),
  ];
  it("[DATA-032] granted Lore containing a listed term is added true", () => {
    const b = bg(true);
    const r = decide([T("Zandrith", false)], b);
    expect(terms(r)).toContain("Zandrith Lore=true");
    expect(r.changes).toContainEqual({
      op: "+",
      term: "Zandrith Lore",
      value: true,
      at: b[1],
    });
  });
  it("[DATA-032] Lore not granted by its entry is reported with ? and not added", () => {
    const b = bg(false);
    const r = decide([T("Zandrith", false, "x")], b);
    expect(terms(r)).not.toContain("Zandrith Lore=true");
    expect(r.changes).toContainEqual({
      op: "?",
      term: "Zandrith Lore",
      at: b[1],
    });
  });
  it("[DATA-032] unlisted Lore not granted by its entry leaves its unpinned false term false and reports ?", () => {
    const b = bg(false);
    const r = decide([T("Zandrith", false)], b);
    expect(terms(r)).toContain("Zandrith=false");
    expect(r.changes).toContainEqual({
      op: "?",
      term: "Zandrith Lore",
      at: b[1],
    });
    expect(r.changes.some((c) => c.op === "~" && c.term === "Zandrith")).toBe(
      false,
    );
  });
  it("[DATA-032] a pinned multi-word term keeps its own value despite a true casing twin", () => {
    const b = feat(
      "e1",
      "WANDERER",
      "You gain a bonus on vey mora checks. You are trained in Vey Mora Drifter.",
    );
    const r = decide(
      [
        T("Vey Mora", false, "x"),
        T("Vey Mora Drifter", true),
        T("vey mora", true),
      ],
      b,
    );
    expect(terms(r)).toContain("Vey Mora Drifter=true");
    expect(terms(r)).toContain("Vey Mora=false");
    expect(r.changes.some((c) => c.op === "-")).toBe(false);
  });
  it("[DATA-032] other Lore whose term is true is not reported", () => {
    expect(
      decide([T("Zandrith", true, "x")], bg(false)).changes.some(
        (c) => c.op === "?",
      ),
    ).toBe(false);
  });
  const heritage = (...extra: SweepBlock[]): SweepBlock[] => [
    blk("x/heritages/h1", "heading", "VEY MORA DRIFTER"),
    ...extra,
  ];
  it("[DATA-032] an all-caps heritage name adds its title-case and running-text forms", () => {
    const b = heritage();
    const r = decide([T("Vey Mora", false)], b);
    expect(terms(r)).toEqual([
      "Vey Mora=false",
      "Vey Mora Drifter=true",
      "Vey Mora drifter=true",
    ]);
    expect(r.changes).toContainEqual({
      op: "+",
      term: "Vey Mora drifter",
      value: true,
      at: b[0],
    });
  });
  it("[DATA-032] an all-caps heritage name already true adds nothing", () => {
    const r = decide(
      [T("Vey Mora", false), T("Vey Mora Drifter", true)],
      heritage(),
    );
    expect(terms(r)).toEqual(["Vey Mora=false", "Vey Mora Drifter=true"]);
  });
  it("[DATA-032] an all-caps heritage name that appears in running text is left to the corpus", () => {
    const r = decide(
      [T("Vey Mora", false)],
      heritage(
        blk(
          "x/heritages/h1",
          "rules",
          "You are a Vey Mora Drifter and trained.",
        ),
      ),
    );
    expect(terms(r)).not.toContain("Vey Mora drifter=true");
  });
  it("[DATA-032] a listed-true term decided false still yields both heritage forms", () => {
    const r = decide([T("Vey Mora", true)], heritage());
    expect(terms(r)).toEqual([
      "Vey Mora=false",
      "Vey Mora Drifter=true",
      "Vey Mora drifter=true",
    ]);
  });
  it("[DATA-032] a heritage heading equal to a listed term flips nothing", () => {
    const r = decide(
      [T("Vey Mora", false)],
      [blk("x/heritages/h1", "heading", "VEY MORA HERITAGE")],
    );
    expect(terms(r)).not.toContain("Vey Mora=true");
    expect(r.changes.some((c) => c.op === "~")).toBe(false);
  });
  it("[DATA-032] a heritage form equal to a listed term is not added", () => {
    const r = decide(
      [T("Vey Mora", false), T("Vey Mora drifter", false)],
      heritage(),
    );
    expect(r.entries.filter((e) => e.term === "Vey Mora drifter")).toHaveLength(
      1,
    );
    expect(
      r.changes.some((c) => c.op === "+" && c.term === "Vey Mora drifter"),
    ).toBe(false);
  });
  it("[DATA-032] the heritage title form keeps listed-term casing", () => {
    const r = decide(
      [T("McQorvel", false)],
      [blk("x/heritages/h1", "heading", "MCQORVEL DRIFTER")],
    );
    expect(terms(r)).toContain("McQorvel drifter=true");
    expect(terms(r).some((t) => t.startsWith("Mcqorvel"))).toBe(false);
  });
  it("[DATA-032] a derived phrase equal to a listed term in another casing yields both entries true", () => {
    const b = feat("e1", "WANDERER", "You are trained in Qorvel reach.");
    const r = decide([T("Qorvel Reach", false)], b);
    expect(terms(r)).toEqual(["Qorvel Reach=true", "Qorvel reach=true"]);
    expect(r.changes).toContainEqual({
      op: "~",
      term: "Qorvel Reach",
      from: false,
      to: true,
      at: b[1],
    });
  });
});
