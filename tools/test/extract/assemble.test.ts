// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assemble } from "../../extract/assemble.ts";
import type {
  BlockKind,
  BookEntry,
  EntryUnit,
  PageMap,
} from "../../extract/types.ts";

const entry = {
  sha256: "0".repeat(64),
  id: "fixture-manual",
  title: "Fixture Manual",
  kind: "core",
  profile: "tagged",
} as BookEntry;
const pageMap: PageMap = {
  printed: [null, "1", "2", "3", "4"],
  source: "labels",
  mismatches: [],
};
const SECTION = ["Hazard Appendix", "List of Hazards"];

const unit = (
  pdfPage: number,
  role: string,
  text: string,
  extra: Partial<EntryUnit> = {},
): EntryUnit => ({
  pdfPage,
  role,
  structPath: ["Document"],
  text,
  font: "Body",
  size: 10,
  bbox: [0, 0, 1, 1],
  headings: SECTION,
  entryPath: SECTION,
  ...extra,
});
const section = (): EntryUnit =>
  unit(3, "H2", "LIST OF HAZARDS", {
    heading: { level: 2, source: "outline" },
  });
const head = (
  name: string,
  type: string,
  page = 3,
  extra: Partial<EntryUnit> = {},
): EntryUnit =>
  unit(page, "P", `${name.toUpperCase()} ${type} 3`, {
    entry: { name, type, level: "3" },
    entryPath: [...SECTION, name],
    ...extra,
  });
const body = (
  head0: EntryUnit,
  text: string,
  page = 3,
  extra: Partial<EntryUnit> = {},
): EntryUnit =>
  unit(page, "P", text, {
    entry: head0.entry as NonNullable<EntryUnit["entry"]>,
    entryPath: head0.entryPath,
    ...extra,
  });
const ids = (units: EntryUnit[], e = entry, m = pageMap): string[] =>
  assemble(units, e, m).map((b) => b.id);

describe("assemble ids", () => {
  it("[EXTRACT-007] block id is entry + kind ordinal", () => {
    const creature = head("Glowmoth Swarm", "CREATURE");
    const feat = head("Quick Tinker", "FEAT");
    const out = assemble(
      [
        section(),
        creature,
        body(creature, "Stat line one"),
        body(creature, "Stat line two"),
        feat,
        body(feat, "You tinker with a lamp."),
      ],
      entry,
      pageMap,
    );
    const idOf = (kind: BlockKind, n: number, prefix: string) =>
      out.find((b) => b.id === `${prefix}#${kind}-${n}`);
    expect(out.map((b) => b.id)).toEqual([
      "fixture-manual/hazard-appendix/list-of-hazards#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2#stat-block-1",
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2#stat-block-2",
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#rules-1",
    ]);
    expect(
      idOf(
        "stat-block",
        2,
        "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2",
      )?.entry,
    ).toBe("fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2");
  });

  it("[EXTRACT-007] a heading not in the outline gets @p<printed>", () => {
    const styled = unit(3, "P", "LAMP LORE", {
      headings: [...SECTION, "Lamp Lore"],
      entryPath: [...SECTION, "Lamp Lore"],
      heading: { level: 3, source: "styled" },
    });
    expect(ids([section(), styled])).toEqual([
      "fixture-manual/hazard-appendix/list-of-hazards#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/lamp-lore@p2#heading-1",
    ]);
  });

  it("[EXTRACT-007] a same-page clash adds -2 by reading order", () => {
    const a = head("Quick Tinker", "FEAT");
    const b = head("Quick Tinker", "FEAT");
    const out = assemble(
      [a, body(a, "first"), b, body(b, "second")],
      entry,
      pageMap,
    );
    expect(out.map((x) => x.id)).toEqual([
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#rules-1",
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2-2#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2-2#rules-1",
    ]);
    expect(out[3]?.entry).toBe(
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2-2",
    );
  });

  it("[EXTRACT-007] adding a block in one entry renumbers only that entry", () => {
    const a = head("Quick Tinker", "FEAT");
    const b = head("Dim Lamp", "FEAT");
    const before = ids([a, body(a, "one"), b, body(b, "two")]);
    const after = ids([a, body(a, "one"), body(a, "extra"), b, body(b, "two")]);
    const inB = (id: string): boolean => id.includes("/dim-lamp@");
    expect(after.filter(inB)).toEqual(before.filter(inB));
    expect(after.filter((id) => !inB(id))).toEqual([
      ...before.filter((id) => !inB(id)),
      after.filter((id) => !inB(id)).at(-1),
    ]);
  });

  it("[EXTRACT-007] null printed page gives @pdf<n>", () => {
    const a = head("Quick Tinker", "FEAT", 1);
    expect(ids([a])).toEqual([
      "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@pdf1#heading-1",
    ]);
  });

  it("[EXTRACT-007] an unsluggable level and an empty path still give a valid id", () => {
    const odd = unit(3, "P", "???", {
      headings: ["???"],
      entryPath: ["???"],
      heading: { level: 1, source: "outline" },
    });
    const loose = unit(3, "P", "text", { headings: [], entryPath: [] });
    const made = ids([odd, loose]);
    expect(made).toHaveLength(2);
    for (const id of made)
      expect(id).toMatch(/^[a-z0-9][a-z0-9/@.-]*#[a-z-]+-\d+$/);
  });

  it("[EXTRACT-007] textSha is sha256 of text, or of the JSON cells", () => {
    const t = unit(3, "P", "Hello lamp");
    const c = unit(4, "Table", "", { cells: [["a", "b"]] });
    const out = assemble([t, c], entry, pageMap);
    expect(out[0]?.textSha).toBe(
      createHash("sha256").update("Hello lamp").digest("hex"),
    );
    expect(out[1]?.textSha).toBe(
      createHash("sha256")
        .update(JSON.stringify([["a", "b"]]))
        .digest("hex"),
    );
    expect(out[1]?.cells).toEqual([["a", "b"]]);
    expect(out[1]?.text).toBeUndefined();
  });
});

describe("assemble entry ids and labels", () => {
  const merged = (source: "outline" | "struct"): string[] => {
    const path = [...SECTION, "Glowmoth Swarm"];
    const h2 = unit(3, "H2", "GLOWMOTH SWARM", {
      headings: path,
      entryPath: path,
      heading: { level: 3, source },
    });
    const creature = unit(3, "P", "GLOWMOTH SWARM CREATURE 3", {
      headings: path,
      entry: {
        name: "Glowmoth Swarm",
        type: "CREATURE",
        level: "3",
        actions: ["two-actions"],
      },
      entryPath: path,
    });
    const out = assemble(
      [h2, creature, body(creature, "stats")],
      entry,
      pageMap,
    );
    expect(new Set(out.map((b) => b.entry)).size).toBe(1);
    expect(
      out.every((b) => b.entryType === "CREATURE" && b.level === "3"),
    ).toBe(true);
    return out.map((b) => b.id);
  };
  it("[EXTRACT-007] a merged outline H2 and CREATURE entry share one entry id", () => {
    expect(merged("outline")).toEqual([
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm#heading-2",
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm#stat-block-1",
    ]);
  });
  it("[EXTRACT-007] a merged struct H2 and CREATURE entry share one entry id", () => {
    expect(merged("struct")[0]).toBe(
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2#heading-1",
    );
  });

  it.each([
    ["a box nested under the entry", ["Glowmoth Swarm", "Lamp Lore"], {}],
    ["a sidebar box beside the entry", ["Lamp Lore"], { sidebar: "Lamp Lore" }],
  ] as const)(
    "[EXTRACT-007] %s, placed between an H2 and its stat block that runs onto the next page, keeps them one entry",
    (_, levels, extra) => {
      const path = [...SECTION, "Glowmoth Swarm"];
      const boxPath = [...SECTION, ...levels];
      const h2 = unit(3, "H2", "GLOWMOTH SWARM", {
        headings: path,
        entryPath: path,
        heading: { level: 3, source: "struct" },
      });
      const intro = unit(3, "P", "Glowmoths gather near lamps.", {
        headings: path,
        entryPath: path,
      });
      const title = unit(3, "P", "LAMP LORE", {
        headings: boxPath,
        entryPath: boxPath,
        heading: { level: boxPath.length, source: "styled" },
        ...extra,
      });
      const text = unit(3, "P", "Lamps were once lit by hand.", {
        headings: boxPath,
        entryPath: boxPath,
        ...extra,
      });
      const creature = unit(3, "P", "GLOWMOTH SWARM CREATURE 3", {
        headings: path,
        entry: { name: "Glowmoth Swarm", type: "CREATURE", level: "3" },
        entryPath: path,
      });
      const out = assemble(
        [
          h2,
          intro,
          title,
          text,
          creature,
          body(creature, "stats"),
          body(creature, "more stats", 4, { font: "Body-Bold" }),
        ],
        entry,
        pageMap,
      );
      const own = out.filter((b) => b.headings.join("|") === path.join("|"));
      expect(new Set(own.map((b) => b.entry))).toEqual(
        new Set([
          "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2",
        ]),
      );
      expect(out.filter((b) => b.kind === "stat-block")).toHaveLength(2);
    },
  );

  it("[EXTRACT-007] printed labels are lowercased and sanitised in ids only", () => {
    for (const [label, tail] of [
      ["Cover", "cover"],
      ["IFC", "ifc"],
      ["A 1", "a-1"],
      ["xii", "xii"],
      ["!!", "pdf3"],
    ] as const) {
      const map: PageMap = {
        printed: [null, null, label],
        source: "labels",
        mismatches: [],
      };
      const out = assemble([head("Quick Tinker", "FEAT", 3)], entry, map);
      const suffix = tail === "pdf3" ? "@pdf3" : `@p${tail}`;
      expect(out[0]?.entry).toBe(
        `fixture-manual/hazard-appendix/list-of-hazards/quick-tinker${suffix}`,
      );
      expect(out[0]?.entry).toMatch(/^[a-z0-9][a-z0-9/@.-]*$/);
      expect(out[0]?.page).toBe(label);
    }
  });

  it("[EXTRACT-007] a sidebar matching an outline node has no page in its id", () => {
    const title = unit(3, "P", "LAMP SAFETY", {
      headings: [...SECTION, "Lamp Safety"],
      entryPath: [...SECTION, "Lamp Safety"],
      sidebar: "Lamp Safety",
      heading: { level: 3, source: "outline" },
    });
    const text = unit(3, "P", "Keep away.", {
      headings: title.headings,
      entryPath: title.entryPath,
      sidebar: "Lamp Safety",
    });
    expect(ids([title, text])).toEqual([
      "fixture-manual/hazard-appendix/list-of-hazards/lamp-safety#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/lamp-safety#sidebar-1",
    ]);
  });

  it("[EXTRACT-007] two outline headings with one path get -2 by reading order", () => {
    const intro = (page: number): EntryUnit =>
      unit(page, "H2", "INTRODUCTION", {
        headings: ["Part", "Introduction"],
        entryPath: ["Part", "Introduction"],
        heading: { level: 2, source: "outline" },
      });
    const first = intro(3);
    const second = intro(4);
    const out = assemble(
      [
        first,
        unit(3, "P", "one", {
          headings: first.headings,
          entryPath: first.entryPath,
        }),
        second,
        unit(4, "P", "two", {
          headings: second.headings,
          entryPath: second.entryPath,
        }),
      ],
      entry,
      pageMap,
    );
    expect(out.map((b) => b.id)).toEqual([
      "fixture-manual/part/introduction#heading-1",
      "fixture-manual/part/introduction#rules-1",
      "fixture-manual/part/introduction-2#heading-1",
      "fixture-manual/part/introduction-2#rules-1",
    ]);
  });

  it("[EXTRACT-007] traits come from the cells, one per cell, falling back to the text", () => {
    const h = head("Quick Tinker", "FEAT");
    const tl = (extra: Partial<EntryUnit>): EntryUnit =>
      unit(3, "TraitLine", "ignored", {
        entry: h.entry as NonNullable<EntryUnit["entry"]>,
        entryPath: h.entryPath,
        ...extra,
      });
    expect(
      assemble(
        [
          h,
          tl({
            text: "UNCOMMON LIGHT TOOL",
            cells: [["UNCOMMON", " LIGHT TOOL "]],
          }),
        ],
        entry,
        pageMap,
      )[1],
    ).toMatchObject({
      traits: ["UNCOMMON", "LIGHT TOOL"],
      text: "UNCOMMON LIGHT TOOL",
    });
    expect(
      assemble([h, tl({ text: "A  B" })], entry, pageMap)[1]?.traits,
    ).toEqual(["A", "B"]);
  });
});

describe("assemble kinds and fields", () => {
  const cases: [
    string,
    Partial<EntryUnit> & { role: string; text: string },
    BlockKind,
  ][] = [
    [
      "heading",
      { role: "H2", text: "X", heading: { level: 2, source: "outline" } },
      "heading",
    ],
    ["trait line", { role: "TraitLine", text: "UNCOMMON LIGHT" }, "trait-line"],
    ["table", { role: "Table", text: "", cells: [["a"]] }, "table"],
    ["list item", { role: "LI", text: "item" }, "list"],
    ["sidebar", { role: "P", text: "box", sidebar: "Lamp Safety" }, "sidebar"],
    [
      "critical success",
      { role: "P", text: "Critical Success You win" },
      "outcome",
    ],
    ["success", { role: "P", text: "Success You win" }, "outcome"],
    ["failure", { role: "P", text: "Failure You lose" }, "outcome"],
    [
      "critical failure",
      { role: "P", text: "Critical Failure You lose badly" },
      "outcome",
    ],
    ["errata item", { role: "ErrataItem", text: "fix" }, "errata-item"],
    ["faq item", { role: "FaqItem", text: "q\na" }, "faq-item"],
    ["form", { role: "Form", text: "sheet" }, "form"],
    ["map label", { role: "MapLabel", text: "Dock" }, "map-label"],
    ["boilerplate", { role: "Boilerplate", text: "notice" }, "boilerplate"],
    ["flavor", { role: "Flavor", text: "read aloud" }, "flavor"],
    [
      "plain paragraph",
      { role: "P", text: "Successful tinkers are rare" },
      "rules",
    ],
    ["unknown role Div", { role: "Div", text: "x" }, "rules"],
    ["table caption", { role: "Caption", text: "Table 1" }, "rules"],
    [
      "art caption",
      { role: "Caption", text: "Glow Moth", caption: true },
      "caption",
    ],
    [
      "boxed art caption",
      { role: "Caption", text: "3", caption: true, sidebar: "Lamp Safety" },
      "caption",
    ],
    ["unknown role Figure", { role: "Figure", text: "x" }, "rules"],
  ];
  it("[EXTRACT-007] a boxed stat block's body is stat-block, its box text before it sidebar", () => {
    const boxPath = [...SECTION, "Bulwark"];
    const title = unit(3, "P", "BULWARK", {
      headings: boxPath,
      entryPath: boxPath,
      sidebar: "Bulwark",
      heading: { level: 3, source: "sidebar" },
    });
    const intro = unit(3, "P", "A bulky frame.", {
      headings: boxPath,
      entryPath: boxPath,
      sidebar: "Bulwark",
    });
    const sb = head("Bulwark", "STARSHIP", 3, {
      headings: boxPath,
      entryPath: boxPath,
      sidebar: "Bulwark",
    });
    const out = assemble(
      [
        title,
        intro,
        sb,
        body(sb, "Speed 2 zones", 3, { sidebar: "Bulwark" }),
        body(sb, "Success You win", 3, { sidebar: "Bulwark" }),
      ],
      entry,
      pageMap,
    );
    expect(out.map((b) => [b.kind, b.entry])).toEqual([
      ["heading", "fixture-manual/hazard-appendix/list-of-hazards/bulwark@p2"],
      ["sidebar", "fixture-manual/hazard-appendix/list-of-hazards/bulwark@p2"],
      ["heading", "fixture-manual/hazard-appendix/list-of-hazards/bulwark@p2"],
      [
        "stat-block",
        "fixture-manual/hazard-appendix/list-of-hazards/bulwark@p2",
      ],
      ["outcome", "fixture-manual/hazard-appendix/list-of-hazards/bulwark@p2"],
    ]);
    expect(out[3]?.entryType).toBe("STARSHIP");
  });
  it("[EXTRACT-007] a prose paragraph of a stat-block entry is rules, or sidebar in a box; its stat lines stay stat-block", () => {
    const sb = head("Bulwark", "STARSHIP", 3, { sidebar: "Bulwark" });
    const plain = head("Lamp Sled", "VEHICLE");
    const out = assemble(
      [
        plain,
        body(plain, "Price 100 credits"),
        body(plain, "A sled that glows.", 3, { prose: true }),
        body(plain, "Crew 1 pilot"),
        sb,
        body(sb, "Speed 2 zones", 3, { sidebar: "Bulwark" }),
        body(sb, "A bulky frame.", 3, { sidebar: "Bulwark", prose: true }),
      ],
      entry,
      pageMap,
    );
    expect(out.map((b) => b.kind)).toEqual([
      "heading",
      "stat-block",
      "rules",
      "stat-block",
      "heading",
      "stat-block",
      "sidebar",
    ]);
    expect(out[2]?.entryType).toBe("VEHICLE");
  });
  it("[EXTRACT-007] a prose paragraph keeps an outcome or table kind, and a prose run of one entry joins across a page break", () => {
    const h0 = head("Glow Moth", "HAZARD");
    const out = assemble(
      [
        h0,
        body(h0, "Stealth DC 20"),
        body(h0, "A lamp hangs in the dark and does not", 3, { prose: true }),
        body(h0, "move for long.", 4, { prose: true }),
        body(h0, "Success You pass", 4, { prose: true }),
        body(h0, "", 4, { prose: true, cells: [["Wick", "Oil"]] }),
        body(h0, "Reset The lamp relights."),
      ],
      entry,
      pageMap,
    );
    expect(out.map((b) => b.kind)).toEqual([
      "heading",
      "stat-block",
      "rules",
      "outcome",
      "table",
      "stat-block",
    ]);
    expect(out[2]?.pageEnd).toBe(4);
  });
  it("[EXTRACT-007] an empty-path block before the first pathed block is front matter, after it back matter", () => {
    const empty = (page: number, text: string): EntryUnit =>
      unit(page, "P", text, { headings: [], entryPath: [] });
    expect(
      ids(
        [
          empty(1, "Credits"),
          section(),
          unit(3, "P", "Rules."),
          empty(4, "Map"),
          empty(5, "Index"),
        ],
        entry,
        { ...pageMap, printed: [null, "1", "2", "3", "4"] },
      ),
    ).toEqual([
      "fixture-manual/front-matter@pdf1#rules-1",
      "fixture-manual/hazard-appendix/list-of-hazards#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards#rules-1",
      "fixture-manual/back-matter@p3#rules-1",
      "fixture-manual/back-matter@p3#rules-2",
    ]);
  });
  it("[EXTRACT-017] [EXTRACT-019] a form or map label keeps its kind whatever its text, cells or sidebar", () => {
    const units = [
      unit(3, "Form", "Success earns one lamp."),
      unit(3, "Form", "", { cells: [["Wick", "Oil"]] }),
      unit(3, "MapLabel", "Lamp Hall", { sidebar: "Lamp Hall" }),
      unit(3, "MapLabel", "Failure Point"),
    ];
    expect(assemble(units, entry, pageMap).map((b) => b.kind)).toEqual([
      "form",
      "form",
      "map-label",
      "map-label",
    ]);
  });
  for (const [name, spec, kind] of cases) {
    it(`[EXTRACT-007] kind mapping: ${name} is ${kind}`, () => {
      const { role, text, ...rest } = spec;
      expect(
        assemble([unit(3, role, text, rest)], entry, pageMap)[0]?.kind,
      ).toBe(kind);
    });
  }

  it("[EXTRACT-007] a body unit of a stat-block type entry is a stat-block, other types are rules", () => {
    for (const [type, kind] of [
      ["CREATURE", "stat-block"],
      ["HAZARD", "stat-block"],
      ["STARSHIP", "stat-block"],
      ["VEHICLE", "stat-block"],
      ["FEAT", "rules"],
    ] as const) {
      const h = head("Thing", type);
      expect(assemble([h, body(h, "text")], entry, pageMap)[1]?.kind).toBe(
        kind,
      );
    }
  });

  it("[EXTRACT-007] the entry's traits, type, level and actions reach all its blocks", () => {
    const h = head("Quick Tinker", "FEAT", 3, {
      entry: {
        name: "Quick Tinker",
        type: "FEAT",
        level: "2",
        actions: ["one-action"],
      },
    });
    const out = assemble(
      [
        h,
        unit(3, "TraitLine", "UNCOMMON  LIGHT   TOOL", {
          entry: h.entry as NonNullable<EntryUnit["entry"]>,
          entryPath: h.entryPath,
        }),
        body(h, "text"),
      ],
      entry,
      pageMap,
    );
    expect(out.length).toBeGreaterThan(0);
    for (const b of out) {
      expect(b).toMatchObject({
        entryType: "FEAT",
        level: "2",
        actions: ["one-action"],
        traits: ["UNCOMMON", "LIGHT", "TOOL"],
        page: "2",
        pdfPage: 3,
      });
    }
  });

  it("[EXTRACT-007] a class-feature level on a section heading maps to level", () => {
    const f = unit(3, "H3", "BRIGHT TONGUE 19TH", {
      headings: [...SECTION, "Bright Tongue"],
      entryPath: [...SECTION, "Bright Tongue"],
      heading: { level: 3, source: "styled" },
      level: "19",
    });
    const b = unit(3, "P", "text", {
      headings: f.headings,
      entryPath: f.entryPath,
    });
    expect(assemble([f, b], entry, pageMap).map((x) => x.level)).toEqual([
      "19",
      "19",
    ]);
  });

  it("[EXTRACT-007] variants come from item entries only", () => {
    const item = head("Lamp Oil", "ITEM");
    const feat = head("Lamp Oil", "FEAT", 3, {
      entryPath: [...SECTION, "Lamp Oil Feat"],
    });
    const lines = ["Lesser grade 2", "TYPE lesser", "Plain prose line"];
    const out = assemble(
      [
        item,
        ...lines.map((l) => body(item, l)),
        feat,
        body(feat, "Lesser grade 2"),
      ],
      entry,
      pageMap,
    );
    expect(out[0]?.variants).toEqual(["Lesser grade 2", "TYPE lesser"]);
    expect(out.at(-1)?.variants).toBeUndefined();
  });

  it("[EXTRACT-007] needsReview from the unit and the entry heading carry over", () => {
    const h = head("Quick Tinker", "FEAT", 3, {
      entry: {
        name: "Quick Tinker",
        type: "FEAT",
        needsReview: ["stray-bracket"],
      },
      needsReview: ["x"],
    });
    expect(assemble([h], entry, pageMap)[0]?.needsReview).toEqual([
      "x",
      "stray-bracket",
    ]);
  });

  it("[EXTRACT-007] refs list the heading ids on the cited printed pages, none for web kinds", () => {
    const target = unit(4, "H2", "LAMP TABLES", {
      headings: ["Hazard Appendix", "Lamp Tables"],
      entryPath: ["Hazard Appendix", "Lamp Tables"],
      heading: { level: 2, source: "outline" },
    });
    const other = unit(5, "H2", "BEACONS", {
      headings: ["Hazard Appendix", "Beacons"],
      entryPath: ["Hazard Appendix", "Beacons"],
      heading: { level: 2, source: "outline" },
    });
    const para = unit(3, "P", "Learn more (see page 3) or page 99.");
    const out = assemble([para, target, other], entry, pageMap);
    expect(out[0]?.refs).toEqual([
      "fixture-manual/hazard-appendix/lamp-tables",
    ]);
    expect(out[1]?.refs).toBeUndefined();
    const range = assemble(
      [unit(3, "P", "See pages 3–4."), target, other],
      entry,
      pageMap,
    )[0]?.refs;
    expect(range).toEqual([
      "fixture-manual/hazard-appendix/lamp-tables",
      "fixture-manual/hazard-appendix/beacons",
    ]);
    const web = { ...entry, kind: "errata" } as BookEntry;
    const webMap: PageMap = {
      printed: [null, null, null, null, null],
      source: "none",
      mismatches: [],
    };
    expect(assemble([para, target], web, webMap)[0]?.refs).toBeUndefined();
  });

  it("[EXTRACT-007] a sidebar block takes its sidebar title as the last heading and a page-suffixed id", () => {
    const title = unit(3, "P", "LAMP SAFETY", {
      headings: [...SECTION, "Lamp Safety"],
      entryPath: [...SECTION, "Lamp Safety"],
      sidebar: "Lamp Safety",
      heading: { level: 3, source: "sidebar" },
    });
    const text = unit(3, "P", "Keep away from rope.", {
      headings: title.headings,
      entryPath: title.entryPath,
      sidebar: "Lamp Safety",
    });
    const out = assemble([title, text], entry, pageMap);
    expect(out.map((b) => b.id)).toEqual([
      "fixture-manual/hazard-appendix/list-of-hazards/lamp-safety@p2#heading-1",
      "fixture-manual/hazard-appendix/list-of-hazards/lamp-safety@p2#sidebar-1",
    ]);
  });
});

describe("assemble heading actions", () => {
  it("[EXTRACT-030] a path-level heading carries the glyph tokens printed in it as actions", () => {
    const blocks = assemble(
      [
        unit(3, "P", "LIGHT LAMP [one-action]", {
          heading: { level: 3, source: "styled" },
          actions: ["one-action"],
          entryPath: [...SECTION, "Light Lamp"],
        }),
      ],
      entry,
      pageMap,
    );
    expect(blocks[0]?.actions).toEqual(["one-action"]);
    expect(blocks[0]?.headings.at(-1)).toBe("Light Lamp");
  });
});

describe("assemble variants", () => {
  it("[EXTRACT-021] an item's printed grade lines are its variants, whatever its type", () => {
    for (const type of ["ITEM", "UPGRADE", "AUGMENTATION", "CRYSTAL"]) {
      const lamp = head("Lamp Cell", type);
      const blocks = assemble(
        [
          lamp,
          body(lamp, "Usage held in 1 hand"),
          body(lamp, "Type tactical; Level 5; Price 100 credits"),
          body(lamp, "It glows."),
          body(lamp, "Type advanced; Level 9; Price 900 credits"),
        ],
        entry,
        pageMap,
      );
      expect(blocks.at(-1)?.variants, type).toEqual([
        "Type tactical; Level 5; Price 100 credits",
        "Type advanced; Level 9; Price 900 credits",
      ]);
    }
  });

  it("[EXTRACT-021] a line that only begins with the word Type is not a variant", () => {
    const lamp = head("Lamp Cell", "ITEM");
    const blocks = assemble(
      [lamp, body(lamp, "Type of lamp is up to you.")],
      entry,
      pageMap,
    );
    expect(blocks.at(-1)?.variants).toBeUndefined();
  });
});

describe("assemble page-break joins", () => {
  const feat = (): EntryUnit => head("Quick Tinker", "FEAT");
  const sha = (s: string): string =>
    createHash("sha256").update(s).digest("hex");
  const START = "You tinker with the brass lamp until it lights the";
  const fields = (h: EntryUnit) => ({
    entry: h.entry as NonNullable<EntryUnit["entry"]>,
    entryPath: h.entryPath,
  });

  it("[EXTRACT-009] a rules block ending mid-sentence joins the first body block of its path on the next page", () => {
    const h = feat();
    const out = assemble(
      [
        h,
        body(h, START, 3, { bbox: [1, 2, 3, 4] }),
        body(h, "room until it dims.", 4),
        body(h, "then it dims.", 4),
      ],
      entry,
      pageMap,
    );
    const joined = `${START} room until it dims.`;
    expect(out.map((b) => [b.id, b.text, b.pdfPage, b.pageEnd])).toEqual([
      [
        "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#heading-1",
        "QUICK TINKER FEAT 3",
        3,
        undefined,
      ],
      [
        "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#rules-1",
        joined,
        3,
        4,
      ],
      [
        "fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#rules-2",
        "then it dims.",
        4,
        undefined,
      ],
    ]);
    expect(out[1]?.page).toBe("2");
    expect(out[1]?.bbox).toEqual([1, 2, 3, 4]);
    expect(out[1]?.textSha).toBe(sha(joined));
  });

  it("[EXTRACT-009] a paragraph broken over three pages is one block", () => {
    const h = feat();
    const out = assemble(
      [
        h,
        body(h, START),
        body(h, "room and the hall and the stairs and the", 4),
        body(h, "cellar.", 5),
      ],
      entry,
      pageMap,
    );
    expect(out.map((b) => [b.text, b.pageEnd])).toEqual([
      ["QUICK TINKER FEAT 3", undefined],
      [`${START} room and the hall and the stairs and the cellar.`, 5],
    ]);
  });

  it("[EXTRACT-009] a hyphen or dash at the break keeps no space, as at a line end", () => {
    for (const end of ["-", "–", "—"]) {
      const h = feat();
      const out = assemble(
        [h, body(h, `${START} self${end}`), body(h, "winding lamp.", 4)],
        entry,
        pageMap,
      );
      expect(out[1]?.text).toBe(`${START} self${end}winding lamp.`);
    }
  });

  it("[EXTRACT-009] a sidebar block joins its continuation like a rules block", () => {
    const side = {
      sidebar: "Lamp Safety",
      entryPath: [...SECTION, "Lamp Safety"],
    };
    const out = assemble(
      [unit(3, "P", START, side), unit(4, "P", "water and dust.", side)],
      entry,
      pageMap,
    );
    expect(out.map((b) => [b.kind, b.text, b.pageEnd])).toEqual([
      ["sidebar", `${START} water and dust.`, 4],
    ]);
  });

  it("[EXTRACT-009] an outcome joins the rules block that continues it", () => {
    const h = feat();
    const out = assemble(
      [h, body(h, `Success ${START}`), body(h, "room.", 4)],
      entry,
      pageMap,
    );
    expect(out.map((b) => [b.kind, b.text, b.pageEnd])).toEqual([
      ["heading", "QUICK TINKER FEAT 3", undefined],
      ["outcome", `Success ${START} room.`, 4],
    ]);
  });

  it("[EXTRACT-009] blocks of other paths between the two halves do not stop the join", () => {
    const h = feat();
    const side = unit(3, "P", "A boxed note.", {
      sidebar: "Lamp Safety",
      entryPath: [...SECTION, "Lamp Safety"],
    });
    const out = assemble(
      [h, body(h, START), side, body(h, "room.", 4)],
      entry,
      pageMap,
    );
    expect(
      out.filter((b) => b.kind === "rules").map((b) => [b.text, b.pageEnd]),
    ).toEqual([[`${START} room.`, 4]]);
  });

  it("[EXTRACT-009] an art caption between the two halves, on either page, does not stop the join", () => {
    for (const page of [3, 4]) {
      const h = feat();
      const caption = unit(page, "Caption", "GLOW MOTH", {
        size: 12,
        ...fields(h),
      });
      const out = assemble(
        [h, body(h, START), caption, body(h, "room.", 4)],
        entry,
        pageMap,
      );
      expect(out.map((b) => [b.kind, b.text, b.pageEnd])).toEqual([
        ["heading", "QUICK TINKER FEAT 3", undefined],
        ["rules", `${START} room.`, 4],
        ["rules", "GLOW MOTH", undefined],
      ]);
    }
  });

  it("[EXTRACT-009] short name labels on art, on either page, do not stop the join and stay their own blocks", () => {
    for (const page of [3, 4]) {
      const h = feat();
      const labels = ["Glow Moth", "Dim Wick", "7"].map((t) =>
        body(h, t, page),
      );
      const out = assemble(
        [h, body(h, START), ...labels, body(h, "room.", 4)],
        entry,
        pageMap,
      );
      expect(out.map((b) => [b.text, b.pageEnd])).toEqual([
        ["QUICK TINKER FEAT 3", undefined],
        [`${START} room.`, 4],
        ["Glow Moth", undefined],
        ["Dim Wick", undefined],
        ["7", undefined],
      ]);
    }
  });

  it("[EXTRACT-009] a short line ending in punctuation, or of four or more words, is body text that stops the join", () => {
    for (const next of ["Glow moth.", "Glow Moth And Dim Wick"]) {
      const h = feat();
      expect(
        assemble(
          [h, body(h, `${START} lamp`), body(h, next, 4), body(h, "room.", 4)],
          entry,
          pageMap,
        ),
      ).toHaveLength(4);
    }
  });

  it("[EXTRACT-009] a paragraph of seven words is long enough to be broken, one of six is not", () => {
    for (const [prev, blocks] of [
      ["You tinker with the lamp until the", 2],
      ["You tinker with the lamp until", 3],
    ] as const) {
      const h = feat();
      expect(
        assemble([h, body(h, prev), body(h, "room dims.", 4)], entry, pageMap),
      ).toHaveLength(blocks);
    }
  });

  it("[EXTRACT-009] a stat-block block joins its continuation on the next page, whatever its length and ending", () => {
    for (const [prev, next] of [
      [`Lamp Glow ${START}`, "room."],
      ["Lamp Glow (light)", "Will DC 20."],
      ["Lamp Glow The lamp glows.", "The room dims."],
    ] as const) {
      const h = head("Glowmoth Swarm", "CREATURE");
      const out = assemble(
        [
          h,
          body(h, prev, 3, { font: "Body-Bold" }),
          body(h, next, 4),
          body(h, "Dim Wick the lamp dims.", 4),
        ],
        entry,
        pageMap,
      );
      expect(out.map((b) => [b.kind, b.text, b.pageEnd])).toEqual([
        ["heading", "GLOWMOTH SWARM CREATURE 3", undefined],
        ["stat-block", `${prev} ${next}`, 4],
        ["stat-block", "Dim Wick the lamp dims.", undefined],
      ]);
    }
  });

  it("[EXTRACT-009] a stat-block block two pages on is not a continuation", () => {
    const h = head("Glowmoth Swarm", "CREATURE");
    expect(
      assemble([h, body(h, START), body(h, "room.", 5)], entry, pageMap),
    ).toHaveLength(3);
  });

  it("[EXTRACT-009] prose after a stat block does not continue it", () => {
    const h = head("Glowmoth Swarm", "CREATURE");
    const out = assemble(
      [h, body(h, START), body(h, "room.", 4, { prose: true })],
      entry,
      pageMap,
    );
    expect(out.map((b) => b.kind)).toEqual(["heading", "stat-block", "rules"]);
  });

  it("[EXTRACT-009] a rules block takes a stat-block block that continues its sentence", () => {
    const h = head("Glowmoth Swarm", "CREATURE");
    const kinds = (prev: string, font: string) =>
      assemble(
        [h, body(h, prev, 3, { prose: true }), body(h, "room.", 4, { font })],
        entry,
        pageMap,
      ).map((b) => [b.kind, b.text]);
    const heading = ["heading", "GLOWMOTH SWARM CREATURE 3"];
    expect(kinds(START, "Body")).toEqual([
      heading,
      ["rules", `${START} room.`],
    ]);
    expect(kinds(`${START} hall.`, "Body")).toEqual([
      heading,
      ["rules", `${START} hall.`],
      ["stat-block", "room."],
    ]);
    expect(kinds(START, "Body-Bold")).toEqual([
      heading,
      ["rules", START],
      ["stat-block", "room."],
    ]);
  });

  it("[EXTRACT-009] an outcome or a sidebar block does not take a stat-block block", () => {
    const h = head("Glowmoth Swarm", "CREATURE");
    for (const prev of [
      body(h, `Success ${START}`, 3, { prose: true }),
      body(h, START, 3, { prose: true, sidebar: "Lamp Safety" }),
    ])
      expect(
        assemble([h, prev, body(h, "room.", 4)], entry, pageMap),
      ).toHaveLength(3);
  });

  const joins: [string, string, string][] = [
    ["a lowercase word", START, "room."],
    [
      "a number",
      "You tinker with the brass lamp and it deals",
      "2d6 fire damage.",
    ],
    [
      "an opening bracket",
      "You tinker with the brass lamp for one round",
      "(two on a critical failure).",
    ],
    ["a capital after a function word", START, "Lamp Room of the tower."],
    [
      "a capital after a comma",
      "You tinker with the brass lamp and the copper bell,",
      "Lamp Room bells too.",
    ],
    [
      "a capital after a possessive",
      "You attempt a check against the brass lamp's",
      "Will DC.",
    ],
  ];
  for (const [name, prev, next] of joins) {
    it(`[EXTRACT-009] the continuation may start with ${name}`, () => {
      const h = feat();
      const out = assemble(
        [h, body(h, prev), body(h, next, 4)],
        entry,
        pageMap,
      );
      expect(out.map((b) => b.text)).toEqual([
        "QUICK TINKER FEAT 3",
        `${prev} ${next}`,
      ]);
    });
  }

  const noJoin: [string, (h: EntryUnit) => EntryUnit[]][] = [
    [
      "the first block ends a sentence",
      (h) => [body(h, `${START} room.`), body(h, "lamp glows.", 4)],
    ],
    [
      "the first block ends with a colon",
      (h) => [body(h, `${START} following:`), body(h, "lamp glows.", 4)],
    ],
    [
      "the sentence ends inside a closing quote",
      (h) => [body(h, `${START} "room."`), body(h, "lamp glows.", 4)],
    ],
    [
      "the sentence ends inside a closing parenthesis",
      (h) => [body(h, `${START} (room.)`), body(h, "lamp glows.", 4)],
    ],
    [
      "the first block is a short caption",
      (h) => [body(h, "Brass Lamp Room"), body(h, "lamp glows.", 4)],
    ],
    [
      "the next block is two pages on",
      (h) => [body(h, START), body(h, "lamp glows.", 5)],
    ],
    [
      "the next block is not the first body block of the path on its page",
      (h) => [
        body(h, START),
        unit(4, "Table", "", { cells: [["a"]], ...fields(h) }),
        body(h, "lamp glows.", 4),
      ],
    ],
    [
      "the first block is not the last of its path",
      (h) => [
        body(h, START),
        unit(3, "Table", "", { cells: [["a"]], ...fields(h) }),
        body(h, "lamp glows.", 4),
      ],
    ],
    [
      "the next block starts with a capital after a content word",
      (h) => [body(h, `${START} lamp`), body(h, "Lamp glows.", 4)],
    ],
    [
      "the next block is a title after a function word",
      (h) => [body(h, START), body(h, "Lamps and Bells", 4)],
    ],
    [
      "the next block starts with an all-caps word",
      (h) => [body(h, START), body(h, "LAMPLIGHTER The lamp glows.", 4)],
    ],
    [
      "the next block starts with a level band",
      (h) => [body(h, START), body(h, "1ST LEVEL", 4)],
    ],
    [
      "the next block starts with a bullet",
      (h) => [body(h, START), body(h, "• lamp glows.", 4)],
    ],
    [
      "the next block opens in a bold font",
      (h) => [
        body(h, START),
        body(h, "lamp glows.", 4, { font: "ABCDEF+Body-Bold" }),
      ],
    ],
    [
      "the next block is a list item",
      (h) => [body(h, START), unit(4, "LI", "lamp glows.", fields(h))],
    ],
    [
      "both blocks are list items",
      (h) => [
        unit(3, "LI", START, fields(h)),
        unit(4, "LI", "lamp glows.", fields(h)),
      ],
    ],
    [
      "the next block is an outcome",
      (h) => [body(h, START), body(h, "Success lamp glows.", 4)],
    ],
    [
      "the next block is in another path",
      (h) => [body(h, START), unit(4, "P", "lamp glows.")],
    ],
  ];
  for (const [name, build] of noJoin) {
    it(`[EXTRACT-009] no join when ${name}`, () => {
      const h = feat();
      const units = [h, ...build(h)];
      expect(assemble(units, entry, pageMap)).toHaveLength(units.length);
    });
  }

  it("[EXTRACT-009] a bold continuation never joins a sidebar or an outcome block", () => {
    const h = feat();
    const side = {
      sidebar: "Lamp Safety",
      entryPath: [...SECTION, "Lamp Safety"],
    };
    const font = "Body-Bold";
    const texts = (...units: EntryUnit[]): [string, string][] =>
      assemble(units, entry, pageMap).map((b) => [b.kind, b.text ?? ""]);
    expect(
      texts(
        unit(3, "P", START, side),
        unit(4, "P", "water and dust.", { ...side, font }),
      ),
    ).toEqual([
      ["sidebar", START],
      ["sidebar", "water and dust."],
    ]);
    expect(
      texts(h, body(h, `Success ${START}`), body(h, "room.", 4, { font })),
    ).toEqual([
      ["heading", "QUICK TINKER FEAT 3"],
      ["outcome", `Success ${START}`],
      ["rules", "room."],
    ]);
  });

  it("[EXTRACT-009] a stat-block block that opens in a bold font is a new stat line, not a continuation", () => {
    const h = head("Glowmoth Swarm", "CREATURE");
    expect(
      assemble(
        [h, body(h, START), body(h, "room.", 4, { font: "Body-Bold" })],
        entry,
        pageMap,
      ),
    ).toHaveLength(3);
  });

  const ends = (units: EntryUnit[]) =>
    assemble(units, entry, pageMap).map((b) => [b.kind, b.text, b.pageEnd]);
  const box = {
    sidebar: "Lamp Safety",
    entryPath: [...SECTION, "Lamp Safety"],
  };
  const otherBox = {
    sidebar: "Bell Care",
    entryPath: [...SECTION, "Bell Care"],
  };

  it("[EXTRACT-009] the text of a pictured page neither ends nor starts a broken paragraph and stays its own block", () => {
    for (const page of [3, 4]) {
      const h = feat();
      const picture = unit(page, "Figure", "a filled sheet with many boxes.", {
        ...fields(h),
      });
      expect(ends([h, body(h, START), picture, body(h, "room.", 4)])).toEqual([
        ["heading", "QUICK TINKER FEAT 3", undefined],
        ["rules", `${START} room.`, 4],
        ["rules", "a filled sheet with many boxes.", undefined],
      ]);
    }
  });

  describe("over pages with no main-flow text", () => {
    it("[EXTRACT-048] a paragraph goes on after pages that hold only boxes, captions, labels and pictured pages", () => {
      const h = feat();
      const out = ends([
        h,
        body(h, START),
        unit(4, "P", "A boxed note about the lamp.", box),
        unit(4, "Table", "", { cells: [["a"]], ...box }),
        unit(4, "Caption", "A GLOW MOTH AT REST BY DAY"),
        unit(4, "P", "The seventh moth of the row.", { caption: true }),
        unit(4, "P", "Glow Moth"),
        unit(4, "Figure", "a filled sheet with many boxes."),
        body(h, "room.", 5),
      ]);
      expect(out).toHaveLength(8);
      expect(out[1]).toEqual(["rules", `${START} room.`, 5]);
    });

    const blocking: [string, (h: EntryUnit) => EntryUnit[]][] = [
      ["a paragraph", () => [unit(4, "P", "The bell rings at dusk.")]],
      [
        "a heading",
        () => [
          unit(4, "H2", "BELLS", {
            heading: { level: 2, source: "outline" },
            entryPath: ["Hazard Appendix", "Bells"],
          }),
        ],
      ],
      ["a table", () => [unit(4, "Table", "", { cells: [["a"]] })]],
    ];
    for (const [name, between] of blocking) {
      it(`[EXTRACT-048] ${name} outside a box on the page between stops the join`, () => {
        const h = feat();
        const units = [
          h,
          body(h, START),
          unit(4, "P", "A boxed note.", box),
          ...between(h),
          body(h, "room.", 5),
        ];
        expect(assemble(units, entry, pageMap)).toHaveLength(units.length);
      });
    }

    it("[EXTRACT-048] a table that runs onto the page between stops the join", () => {
      const h = feat();
      const units = [
        unit(3, "Table", "", { cells: [["a"]], pageEnd: 4 }),
        h,
        body(h, START),
        unit(4, "P", "A boxed note.", box),
        body(h, "room.", 5),
      ];
      expect(assemble(units, entry, pageMap)).toHaveLength(units.length);
    });

    it("[EXTRACT-048] text that runs onto the next page is not joined to a block on that page", () => {
      const units = [
        unit(3, "P", START, { pageEnd: 4 }),
        unit(4, "P", "room."),
      ];
      expect(assemble(units, entry, pageMap)).toHaveLength(units.length);
    });

    it("[EXTRACT-048] a stat line never skips a page", () => {
      const h = head("Glowmoth Swarm", "CREATURE");
      const units = [
        h,
        body(h, START),
        unit(4, "P", "A boxed note.", box),
        body(h, "room.", 5),
      ];
      expect(assemble(units, entry, pageMap)).toHaveLength(units.length);
    });
  });

  describe("at a column inside a box", () => {
    const left = { bbox: [80, 75, 283, 156] as EntryUnit["bbox"] };
    const right = { bbox: [301, 663, 506, 684] as EntryUnit["bbox"] };

    it("[EXTRACT-048] a boxed sentence goes on at the top of the next column of its page", () => {
      const out = assemble(
        [
          unit(3, "P", START, { ...box, ...left }),
          unit(3, "P", "water and dust.", { ...box, ...right }),
        ],
        entry,
        pageMap,
      );
      expect(out.map((b) => [b.kind, b.text, b.pageEnd, b.bbox])).toEqual([
        ["sidebar", `${START} water and dust.`, undefined, left.bbox],
      ]);
    });

    it("[EXTRACT-048] a boxed sentence broken at a page and then at a column is one block", () => {
      expect(
        ends([
          unit(3, "P", START, { ...box, ...right }),
          unit(4, "P", "room and the hall and the", { ...box, ...left }),
          unit(4, "P", "cellar.", { ...box, ...right }),
        ]),
      ).toEqual([["sidebar", `${START} room and the hall and the cellar.`, 4]]);
    });

    const apart: [string, EntryUnit[]][] = [
      [
        "both blocks are in one column",
        [
          unit(3, "P", START, { ...box, bbox: [80, 200, 283, 260] }),
          unit(3, "P", "water and dust.", { ...box, ...left }),
        ],
      ],
      [
        "the second block starts below the first",
        [
          unit(3, "P", START, { ...box, bbox: [80, 300, 283, 360] }),
          unit(3, "P", "water.", { ...box, bbox: [301, 200, 506, 260] }),
        ],
      ],
      [
        "the second block is higher up in a column to the left",
        [
          unit(3, "P", START, { ...box, bbox: [301, 75, 506, 156] }),
          unit(3, "P", "water.", { ...box, bbox: [80, 663, 283, 684] }),
        ],
      ],
      [
        "the first block ends a sentence",
        [
          unit(3, "P", `${START} room.`, { ...box, ...left }),
          unit(3, "P", "water and dust.", { ...box, ...right }),
        ],
      ],
      [
        "the second block opens in a bold font",
        [
          unit(3, "P", START, { ...box, ...left }),
          unit(3, "P", "water.", { ...box, ...right, font: "Body-Bold" }),
        ],
      ],
      [
        "the second block is in another box",
        [
          unit(3, "P", START, { ...box, ...left }),
          unit(3, "P", "water and dust.", { ...otherBox, ...right }),
        ],
      ],
      [
        "the second block is a list item",
        [
          unit(3, "P", START, { ...box, ...left }),
          unit(3, "LI", "water and dust.", { ...box, ...right }),
        ],
      ],
      [
        "the blocks are in the main flow",
        [unit(3, "P", START, left), unit(3, "P", "water and dust.", right)],
      ],
    ];
    for (const [name, units] of apart) {
      it(`[EXTRACT-048] no column join when ${name}`, () => {
        expect(assemble(units, entry, pageMap)).toHaveLength(units.length);
      });
    }
  });

  describe("from a box to the next page", () => {
    const main = (text: string, page: number, extra = {}) =>
      unit(page, "P", text, extra);

    it("[EXTRACT-048] a box unfinished at the page's end goes on in the first main-flow text of the next page", () => {
      const out = assemble(
        [
          main("The bell rings at dusk.", 3),
          unit(3, "P", START, box),
          main("water and dust.", 4),
          main("The bell rings at dawn.", 4),
        ],
        entry,
        pageMap,
      );
      expect(out.map((b) => [b.id, b.text, b.pageEnd])).toEqual([
        [
          "fixture-manual/hazard-appendix/list-of-hazards@p2#rules-1",
          "The bell rings at dusk.",
          undefined,
        ],
        [
          "fixture-manual/hazard-appendix/list-of-hazards/lamp-safety@p2#sidebar-1",
          `${START} water and dust.`,
          4,
        ],
        [
          "fixture-manual/hazard-appendix/list-of-hazards@p2#rules-2",
          "The bell rings at dawn.",
          undefined,
        ],
      ]);
    });

    it("[EXTRACT-048] another box, a caption, a label and a pictured page at the head of the next page are skipped", () => {
      const out = ends([
        main("The bell rings at dusk.", 3),
        unit(3, "Figure", "a filled sheet with many boxes"),
        unit(3, "P", START, box),
        unit(4, "P", "A note about the bell.", otherBox),
        unit(4, "Caption", "A GLOW MOTH AT REST BY DAY"),
        main("Glow Moth", 4),
        unit(4, "Figure", "a filled sheet with many boxes"),
        main("water and dust.", 4),
      ]);
      expect(out).toHaveLength(7);
      expect(out[2]).toEqual(["sidebar", `${START} water and dust.`, 4]);
    });

    it("[EXTRACT-048] an unfinished main flow takes its own continuation, not the box", () => {
      expect(
        ends([
          main("The bell rings when the watch takes the", 3),
          unit(3, "P", START, box),
          main("tower.", 4),
        ]),
      ).toEqual([
        ["rules", "The bell rings when the watch takes the tower.", 4],
        ["sidebar", START, undefined],
      ]);
    });

    it("[EXTRACT-048] only the first main-flow text is joined to the box, even when it is unfinished too", () => {
      expect(
        ends([
          main("The bell rings at dusk.", 3),
          unit(3, "P", START, box),
          main("water and dust and the", 4),
          main("cellar.", 4),
        ]),
      ).toEqual([
        ["rules", "The bell rings at dusk.", undefined],
        ["sidebar", `${START} water and dust and the`, 4],
        ["rules", "cellar.", undefined],
      ]);
    });

    const bell = "The bell rings at dusk.";
    const apart: [string, EntryUnit[]][] = [
      [
        "the main flow is unfinished under another heading",
        [
          main("The bell rings when the watch takes the", 3, {
            entryPath: ["Hazard Appendix", "Bells"],
          }),
          unit(3, "P", START, box),
          main("water and dust.", 4),
        ],
      ],
      [
        "the main flow ends with a heading, even one that ends a sentence",
        [
          main(bell, 3),
          { ...section(), text: "WHO RINGS THE BELL?" },
          unit(3, "P", START, box),
          main("water and dust.", 4),
        ],
      ],
      [
        "the main flow ends with a table, even one that ends a sentence",
        [
          main(bell, 3),
          unit(3, "Table", bell, { cells: [["a"]] }),
          unit(3, "P", START, box),
          main("water and dust.", 4),
        ],
      ],
      [
        "the box ends a sentence",
        [
          main(bell, 3),
          unit(3, "P", `${START} room.`, box),
          main("water and dust.", 4),
        ],
      ],
      [
        "the broken box text is not the last of the page's boxes",
        [
          main(bell, 3),
          unit(3, "P", START, box),
          unit(3, "P", "A note about the bell.", otherBox),
          main("water and dust.", 4),
        ],
      ],
      [
        "a heading follows the broken text in the box",
        [
          main(bell, 3),
          unit(3, "P", START, box),
          unit(3, "H4", "OIL", {
            heading: { level: 4, source: "struct" },
            sidebar: box.sidebar,
            entryPath: [...box.entryPath, "Oil"],
          }),
          main("water and dust.", 4),
        ],
      ],
      [
        "a heading opens the next page",
        [
          main(bell, 3),
          unit(3, "P", START, box),
          { ...section(), pdfPage: 4 },
          main("water and dust.", 4),
        ],
      ],
      [
        "the text is not the first main-flow text of the next page",
        [
          main(bell, 3),
          unit(3, "P", "You carry the brass lamp through wind", box),
          main("The bell rings at dawn.", 4),
          main("water and dust.", 4),
        ],
      ],
      [
        "the text opens in a bold font",
        [
          main(bell, 3),
          unit(3, "P", START, box),
          main("water and dust.", 4, { font: "Body-Bold" }),
        ],
      ],
      [
        "the text is a list item",
        [
          main(bell, 3),
          unit(3, "P", START, box),
          unit(4, "LI", "water and dust."),
        ],
      ],
      [
        "the text is two pages on",
        [main(bell, 3), unit(3, "P", START, box), main("water and dust.", 5)],
      ],
    ];
    for (const [name, units] of apart) {
      it(`[EXTRACT-048] nothing is joined to the box when ${name}`, () => {
        expect(assemble(units, entry, pageMap)).toHaveLength(units.length);
      });
    }
  });
});
