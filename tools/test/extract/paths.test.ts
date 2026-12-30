// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { buildPaths } from "../../extract/paths.ts";
import type {
  BookEntry,
  BooksConfig,
  OutlineNode,
  Placed,
  ProfileSettings,
  Unit,
} from "../../extract/types.ts";

const settings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.96, chapterTabY: 0.95, footerY: 0.05 },
  styledHeadingFonts: ["FixtureHeading"],
};
const config = {
  books: [],
  profiles: {
    tagged: settings,
    scenario: settings,
    web: settings,
    sheet: settings,
    map: settings,
    excerpt: settings,
  },
  entryTypes: ["FEAT", "CREATURE", "HAZARD"],
  keepCaps: ["SRO", "ZO!", "VESK-8", "AbadarCorp"],
  reservedHeadings: [],
} as BooksConfig;
const entry = {
  sha256: "0".repeat(64),
  id: "t",
  title: "T",
  kind: "core",
  profile: "tagged",
} as BookEntry;

const unit = (
  pdfPage: number,
  role: string,
  text: string,
  extra: Partial<Unit> = {},
): Unit => ({
  pdfPage,
  role,
  structPath: ["Document"],
  text,
  font: "FixtureBody",
  size: 10,
  bbox: [0, 0, 1, 1],
  ...extra,
});
const heading = (
  pdfPage: number,
  role: string,
  text: string,
  extra: Partial<Unit> = {},
): Unit =>
  unit(pdfPage, role, text, {
    font: "FixtureHeading",
    size: role === "P" ? 24 : 16,
    ...extra,
  });
const BODY = "This lamp glows when it is dark outside.";
const sidebarUnit = (
  pdfPage: number,
  text: string,
  extra: Partial<Unit> = {},
): Unit =>
  unit(pdfPage, "P", text, { structPath: ["Document", "Sect"], ...extra });
/** The placed unit with this text (the nth such, in the order placed), since boxes are placed in printed order, not tag order. */
const find = (placed: Placed[], text: string, nth = 0): Placed | undefined =>
  placed.filter((p) => p.text === text)[nth];

/** The outline of `units()`; `boxes` are the titles of more boxes, on page 4 under "Lamp Tables". */
const outline = (sidebarNode = true, boxes: string[] = []): OutlineNode[] => [
  { title: "Contents", pdfPage: 1, children: [] },
  {
    title: "Chapter 2: Playing Along",
    pdfPage: 2,
    children: [
      {
        title: "Hazzard Appendix",
        pdfPage: 2,
        children: [
          {
            title: "List of Hazards",
            pdfPage: 3,
            children: sidebarNode
              ? [{ title: "Sidebar: Lamp Safety", pdfPage: 3, children: [] }]
              : [],
          },
          {
            title: "Lamp Tables",
            pdfPage: 4,
            children: boxes.map((title) => ({
              title: `Sidebar: ${title}`,
              pdfPage: 4,
              children: [],
            })),
          },
        ],
      },
    ],
  },
];

const units = (): Unit[] => [
  unit(1, "P", "Contents of this lamp book are listed below here"),
  heading(2, "P", "HAZARD APPENDIX"),
  heading(3, "H1", "LIST OF HAZARDS"),
  unit(3, "P", BODY),
  sidebarUnit(3, "LAMP SAFETY", { font: "FixtureSidebar" }),
  sidebarUnit(3, "Never leave a lamp burning unattended."),
  heading(4, "H2", "LAMP TABLES"),
  unit(4, "P", BODY),
  unit(5, "P", "Continued text of the table notes."),
];

describe("buildPaths", () => {
  it("[EXTRACT-010] an H1 placed by outline match, not by its level", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    const h1 = placed.find((p) => p.text === "LIST OF HAZARDS");
    expect(h1?.heading).toEqual({ level: 2, source: "outline" });
    expect(h1?.headings).toEqual(["Hazard Appendix", "List of Hazards"]);
    const h2 = placed.find((p) => p.text === "LAMP TABLES");
    expect(h2?.headings).toEqual(["Hazard Appendix", "Lamp Tables"]);
  });

  it("[EXTRACT-010] [EXTRACT-030] the appendix with its own title page is a new top level", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    expect(placed.find((p) => p.text === "HAZARD APPENDIX")?.headings).toEqual([
      "Hazard Appendix",
    ]);
    expect(
      placed.find((p) => p.pdfPage === 3 && p.text === BODY)?.headings,
    ).toEqual(["Hazard Appendix", "List of Hazards"]);
  });

  it("[EXTRACT-032] sidebar title becomes a level under the current section", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    const title = placed.find((p) => p.text === "LAMP SAFETY");
    expect(title?.heading).toEqual({ level: 3, source: "outline" });
    const body = placed.find((p) => p.text.startsWith("Never leave"));
    expect(body?.headings).toEqual([
      "Hazard Appendix",
      "List of Hazards",
      "Lamp Safety",
    ]);
    expect(body?.sidebar).toBe("Lamp Safety");
  });

  it("[EXTRACT-032] structural sidebar without outline node", () => {
    const placed = buildPaths(units(), outline(false), config, entry);
    const body = placed.find((p) => p.text.startsWith("Never leave"));
    expect(body?.headings).toEqual([
      "Hazard Appendix",
      "List of Hazards",
      "Lamp Safety",
    ]);
    expect(placed.find((p) => p.text === "LAMP SAFETY")?.heading?.source).toBe(
      "sidebar",
    );
  });

  it("[EXTRACT-030] path carries over a page break", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    expect(placed.find((p) => p.pdfPage === 5)?.headings).toEqual([
      "Hazard Appendix",
      "Lamp Tables",
    ]);
  });

  it("[EXTRACT-010] outline wording is never used", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    expect(placed.flatMap((p) => p.headings)).not.toContain("Hazzard Appendix");
    expect(placed.flatMap((p) => p.headings)).not.toContain("Playing Along");
  });

  it("[EXTRACT-030] contents pages are dropped", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    expect(placed.some((p) => p.pdfPage === 1)).toBe(false);
  });

  it("[EXTRACT-010] entry headings are not path levels", () => {
    const us = [
      ...units().slice(0, 4),
      heading(3, "P", "GLOWMOTH [two-actions] CREATURE 3"),
    ];
    const placed = buildPaths(us, outline(false), config, entry);
    expect(placed.at(-1)?.heading).toBeUndefined();
  });
});

describe("buildPaths review fixes", () => {
  it("[EXTRACT-010] outline match is exact: a near-miss heading does not take the node", () => {
    const ol: OutlineNode[] = [
      {
        title: "Ch",
        pdfPage: 2,
        children: [
          {
            title: "Spells",
            pdfPage: 2,
            children: [{ title: "Spell Lists", pdfPage: 2, children: [] }],
          },
        ],
      },
    ];
    const us = [
      heading(2, "H1", "CH"),
      heading(2, "H1", "SKILLS"),
      unit(2, "P", BODY),
      heading(2, "H1", "SPELLS"),
      heading(2, "H2", "SPELL LISTS"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "SKILLS")?.heading?.source).not.toBe(
      "outline",
    );
    expect(placed.find((p) => p.text === "SPELLS")?.heading?.source).toBe(
      "outline",
    );
    expect(placed.find((p) => p.text === "SPELL LISTS")?.heading?.source).toBe(
      "outline",
    );
    expect(placed.find((p) => p.text === "SPELL LISTS")?.headings).toEqual([
      "Ch",
      "Spells",
      "Spell Lists",
    ]);
  });

  it('[EXTRACT-010] an ampersand matches the word "and" in the outline, and the printed wording stays', () => {
    const ol: OutlineNode[] = [
      {
        title: "Ch",
        pdfPage: 2,
        children: [{ title: "Lamps and Wicks", pdfPage: 2, children: [] }],
      },
    ];
    const us = [
      heading(2, "H1", "CH"),
      heading(2, "H1", "LAMPS & WICKS"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(
      placed.find((p) => p.text === "LAMPS & WICKS")?.heading?.source,
    ).toBe("outline");
    expect(placed.at(-1)?.headings).toEqual(["Ch", "Lamps & Wicks"]);
  });

  it("[EXTRACT-032] a sidebar ends at the page break; its continuation is main flow and adds no level", () => {
    const us = [
      ...units().slice(0, 6),
      sidebarUnit(4, "The lamp must be trimmed weekly."),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(
      placed.find((p) => p.text.startsWith("The lamp must"))?.headings,
    ).toEqual(["Hazard Appendix", "List of Hazards"]);
    expect(
      placed.find((p) => p.pdfPage === 4 && p.text === BODY)?.headings,
    ).toEqual(["Hazard Appendix", "List of Hazards"]);
  });

  it("[EXTRACT-032] a Sect title must follow the page's main flow and be short", () => {
    const us = [
      unit(2, "P", BODY),
      sidebarUnit(
        3,
        "A whole page inside one Sect is not a sidebar title at all, it is long text.",
      ),
      sidebarUnit(3, "More text in the same Sect."),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed).toHaveLength(us.length);
    expect(
      placed.every((p) => p.sidebar === undefined && p.heading === undefined),
    ).toBe(true);
    const mixed = [unit(3, "P", BODY), sidebarUnit(3, "x".repeat(200))];
    const short = buildPaths(mixed, [], config, entry);
    expect(short).toHaveLength(mixed.length);
    expect(short.every((p) => p.sidebar === undefined)).toBe(true);
  });

  it("[EXTRACT-010] unmatched headings are children of the current outline node", () => {
    const ol: OutlineNode[] = [{ title: "Senses", pdfPage: 2, children: [] }];
    const us = [
      heading(2, "H1", "SENSES"),
      heading(2, "H3", "DARKVISION"),
      heading(2, "H1", "LOW-LIGHT VISION"),
      heading(2, "H3", "SCENT"),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(1).map((p) => p.headings)).toEqual([
      ["Senses", "Darkvision"],
      ["Senses", "Low-Light Vision"],
      ["Senses", "Scent"],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] only a chapter or appendix title page starts a new top level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [
          { title: "Glowmoths", pdfPage: 3, children: [] },
          { title: "Oil", pdfPage: 4, children: [] },
        ],
      },
    ];
    const us = [
      heading(2, "P", "LAMPS"),
      heading(3, "P", "GLOWMOTHS"),
      unit(3, "P", "x"),
      heading(4, "H1", "OIL"),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "OIL")?.headings).toEqual([
      "Lamps",
      "Oil",
    ]);
    expect(placed.find((p) => p.text === "GLOWMOTHS")?.headings).toEqual([
      "Lamps",
      "Glowmoths",
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a lone title matching a prefixed outline node roots", () => {
    const ol: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 1,
        children: [{ title: "Chapter 2: Oil", pdfPage: 2, children: [] }],
      },
    ];
    const placed = buildPaths(
      [heading(1, "P", "LAMPS"), heading(2, "P", "OIL")],
      ol,
      config,
      entry,
    );
    expect(placed[1]?.headings).toEqual(["Oil"]);
  });

  it("[EXTRACT-010] body-size helpers are exported", async () => {
    const m = await import("../../extract/headings.ts");
    expect(m.sizeMode([unit(1, "P", BODY)])).toBe(10);
    expect(
      m.isStyledHeading(heading(1, "P", "X"), 10, new Set(["FixtureHeading"])),
    ).toBe(true);
    expect(
      m.isStyledHeading(unit(1, "P", "X"), 10, new Set(["FixtureHeading"])),
    ).toBe(false);
  });
});

describe("buildPaths unmatched headings and sidebars", () => {
  it("[EXTRACT-010] an unmatched heading does not nest under the previous chapter's deepest heading", () => {
    const ol: OutlineNode[] = [
      {
        title: "Chapter 1: One",
        pdfPage: 1,
        children: [
          {
            title: "A",
            pdfPage: 1,
            children: [{ title: "Deep", pdfPage: 1, children: [] }],
          },
        ],
      },
      { title: "Chapter 2: Two", pdfPage: 2, children: [] },
    ];
    const us = [
      heading(1, "H1", "ONE"),
      heading(1, "H2", "A"),
      heading(1, "H3", "DEEP"),
      unit(1, "P", BODY),
      heading(2, "H1", "PREFACE"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "PREFACE")?.headings).toEqual([
      "Preface",
    ]);
    expect(placed.at(-1)?.headings).toEqual(["Preface"]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a typo'd chapter title page roots via its chapter outline node", () => {
    const ol: OutlineNode[] = [
      {
        title: "Chapter 1: One",
        pdfPage: 1,
        children: [{ title: "A", pdfPage: 1, children: [] }],
      },
      {
        title: "Chapter 2: Charater Creation",
        pdfPage: 2,
        children: [{ title: "Names", pdfPage: 3, children: [] }],
      },
    ];
    const us = [
      heading(1, "P", "ONE"),
      heading(1, "H1", "A"),
      heading(2, "P", "CHARACTER CREATION"),
      unit(3, "P", BODY),
      heading(3, "H1", "NAMES"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(
      placed.find((p) => p.text === "CHARACTER CREATION")?.headings,
    ).toEqual(["Character Creation"]);
    expect(placed.at(-1)?.headings).toEqual(["Character Creation", "Names"]);
  });

  it("[EXTRACT-032] a too-long first Sect unit leaves the sidebar untitled and flagged", () => {
    const us = [
      unit(3, "P", BODY),
      sidebarUnit(3, "x".repeat(200)),
      sidebarUnit(3, "tail"),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed.length).toBeGreaterThan(1);
    expect(
      placed
        .slice(1)
        .every(
          (p) =>
            p.heading === undefined &&
            p.needsReview?.includes("sidebar-untitled"),
        ),
    ).toBe(true);
  });

  it("[EXTRACT-032] a titled Sect sidebar on the page after a sidebar starts a new sidebar", () => {
    const us = [
      ...units().slice(0, 6),
      sidebarUnit(4, "Trim the wick weekly."),
      sidebarUnit(4, "WICK CARE", { font: "FixtureSidebar" }),
      sidebarUnit(4, "Use sharp shears."),
    ];
    const placed = buildPaths(us, outline(true, ["Wick Care"]), config, entry);
    expect(
      placed.find((p) => p.text === "Trim the wick weekly.")?.headings.at(-1),
    ).toBe("List of Hazards");
    expect(
      placed.find((p) => p.text === "Use sharp shears.")?.headings.at(-1),
    ).toBe("Wick Care");
  });
});

describe("buildPaths typo'd outline nodes", () => {
  it("[EXTRACT-010] a rooted heading with a typo'd outline node stays in the path of later unmatched headings", () => {
    const ol: OutlineNode[] = [
      {
        title: "Playing the Game",
        pdfPage: 2,
        children: [
          {
            title: "Conditons Appendix",
            pdfPage: 2,
            children: [
              { title: "List of Conditions", pdfPage: 3, children: [] },
            ],
          },
        ],
      },
    ];
    const us = [
      heading(2, "P", "CONDITIONS APPENDIX"),
      heading(3, "H1", "LIST OF CONDITIONS"),
      heading(3, "H2", "OFF-GUARD"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "OFF-GUARD")?.headings).toEqual([
      "Conditions Appendix",
      "List of Conditions",
      "Off-Guard",
    ]);
    expect(placed.at(-1)?.headings).toEqual([
      "Conditions Appendix",
      "List of Conditions",
      "Off-Guard",
    ]);
  });
});

describe("buildPaths class features", () => {
  it("[EXTRACT-011] a class-feature level suffix is not part of the path level", () => {
    const us = [heading(3, "H1", "BRIGHT TONGUE 19TH"), unit(3, "P", BODY)];
    const placed = buildPaths(us, [], config, entry);
    expect(placed[0]?.headings).toEqual(["Bright Tongue"]);
    expect(placed[1]?.headings).toEqual(["Bright Tongue"]);
  });
});

describe("buildPaths numbered Sects", () => {
  const sect = (
    pdfPage: number,
    n: number,
    text: string,
    extra: Partial<Unit> = {},
  ): Unit => sidebarUnit(pdfPage, text, { sect: n, ...extra });

  it("[EXTRACT-032] a Sect sidebar ends where its Sect ends, when the main flow is itself in Sects", () => {
    const us = [
      sect(3, 1, BODY),
      sect(3, 2, "LAMP SAFETY", { font: "FixtureSidebar" }),
      sect(3, 2, "Never leave a lamp burning unattended."),
      sect(3, 3, "The second column goes on here."),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[2]?.sidebar).toBe("Lamp Safety");
    expect(placed[3]?.sidebar).toBeUndefined();
    expect(placed[3]?.headings).toEqual([]);
  });

  it("[EXTRACT-032] a numbered Sect sidebar does not carry onto the next page", () => {
    const us = [
      sect(3, 1, BODY),
      sect(3, 2, "LAMP SAFETY", { font: "FixtureSidebar" }),
      sect(3, 2, "Never leave a lamp burning."),
      sect(4, 1, "Body of the next page."),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[3]?.sidebar).toBeUndefined();
  });

  const boxed = (
    pdfPage: number,
    n: number,
    text: string,
    bbox: [number, number, number, number],
    extra: Partial<Unit> = {},
  ): Unit => sect(pdfPage, n, text, { bbox, ...extra });
  const sub = (
    n: number,
    text: string,
    bbox: [number, number, number, number],
  ): Unit => boxed(3, n, text, bbox, { size: 12 });

  it("[EXTRACT-032] a subheading in a boxed sidebar is a level under the sidebar title, and its text keeps the sidebar", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], {
        font: "FixtureSidebar",
        size: 12,
      }),
      boxed(
        3,
        2,
        "Read these notes before you light a lamp.",
        [97, 400, 526, 440],
      ),
      sub(3, "Oil", [97, 380, 140, 392]),
      boxed(3, 3, "Use only clean oil.", [97, 300, 303, 370]),
      sub(3, "Wicks", [321, 380, 370, 392]),
      boxed(3, 3, "Trim a wick before each use.", [321, 300, 526, 370]),
      unit(3, "P", BODY, { bbox: [85, 100, 538, 200] }),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    const box = ["List of Hazards", "Lamp Safety"];
    expect(placed[3]?.headings).toEqual(box);
    expect(placed[4]?.headings).toEqual([...box, "Oil"]);
    expect(placed[4]?.heading?.source).toBe("sidebar");
    expect(placed[5]?.headings).toEqual([...box, "Oil"]);
    expect(placed[5]?.sidebar).toBe("Lamp Safety");
    expect(placed[6]?.headings).toEqual([...box, "Wicks"]);
    expect(placed[7]?.headings).toEqual([...box, "Wicks"]);
    expect(placed[7]?.sidebar).toBe("Lamp Safety");
    expect(placed[8]?.headings).toEqual(["List of Hazards"]);
    expect(placed[8]?.sidebar).toBeUndefined();
  });

  it("[EXTRACT-030] a page reference at the end of a box's title or subheading is not part of the level's name", () => {
    const placed = buildPaths(
      [
        heading(3, "H1", "LIST OF HAZARDS"),
        unit(3, "P", BODY),
        boxed(3, 2, "LAMP CARE (PAGE 12)", [97, 450, 526, 462], { size: 12 }),
        boxed(3, 2, "Keep the glass clean.", [97, 400, 526, 440]),
        sub(3, "Oil (page 214)", [97, 380, 180, 392]),
        boxed(3, 3, "Use only clean oil.", [97, 300, 303, 370]),
      ],
      outline(false),
      config,
      entry,
    );
    const box = ["List of Hazards", "Lamp Care"];
    expect(placed.slice(2).map((p) => p.headings)).toEqual([
      box,
      box,
      [...box, "Oil"],
      [...box, "Oil"],
    ]);
    expect(placed.slice(2).map((p) => p.sidebar)).toEqual(
      Array(4).fill("Lamp Care"),
    );
    expect(placed[2]?.text).toBe("LAMP CARE (PAGE 12)");
    expect(placed[4]?.text).toBe("Oil (page 214)");
  });

  it("[EXTRACT-032] a heading and text below a box, in the box's column, are the main flow and not part of the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], {
        font: "FixtureSidebar",
      }),
      boxed(
        3,
        2,
        "Read these notes before you light a lamp.",
        [97, 400, 526, 440],
      ),
      boxed(3, 3, "Step Two: Trim the Wick", [97, 300, 300, 314], {
        font: "FixtureHeading",
        size: 14,
      }),
      boxed(3, 3, "Cut the wick short.", [97, 200, 526, 290]),
      boxed(3, 3, "Light it again.", [97, 100, 526, 190]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[2]?.sidebar).toBe("Lamp Safety");
    expect(placed[3]?.sidebar).toBe("Lamp Safety");
    expect(placed[4]?.headings).toEqual([
      "List of Hazards",
      "Step Two: Trim the Wick",
    ]);
    expect(placed[4]?.sidebar).not.toBe("Lamp Safety");
    expect(placed[5]?.headings).toEqual([
      "List of Hazards",
      "Step Two: Trim the Wick",
    ]);
    expect(placed[5]?.sidebar).not.toBe("Lamp Safety");
    expect(placed[6]?.headings).toEqual([
      "List of Hazards",
      "Step Two: Trim the Wick",
    ]);
  });

  it("[EXTRACT-032] a heading below a box in the same Sect as the box (a column set as one Sect) is the main flow", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 1, "LAMP SAFETY", [97, 450, 526, 462], {
        font: "FixtureSidebar",
      }),
      boxed(
        3,
        1,
        "Read these notes before you light a lamp.",
        [97, 400, 526, 440],
      ),
      boxed(3, 1, "STEP TWO: TRIM THE WICK", [97, 300, 300, 314], {
        role: "H2",
        font: "FixtureHeading",
        size: 14,
      }),
      boxed(3, 1, "Cut the wick short.", [97, 200, 526, 290]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[3]?.sidebar).toBe("Lamp Safety");
    expect(placed[4]?.headings).toEqual([
      "List of Hazards",
      "Step Two: Trim the Wick",
    ]);
    expect(placed[4]?.sidebar).toBeUndefined();
    expect(placed[5]?.headings).toEqual([
      "List of Hazards",
      "Step Two: Trim the Wick",
    ]);
    expect(placed[5]?.sidebar).toBeUndefined();
  });

  it("[EXTRACT-032] a main-flow heading set close below a box in the box's own Sect ends the box, and the text and headings after it stay in the main flow", () => {
    for (const step of [
      { role: "H1", font: "FixtureHeading", size: 14 },
      { role: "P", font: "FixtureHeading", size: 16 },
    ]) {
      const us = [
        heading(3, "H1", "LIST OF HAZARDS"),
        boxed(3, 1, BODY, [321, 480, 538, 560]),
        boxed(3, 1, "LAMP SAFETY", [391, 455, 468, 467], {
          font: "FixtureSidebar",
          size: 12,
        }),
        boxed(
          3,
          1,
          "Read these notes before you light a lamp.",
          [333, 400, 526, 452],
        ),
        boxed(3, 1, "STEP TWO: TRIM THE WICK", [331, 374, 470, 388], step),
        boxed(3, 1, "Cut the wick short.", [321, 330, 538, 364]),
        boxed(3, 1, "WICK STORAGE", [321, 312, 400, 323], {
          role: "H2",
          font: "FixtureHeading",
          size: 11,
        }),
        boxed(3, 1, "Keep spare wicks dry.", [321, 260, 538, 309]),
      ];
      const placed = buildPaths(us, outline(), config, entry);
      expect(placed[3]?.sidebar).toBe("Lamp Safety");
      const step2 = ["List of Hazards", "Step Two: Trim the Wick"];
      expect(placed[4]?.headings).toEqual(step2);
      expect(placed[4]?.sidebar).toBeUndefined();
      expect(placed[5]?.headings).toEqual(step2);
      expect(placed[5]?.sidebar).toBeUndefined();
      expect(placed[6]?.sidebar).toBeUndefined();
      expect(placed[6]?.headings).not.toContain("Lamp Safety");
      expect(placed[7]?.headings).not.toContain("Lamp Safety");
      expect(placed[7]?.sidebar).toBeUndefined();
    }
  });

  it("[EXTRACT-032] a subheading close under a box's text, in the box's own Sect, stays inside the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [321, 480, 538, 560]),
      boxed(3, 1, "LAMP SAFETY", [391, 455, 468, 467], {
        font: "FixtureSidebar",
        size: 12,
      }),
      boxed(
        3,
        1,
        "Read these notes before you light a lamp.",
        [333, 400, 526, 452],
      ),
      boxed(3, 1, "Wicks", [333, 384, 370, 396], { size: 12 }),
      boxed(3, 1, "Trim a wick before each use.", [333, 330, 526, 381]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    const box = ["List of Hazards", "Lamp Safety"];
    expect(placed[4]?.headings).toEqual([...box, "Wicks"]);
    expect(placed[4]?.sidebar).toBe("Lamp Safety");
    expect(placed[5]?.headings).toEqual([...box, "Wicks"]);
    expect(placed[5]?.sidebar).toBe("Lamp Safety");
  });

  it("[EXTRACT-032] a structural heading printed with a box's name is a main-flow level, and the box's title is the plain unit", () => {
    const us = [
      boxed(3, 1, "LIST OF HAZARDS", [65, 600, 283, 620], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      boxed(3, 1, "LAMP SAFETY", [75, 395, 159, 409], {
        role: "H1",
        font: "FixtureHeading",
        size: 14,
      }),
      boxed(3, 1, "Keep a lamp away from curtains.", [65, 339, 283, 384]),
      boxed(3, 2, "LAMP SAFETY", [116, 711, 158, 723], { size: 12 }),
      boxed(3, 2, "1. Check the oil.", [77, 627, 197, 708]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(
      placed.find((p) => p.text === "LAMP SAFETY" && p.role === "H1")?.sidebar,
    ).toBeUndefined();
    expect(
      find(placed, "Keep a lamp away from curtains.")?.sidebar,
    ).toBeUndefined();
    expect(find(placed, "Keep a lamp away from curtains.")?.headings).toEqual([
      "List of Hazards",
      "Lamp Safety",
    ]);
    expect(
      placed.find((p) => p.text === "LAMP SAFETY" && p.role === "P")?.sidebar,
    ).toBe("Lamp Safety");
    expect(find(placed, "1. Check the oil.")?.sidebar).toBe("Lamp Safety");
  });

  it("[EXTRACT-032] a box whose first unit after its title is a subheading stays a box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [321, 480, 538, 560]),
      boxed(3, 1, "LAMP SAFETY", [391, 455, 468, 467], {
        font: "FixtureSidebar",
        size: 12,
      }),
      boxed(3, 1, "Wicks", [333, 420, 370, 432], { size: 12 }),
      boxed(3, 1, "Trim a wick before each use.", [333, 370, 526, 417]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    const box = ["List of Hazards", "Lamp Safety"];
    expect(placed[3]?.headings).toEqual([...box, "Wicks"]);
    expect(placed[3]?.sidebar).toBe("Lamp Safety");
    expect(placed[4]?.headings).toEqual([...box, "Wicks"]);
    expect(placed[4]?.sidebar).toBe("Lamp Safety");
  });

  // A page whose text is all in Sects, with the box titles set in the styled heading font at 12 points.
  const titled = (
    n: number,
    text: string,
    bbox: [number, number, number, number],
  ): Unit => boxed(3, n, text, bbox, { font: "FixtureHeading", size: 12 });
  const stepPage = (): Unit[] => [
    titled(1, "LAMP SAFETY", [135, 291, 212, 303]),
    boxed(
      3,
      1,
      "Read these notes before you light a lamp.",
      [77, 111, 271, 288],
    ),
    boxed(3, 1, "STEP TWO: TRIM THE WICK", [75, 71, 206, 97], {
      role: "H1",
      font: "FixtureHeading",
      size: 14,
    }),
    boxed(3, 1, "Cut the wick short.", [301, 135, 518, 228]),
    titled(1, "LAMP SAFETY", [371, 111, 448, 123]),
    boxed(3, 1, "Turn the lamp down before you trim it.", [313, 51, 506, 108]),
  ];

  it("[EXTRACT-032] a box title printed again on its page, after the first such box has ended, opens a second box", () => {
    const placed = buildPaths(stepPage(), outline(), config, entry);
    expect(placed[0]?.sidebar).toBe("Lamp Safety");
    expect(placed[1]?.sidebar).toBe("Lamp Safety");
    expect(placed[3]?.sidebar).toBeUndefined();
    expect(placed[4]?.sidebar).toBe("Lamp Safety");
    expect(placed[5]?.sidebar).toBe("Lamp Safety");
    expect(placed[5]?.headings.at(-1)).toBe("Lamp Safety");
  });

  it("[EXTRACT-032] on a page all in Sects, a later Sect that opens with a title in a box title's font and size is a box, and its subheadings are levels under it", () => {
    const us = [
      ...stepPage(),
      titled(2, "WICK OVERVIEW", [224, 711, 359, 723]),
      boxed(
        3,
        2,
        "Every lamp has a wick and a reservoir.",
        [77, 579, 506, 708],
      ),
      sub(3, "Oil", [137, 555, 210, 566]),
      boxed(3, 3, "Use only clean oil.", [77, 459, 283, 552]),
      sub(3, "Wicks", [375, 483, 444, 494]),
      boxed(3, 3, "Trim a wick before each use.", [301, 423, 506, 480]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(find(placed, "WICK OVERVIEW")?.sidebar).toBe("Wick Overview");
    expect(find(placed, "WICK OVERVIEW")?.headings.at(-1)).toBe(
      "Wick Overview",
    );
    expect(
      find(placed, "Every lamp has a wick and a reservoir.")?.sidebar,
    ).toBe("Wick Overview");
    expect(find(placed, "Oil")?.headings.slice(-2)).toEqual([
      "Wick Overview",
      "Oil",
    ]);
    expect(find(placed, "Use only clean oil.")?.sidebar).toBe("Wick Overview");
    expect(find(placed, "Wicks")?.headings.slice(-2)).toEqual([
      "Wick Overview",
      "Wicks",
    ]);
    expect(find(placed, "Trim a wick before each use.")?.sidebar).toBe(
      "Wick Overview",
    );
    expect(
      find(placed, "Trim a wick before each use.")?.headings.slice(-2),
    ).toEqual(["Wick Overview", "Wicks"]);
  });

  it("[EXTRACT-032] on a page all in Sects, a later Sect that opens with a heading in another face than the page's box titles is the main flow", () => {
    const us = [
      ...stepPage(),
      boxed(3, 2, "STEP THREE: LIGHT THE LAMP", [224, 711, 359, 725], {
        font: "FixtureHeading",
        size: 14,
      }),
      boxed(3, 2, "Strike a match.", [77, 663, 506, 708]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(find(placed, "STEP THREE: LIGHT THE LAMP")?.sidebar).toBeUndefined();
    expect(find(placed, "Strike a match.")?.sidebar).toBeUndefined();
  });

  it("[EXTRACT-032] a box found by its face sits under the printed level that holds its outline node, not the level open where it is read", () => {
    const nodes = outline();
    const hazards = nodes[1]?.children[0]?.children[0];
    hazards?.children.push(
      { title: "Wick Overview", pdfPage: 3, children: [] },
      { title: "Step Two: Trim the Wick", pdfPage: 3, children: [] },
    );
    const us = [
      boxed(3, 1, "LIST OF HAZARDS", [75, 740, 206, 760], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      ...stepPage(),
      titled(2, "WICK OVERVIEW", [224, 711, 359, 723]),
      boxed(
        3,
        2,
        "Every lamp has a wick and a reservoir.",
        [77, 579, 506, 708],
      ),
    ];
    const placed = buildPaths(us, nodes, config, entry);
    expect(find(placed, "STEP TWO: TRIM THE WICK")?.headings).toEqual([
      "List of Hazards",
      "Step Two: Trim the Wick",
    ]);
    expect(find(placed, "WICK OVERVIEW")?.headings).toEqual([
      "List of Hazards",
      "Wick Overview",
    ]);
    expect(find(placed, "WICK OVERVIEW")?.heading?.level).toBe(2);
    expect(
      find(placed, "Every lamp has a wick and a reservoir.")?.headings,
    ).toEqual(["List of Hazards", "Wick Overview"]);
    expect(
      find(placed, "Every lamp has a wick and a reservoir.")?.sidebar,
    ).toBe("Wick Overview");
  });

  it("[EXTRACT-032] on a page all in Sects, a title in a box title's font and size that is alone in its Sect is a heading, not a box", () => {
    const us = [
      ...stepPage(),
      titled(2, "WICK OVERVIEW", [77, 711, 506, 723]),
      boxed(
        3,
        3,
        "Every lamp has a wick and a reservoir.",
        [77, 579, 506, 708],
      ),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(find(placed, "WICK OVERVIEW")?.sidebar).toBeUndefined();
    expect(
      find(placed, "Every lamp has a wick and a reservoir.")?.sidebar,
    ).toBeUndefined();
    expect(
      find(placed, "Every lamp has a wick and a reservoir.")?.headings.at(-1),
    ).toBe("Wick Overview");
  });

  it("[EXTRACT-032] a caption at the foot of the page below a box is not nested under the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], {
        font: "FixtureSidebar",
      }),
      boxed(
        3,
        2,
        "Read these notes before you light a lamp.",
        [97, 400, 526, 440],
      ),
      boxed(3, 3, "Lamp In A Cellar", [97, 40, 200, 52], { size: 12 }),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[4]?.headings).not.toContain("Lamp Safety");
    expect(placed[4]?.sidebar).not.toBe("Lamp Safety");
  });

  it("[EXTRACT-032] a later Sect that opens with a structural heading is not part of the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], {
        font: "FixtureSidebar",
      }),
      boxed(
        3,
        2,
        "Read these notes before you light a lamp.",
        [97, 400, 526, 440],
      ),
      boxed(3, 3, "WICK CARE", [97, 300, 200, 312], {
        role: "H2",
        font: "FixtureHeading",
        size: 14,
      }),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[4]?.headings).toEqual(["List of Hazards", "Wick Care"]);
  });

  describe("a heading of a later Sect with the name of an open level", () => {
    const titled = (
      n: number,
      text: string,
      bbox: [number, number, number, number],
      extra: Partial<Unit> = {},
    ): Unit =>
      boxed(3, n, text, bbox, { font: "FixtureHeading", size: 14, ...extra });
    const rowOutline: OutlineNode[] = [
      { title: "Wick Row", pdfPage: 2, children: [] },
      { title: "Lamp Market", pdfPage: 5, children: [] },
    ];
    const column: [number, number, number, number] = [65, 51, 285, 400];
    const before = [
      heading(2, "H1", "WICK ROW"),
      unit(2, "P", BODY),
      titled(1, "ODD GLOWS", [65, 410, 200, 424], { role: "H2" }),
      boxed(3, 1, BODY, column),
    ];
    const boxTitle = titled(2, "WICK ROW", [308, 711, 351, 723]);
    const first = boxed(3, 2, "Keep the oil dry.", [308, 579, 509, 696]);
    const last = boxed(3, 2, "Trim the wick at dusk.", [308, 159, 509, 408]);
    const read = (us: Unit[]): Placed[] =>
      buildPaths(us, rowOutline, config, entry);

    it("[EXTRACT-032] titles a box directly under that level", () => {
      const placed = read([...before, boxTitle, first, last]);
      expect(find(placed, "ODD GLOWS")?.headings).toEqual([
        "Wick Row",
        "Odd Glows",
      ]);
      expect(find(placed, "WICK ROW", 1)).toMatchObject({
        headings: ["Wick Row", "Wick Row"],
        sidebar: "Wick Row",
        heading: { level: 2, source: "sidebar" },
      });
      for (const u of [first, last])
        expect(find(placed, u.text)).toMatchObject({
          headings: ["Wick Row", "Wick Row"],
          sidebar: "Wick Row",
        });
    });

    it("[EXTRACT-032] leaves the next page's text to the level open before the box", () => {
      const placed = read([
        ...before,
        boxTitle,
        first,
        unit(4, "P", "The glows go on here."),
      ]);
      const after = find(placed, "The glows go on here.");
      expect(after?.headings).toEqual(["Wick Row", "Odd Glows"]);
      expect(after?.sidebar).toBeUndefined();
    });

    it.each([
      [
        "it is alone in its Sect",
        [...before, boxTitle, boxed(3, 3, BODY, [308, 579, 509, 696])],
      ],
      [
        "its Sect is the page's first",
        [
          ...before.slice(0, 2),
          titled(1, "WICK ROW", [308, 711, 351, 723]),
          boxed(3, 1, "Keep the oil dry.", [308, 579, 509, 696]),
        ],
      ],
      [
        "it does not open its Sect",
        [...before, boxed(3, 2, BODY, [308, 725, 509, 740]), boxTitle, first],
      ],
    ])("[EXTRACT-032] is no box title when %s", (_, us) => {
      expect(find(read(us), "WICK ROW", 1)?.sidebar).toBeUndefined();
    });

    it("[EXTRACT-032] is no box title when no open level has its name", () => {
      const placed = read([
        ...before,
        titled(2, "OIL ROW", [308, 711, 351, 723]),
        first,
      ]);
      expect(find(placed, "OIL ROW")?.sidebar).toBeUndefined();
      expect(find(placed, first.text)?.sidebar).toBeUndefined();
    });

    // A box that holds most of its page's text stays where it is read, as does a caption read inside it.
    const beforeMost = [
      ...before.slice(0, -1),
      boxed(3, 1, "It glows.", column),
    ];
    // The name of the next page's stat block, printed under its picture.
    const creature = [heading(4, "H1", "HUSK CREATURE 3"), unit(4, "P", BODY)];
    const label = (bbox: [number, number, number, number]): Unit =>
      titled(4, "HUSK", bbox, { size: 12 });

    const beside = label([236, 516, 256, 526]);
    it.each([
      ["read inside it", [first, beside, last]],
      ["read after it", [first, last, beside]],
      ["beside its right edge", [first, label([520, 516, 540, 526]), last]],
    ])(
      "[EXTRACT-032] goes on after a caption printed beside its box and %s",
      (_, us) => {
        const placed = read([...beforeMost, boxTitle, ...us, ...creature]);
        expect(find(placed, "HUSK")).toMatchObject({
          caption: true,
          headings: ["Wick Row", "Odd Glows"],
        });
        expect(find(placed, last.text)).toMatchObject({
          headings: ["Wick Row", "Wick Row"],
          sidebar: "Wick Row",
        });
      },
    );

    it("[EXTRACT-032] goes on after a name on art printed beside its box", () => {
      const name = boxed(3, 5, "Husk the Small", [236, 516, 256, 526], {
        size: 12,
      });
      const placed = read([...beforeMost, boxTitle, first, name, last]);
      expect(find(placed, "Husk the Small")).toMatchObject({
        caption: true,
        headings: ["Wick Row", "Odd Glows"],
      });
      expect(find(placed, last.text)?.sidebar).toBe("Wick Row");
    });

    describe("with number labels read inside it", () => {
      const label = (
        n: number,
        text: string,
        extra: Partial<Unit> = {},
      ): Unit =>
        boxed(3, n, text, [320, 540, 340, 552], {
          font: "FixtureLabel",
          size: 20,
          ...extra,
        });
      const goesOn = (placed: Placed[]): void =>
        expect(find(placed, last.text)).toMatchObject({
          headings: ["Wick Row", "Wick Row"],
          sidebar: "Wick Row",
        });

      it("[EXTRACT-032] [EXTRACT-039] goes on after them, and they take the main flow's path", () => {
        const labels = [
          label(4, "3"),
          label(5, "4 5"),
          label(6, "10 feet"),
          label(7, "7", { structPath: ["Document"], sect: undefined }),
        ];
        const placed = read([...beforeMost, boxTitle, first, ...labels, last]);
        for (const u of labels)
          expect(find(placed, u.text)).toMatchObject({
            caption: true,
            headings: ["Wick Row", "Odd Glows"],
          });
        goesOn(placed);
      });

      it("[EXTRACT-032] [EXTRACT-039] goes on after one of its own Sect, set as a heading below it", () => {
        const own = label(2, "10 feet", {
          font: "FixtureHeading",
          bbox: [320, 100, 340, 120],
        });
        const placed = read([
          ...beforeMost,
          boxTitle,
          first,
          label(4, "3"),
          label(5, "4"),
          own,
          last,
        ]);
        expect(find(placed, "10 feet")).toMatchObject({
          caption: true,
          headings: ["Wick Row", "Wick Row"],
        });
        goesOn(placed);
      });

      it("[EXTRACT-032] ends at a name label in its column", () => {
        const placed = read([
          ...beforeMost,
          boxTitle,
          first,
          label(4, "3"),
          label(5, "4"),
          label(6, "5"),
          label(7, "Husk", { size: 12 }),
          last,
        ]);
        expect(find(placed, "Husk")?.caption).toBe(true);
        expect(find(placed, last.text)?.sidebar).toBeUndefined();
      });
    });

    it("[EXTRACT-032] is directly under the deepest open level with its name", () => {
      const placed = read([
        ...before.slice(0, 2),
        titled(1, "WICK ROW", [65, 410, 200, 424], { role: "H2" }),
        boxed(3, 1, BODY, column),
        boxTitle,
        first,
      ]);
      expect(find(placed, first.text)?.headings).toEqual([
        "Wick Row",
        "Wick Row",
        "Wick Row",
      ]);
    });

    it("[EXTRACT-032] ends at a caption printed in its box's column", () => {
      const placed = read([
        ...beforeMost,
        boxTitle,
        first,
        label([320, 540, 360, 552]),
        last,
        ...creature,
      ]);
      expect(find(placed, "HUSK")).toMatchObject({
        caption: true,
        headings: ["Wick Row", "Odd Glows"],
      });
      expect(find(placed, last.text)?.sidebar).toBeUndefined();
    });

    it("[EXTRACT-032] ends at text of another Sect printed beside it", () => {
      const placed = read([
        ...beforeMost,
        boxTitle,
        first,
        boxed(3, 4, "The alley is dark.", [236, 516, 256, 526]),
        ...creature,
      ]);
      expect(find(placed, "The alley is dark.")).toMatchObject({
        headings: ["Wick Row", "Odd Glows"],
      });
      expect(find(placed, "The alley is dark.")?.sidebar).toBeUndefined();
    });
  });

  const wickOutline: OutlineNode[] = [
    {
      title: "Chapter 1: Lamps",
      pdfPage: 2,
      children: [
        {
          title: "Wick Care",
          pdfPage: 3,
          children: [{ title: "Soot Lore", pdfPage: 3, children: [] }],
        },
      ],
    },
  ];
  const wide = (
    pdfPage: number,
    n: number,
    text: string,
    extra: Partial<Unit> = {},
  ): Unit => sect(pdfPage, n, text, { bbox: [240, 400, 540, 460], ...extra });
  const narrow = (
    pdfPage: number,
    n: number,
    text: string,
    extra: Partial<Unit> = {},
  ): Unit => sect(pdfPage, n, text, { bbox: [85, 300, 224, 380], ...extra });

  it("[EXTRACT-032] a heading in a narrow margin Sect beside a main flow in Sects is a level that ends with its Sect and at the page break", () => {
    const us = [
      wide(3, 1, "WICK CARE", { role: "H1", font: "FixtureHeading", size: 16 }),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      narrow(3, 2, "SOOT LORE", { font: "FixtureHeading", size: 12 }),
      narrow(3, 2, "Soot gathers where a wick is trimmed badly."),
      wide(4, 1, "The wick care text goes on over the page."),
    ];
    const placed = buildPaths(us, wickOutline, config, entry);
    expect(placed.map((u) => u.headings)).toEqual([
      ["Wick Care"],
      ["Wick Care"],
      ["Wick Care"],
      ["Wick Care", "Soot Lore"],
      ["Wick Care", "Soot Lore"],
      ["Wick Care"],
    ]);
  });

  describe("a margin heading that closes a main-flow level", () => {
    const line = { font: "FixtureHeading", size: 12 };
    const lead = [
      wide(3, 1, "WICK CARE", { role: "H1", font: "FixtureHeading", size: 16 }),
      wide(3, 1, BODY),
      wide(3, 1, "TRIMMING", line),
      wide(3, 1, BODY),
      narrow(3, 2, "SOOT NOTES", line),
      narrow(3, 2, "Soot gathers where a wick is trimmed badly."),
    ];
    const next = wide(4, 1, "The trimming text goes on over the page.");
    const paths = (us: Unit[], ol = wickOutline): string[][] =>
      buildPaths([...lead, ...us], ol, config, entry)
        .slice(4)
        .map((u) => u.headings);
    const notes = ["Wick Care", "Soot Notes"];

    it("[EXTRACT-032] gives it back at the page break when the margin Sect is the last thing read on its page", () => {
      expect(paths([next])).toEqual([notes, notes, ["Wick Care", "Trimming"]]);
    });

    it("[EXTRACT-032] gives back the levels open before the Sect's first heading, whatever headings follow in it", () => {
      const more = [
        narrow(3, 2, "ASH NOTES", line),
        narrow(3, 2, "Short Ash", { font: "FixtureHeading", size: 10.5 }),
        narrow(3, 2, "Ash falls."),
      ];
      expect(paths([...more, next]).at(-1)).toEqual(["Wick Care", "Trimming"]);
    });

    it("[EXTRACT-032] gives nothing back once main-flow text, or a heading after it, is read on the page", () => {
      const text = wide(3, 1, "Main text read after the margin.");
      expect(paths([text, next]).slice(2)).toEqual([
        ["Wick Care"],
        ["Wick Care"],
      ]);
      expect(
        paths([text, wide(3, 1, "LIGHTING", line), text, next]).slice(2),
      ).toEqual([
        ["Wick Care"],
        ["Wick Care", "Lighting"],
        ["Wick Care", "Lighting"],
        ["Wick Care", "Lighting"],
      ]);
    });

    it("[EXTRACT-032] leaves no level open when the main flow had none before the margin Sect", () => {
      const us = [
        wide(3, 1, BODY),
        wide(3, 1, BODY),
        narrow(3, 2, "SOOT NOTES", line),
        narrow(3, 2, "Soot gathers where a wick is trimmed badly."),
        next,
      ];
      expect(
        buildPaths(us, wickOutline, config, entry).map((u) => u.headings),
      ).toEqual([[], [], ["Soot Notes"], ["Soot Notes"], []]);
      const after = [...us.slice(0, 4), wide(3, 1, "Main text."), next];
      expect(
        buildPaths(after, wickOutline, config, entry)
          .slice(4)
          .map((u) => u.headings),
      ).toEqual([[], []]);
    });

    it("[EXTRACT-032] gives nothing back when a new chapter starts", () => {
      const chapters = [
        ...wickOutline,
        { title: "Chapter 2: Oils", pdfPage: 4, children: [] },
      ];
      expect(paths([next], chapters).at(-1)).toEqual([]);
      expect(
        paths(
          [
            wide(4, 1, "OILS", {
              role: "H1",
              font: "FixtureHeading",
              size: 24,
            }),
            next,
          ],
          chapters,
        ).at(-1),
      ).toEqual(["Oils"]);
    });
  });

  describe("a panel nearly as wide as the main flow beside it", () => {
    const line = { font: "FixtureHeading", size: 12 };
    const panel = (n: number, text: string, extra: Partial<Unit> = {}): Unit =>
      wide(3, n, text, { bbox: [0, 300, 230, 380], ...extra });
    const main = [
      wide(3, 1, "WICK CARE", { role: "H1", font: "FixtureHeading", size: 16 }),
      wide(3, 1, BODY),
      wide(3, 1, "TRIMMING", line),
      wide(3, 1, BODY),
    ];
    const next = wide(4, 1, "The trimming text goes on over the page.");
    const last = (us: Unit[]): string[] | undefined =>
      buildPaths(us, wickOutline, config, entry).at(-1)?.headings;

    it("[EXTRACT-032] gives the main flow its levels back at the page break when it is the last thing read on its page", () => {
      expect(
        last([
          ...main,
          panel(2, "SOOT NOTES", line),
          panel(2, "Soot gathers."),
          next,
        ]),
      ).toEqual(["Wick Care", "Trimming"]);
    });

    it("[EXTRACT-032] gives back the levels open before its first text, over several Sects and text in no numbered Sect", () => {
      const loose = panel(2, "GRIMY");
      delete loose.sect;
      expect(
        last([
          ...main,
          panel(2, "SOOT NOTES", line),
          loose,
          panel(2, "ASH NOTES", line),
          panel(3, "EMBER NOTES", line),
          panel(3, "Embers glow."),
          next,
        ]),
      ).toEqual(["Wick Care", "Trimming"]);
    });

    it("[EXTRACT-032] gives the levels back when text in no numbered Sect is read after it on its page", () => {
      const loose = panel(2, "GRIMY");
      delete loose.sect;
      expect(
        last([
          ...main,
          panel(2, "SOOT NOTES", line),
          panel(2, "Soot gathers."),
          loose,
          next,
        ]),
      ).toEqual(["Wick Care", "Trimming"]);
    });

    it("[EXTRACT-032] keeps its heading as a level once main-flow text is read after it", () => {
      expect(
        last([
          ...main,
          panel(2, "SOOT NOTES", line),
          panel(2, "Soot gathers."),
          wide(3, 1, "Main text read after the panel."),
          next,
        ]),
      ).toEqual(["Wick Care", "Soot Notes"]);
    });

    it("[EXTRACT-032] is a margin Sect, whose heading ends with it, when it is exactly 0.6 x the main flow's width", () => {
      const edge = { bbox: [50, 300, 230, 380] } satisfies Partial<Unit>;
      expect(
        last([
          ...main,
          panel(2, "SOOT NOTES", { ...line, ...edge }),
          panel(2, "Soot gathers.", edge),
          wide(3, 1, "Main text read after the panel."),
        ]),
      ).toEqual(["Wick Care"]);
    });
  });

  it("[EXTRACT-032] a heading in a margin Sect set smaller than the Sect's open heading, with no outline node, is a level under it", () => {
    const lampOutline: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [{ title: "Wick Care", pdfPage: 3, children: [] }],
      },
    ];
    const sub = { role: "H3", font: "FixtureSub", size: 10 };
    const us = [
      wide(3, 1, "WICK CARE", { role: "H1", font: "FixtureHeading", size: 16 }),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      narrow(3, 2, "TRIMMING NOTES", { font: "FixtureHeading", size: 12 }),
      narrow(3, 2, "Each wick is trimmed to its own length."),
      narrow(3, 2, "Short Wick", sub),
      narrow(3, 2, "Trim it to a finger's width."),
      narrow(3, 2, "Long Wick", sub),
      narrow(3, 2, "Trim it to a palm's width."),
      wide(4, 1, "The wick care text goes on over the page."),
    ];
    const placed = buildPaths(us, lampOutline, config, entry);
    expect(placed.map((u) => u.headings)).toEqual([
      ["Wick Care"],
      ["Wick Care"],
      ["Wick Care"],
      ["Wick Care"],
      ["Wick Care"],
      ["Wick Care", "Trimming Notes"],
      ["Wick Care", "Trimming Notes"],
      ["Wick Care", "Trimming Notes", "Short Wick"],
      ["Wick Care", "Trimming Notes", "Short Wick"],
      ["Wick Care", "Trimming Notes", "Long Wick"],
      ["Wick Care", "Trimming Notes", "Long Wick"],
      ["Wick Care"],
    ]);
  });

  describe("a margin heading is not a subheading of the margin Sect's open heading", () => {
    const lampOutline = (children: OutlineNode[] = []): OutlineNode[] => [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [{ title: "Wick Care", pdfPage: 3, children }],
      },
    ];
    const sub = { role: "H3", font: "FixtureSub" };
    const lead = (): Unit[] => [
      wide(3, 1, "WICK CARE", { role: "H1", font: "FixtureHeading", size: 16 }),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      narrow(3, 2, "TRIMMING NOTES", { font: "FixtureHeading", size: 12 }),
      narrow(3, 2, "Each wick is trimmed to its own length."),
    ];

    it("[EXTRACT-032] one with an outline node is placed at that node", () => {
      const us = [
        ...lead(),
        narrow(3, 2, "Short Wick", { ...sub, size: 10 }),
        narrow(3, 2, "Trim it to a finger's width."),
      ];
      const placed = buildPaths(
        us,
        lampOutline([{ title: "Short Wick", pdfPage: 3, children: [] }]),
        config,
        entry,
      );
      expect(find(placed, "Short Wick")?.heading).toEqual({
        level: 2,
        source: "outline",
      });
      expect(find(placed, "Short Wick")?.headings).toEqual([
        "Wick Care",
        "Short Wick",
      ]);
      expect(find(placed, "Trim it to a finger's width.")?.headings).toEqual([
        "Wick Care",
        "Short Wick",
      ]);
    });

    it("[EXTRACT-032] one set as large as, or larger than, the open margin heading is its sibling", () => {
      for (const size of [12, 14]) {
        const placed = buildPaths(
          [
            ...lead(),
            narrow(3, 2, "Short Wick", { ...sub, size }),
            narrow(3, 2, "Trim it to a finger's width."),
          ],
          lampOutline(),
          config,
          entry,
        );
        expect(find(placed, "Short Wick")?.headings).toEqual([
          "Wick Care",
          "Short Wick",
        ]);
        expect(find(placed, "Trim it to a finger's width.")?.headings).toEqual([
          "Wick Care",
          "Short Wick",
        ]);
      }
    });
  });

  it("[EXTRACT-032] a heading in a second Sect as wide as the main flow's is a level that carries over the page break", () => {
    const us = [
      wide(3, 1, "WICK CARE", { role: "H1", font: "FixtureHeading", size: 16 }),
      wide(3, 1, BODY),
      wide(3, 2, "SOOT LORE", { font: "FixtureHeading", size: 12 }),
      wide(3, 2, "Soot gathers where a wick is trimmed badly."),
      wide(4, 1, "The soot text goes on over the page."),
    ];
    const placed = buildPaths(us, wickOutline, config, entry);
    expect(placed[4]?.headings).toEqual(["Wick Care", "Soot Lore"]);
  });
});

describe("buildPaths unnumbered Sects", () => {
  it("[EXTRACT-032] a Sect sidebar whose Sects carry no ordinal still ends at the page break", () => {
    const us = [
      unit(3, "P", BODY),
      sidebarUnit(3, "LAMP SAFETY", { font: "FixtureSidebar" }),
      sidebarUnit(3, "Never leave a lamp burning."),
      sidebarUnit(4, "Body of the next page."),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[2]?.sidebar).toBe("Lamp Safety");
    expect(placed[3]?.sidebar).toBeUndefined();
  });
});

describe("buildPaths printed order", () => {
  const at = (
    n: number,
    text: string,
    bbox: [number, number, number, number],
    extra: Partial<Unit> = {},
  ): Unit => sidebarUnit(3, text, { sect: n, bbox, ...extra });
  const LONG = "The wick care text runs down both columns of the page.";

  it("[EXTRACT-034] a box read after the main flow is placed before the first main-flow unit printed below it in its column, and the main flow resumes its levels after it", () => {
    const us = [
      at(1, "WICK CARE", [77, 700, 283, 716], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      at(1, LONG, [77, 300, 283, 690]),
      at(1, LONG + " It goes on here.", [301, 300, 506, 560]),
      at(2, "LAMP SAFETY", [301, 670, 506, 682], {
        font: "FixtureSidebar",
        size: 12,
      }),
      at(2, "Never leave a lamp burning.", [301, 600, 506, 665]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed.map((p) => p.text)).toEqual([
      "WICK CARE",
      LONG,
      "LAMP SAFETY",
      "Never leave a lamp burning.",
      LONG + " It goes on here.",
    ]);
    expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
      "Wick Care",
      "Lamp Safety",
    ]);
    expect(find(placed, LONG + " It goes on here.")?.headings).toEqual([
      "Wick Care",
    ]);
    expect(find(placed, LONG + " It goes on here.")?.sidebar).toBeUndefined();
  });

  it("[EXTRACT-034] a box never moves later than it is read, and a box printed beside the main flow's last units stays where it is read", () => {
    const early = [
      at(2, "LAMP SAFETY", [77, 60, 283, 72], {
        font: "FixtureSidebar",
        size: 12,
      }),
      at(2, "Never leave a lamp burning.", [77, 20, 283, 55]),
      at(1, "WICK CARE", [77, 700, 283, 716], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      at(1, LONG, [77, 300, 506, 690]),
    ];
    expect(
      buildPaths(early, outline(), config, entry).map((p) => p.text),
    ).toEqual(early.map((u) => u.text));
    const beside = [
      at(1, "WICK CARE", [301, 700, 506, 716], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      at(1, LONG, [301, 300, 506, 690]),
      at(2, "LAMP SAFETY", [77, 670, 283, 682], {
        font: "FixtureSidebar",
        size: 12,
      }),
      at(2, "Never leave a lamp burning.", [77, 600, 283, 665]),
    ];
    expect(
      buildPaths(beside, outline(), config, entry).map((p) => p.text),
    ).toEqual(beside.map((u) => u.text));
  });

  it("[EXTRACT-034] a box moved before every main-flow unit is still told apart by where it is read: it opens a later Sect, in a box title's face", () => {
    const title = { font: "FixtureHeading", size: 12 };
    const us = [
      at(1, "WICK CARE", [77, 500, 283, 516], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      at(1, LONG, [77, 300, 506, 490]),
      at(1, LONG, [77, 100, 506, 290]),
      at(2, "WICK OVERVIEW", [77, 700, 283, 712], title),
      at(2, "Every lamp has a wick.", [77, 600, 506, 690]),
      at(3, "LAMP SAFETY", [77, 60, 283, 72], title),
      at(3, "Never leave a lamp burning.", [77, 20, 506, 55]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[0]?.text).toBe("WICK OVERVIEW");
    expect(find(placed, "WICK OVERVIEW")?.sidebar).toBe("Wick Overview");
    expect(find(placed, "Every lamp has a wick.")?.sidebar).toBe(
      "Wick Overview",
    );
    expect(find(placed, "WICK CARE")?.headings).toEqual(["Wick Care"]);
    expect(find(placed, "WICK CARE")?.sidebar).toBeUndefined();
  });

  const box = (n: number, page = 3): Unit[] => [
    sidebarUnit(page, "LAMP LORE", {
      sect: n,
      bbox: [86, 680, 224, 692],
      font: "FixtureSidebar",
      size: 12,
    }),
    sidebarUnit(page, "Lamps were once lit by hand.", {
      sect: n,
      bbox: [86, 560, 224, 675],
    }),
  ];
  const stat = (page: number, text: string, top: number): Unit =>
    sidebarUnit(page, `${text} ${LONG}`, {
      sect: 1,
      bbox: [242, top - 9, 538, top],
    });
  const texts = (us: Unit[]): string[] =>
    buildPaths(us, outline(false), config, entry).map((p) =>
      p.text.split(" ").slice(0, 2).join(" "),
    );

  it("[EXTRACT-034] a box printed beside a stat block moves to the end of the stat block's run, never between its lines, and stops at a level band", () => {
    const us = [
      sidebarUnit(3, "WICK GOLEM CREATURE 3", {
        sect: 1,
        bbox: [242, 700, 538, 712],
        size: 12,
      }),
      stat(3, "Perception +9", 690),
      stat(3, "Languages none", 670),
      stat(3, "AC 18", 650),
      sidebarUnit(3, "2ND LEVEL", {
        sect: 1,
        bbox: [242, 500, 300, 512],
        size: 12,
      }),
      stat(3, "After the band", 480),
      ...box(2),
    ];
    expect(texts(us)).toEqual([
      "WICK GOLEM",
      "Perception +9",
      "Languages none",
      "AC 18",
      "LAMP LORE",
      "Lamps were",
      "2ND LEVEL",
      "After the",
    ]);
  });

  it("[EXTRACT-034] a box printed beside an entry's intro moves past every entry the intro leads into, as a family's stat blocks", () => {
    const us = [
      at(1, "WICK GOLEM", [242, 720, 330, 734], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      stat(3, "Golems first", 700),
      stat(3, "Golems later", 660),
      sidebarUnit(3, "WICK GOLEM CREATURE 3", {
        sect: 1,
        bbox: [242, 600, 538, 612],
        size: 12,
      }),
      stat(3, "Perception +9", 590),
      sidebarUnit(3, "ELDER WICK GOLEM CREATURE 6", {
        sect: 1,
        bbox: [242, 560, 538, 572],
        size: 12,
      }),
      stat(3, "Perception +14", 550),
      at(1, "OIL GOLEM", [242, 400, 330, 414], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      ...box(2),
    ];
    expect(texts(us)).toEqual([
      "WICK GOLEM",
      "Golems first",
      "Golems later",
      "WICK GOLEM",
      "Perception +9",
      "ELDER WICK",
      "Perception +14",
      "LAMP LORE",
      "Lamps were",
      "OIL GOLEM",
    ]);
  });

  it("[EXTRACT-034] a box placed right before an entry heading that ends an intro moves past the entry too", () => {
    const us = [
      at(1, "WICK GOLEM", [242, 720, 330, 734], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      stat(3, "Golems first", 708),
      sidebarUnit(3, "WICK GOLEM CREATURE 3", {
        sect: 1,
        bbox: [242, 600, 538, 612],
        size: 12,
      }),
      stat(3, "Perception +9", 590),
      ...box(2),
    ];
    expect(texts(us)).toEqual([
      "WICK GOLEM",
      "Golems first",
      "WICK GOLEM",
      "Perception +9",
      "LAMP LORE",
      "Lamps were",
    ]);
  });

  it("[EXTRACT-034] a stat block's run goes on across the page break: a box beside its continuation moves past it and the entries that follow", () => {
    const us = [
      sidebarUnit(2, "WICK GOLEM CREATURE 3", {
        sect: 1,
        bbox: [242, 100, 538, 112],
        size: 12,
      }),
      stat(2, "Perception +9", 90),
      stat(3, "Melee jaws", 730),
      stat(3, "Critical Success", 690),
      stat(3, "Failure the", 670),
      sidebarUnit(3, "OIL GOLEM CREATURE 5", {
        sect: 1,
        bbox: [242, 500, 538, 512],
        size: 12,
      }),
      stat(3, "Perception +12", 490),
      ...box(2),
    ];
    expect(texts(us)).toEqual([
      "WICK GOLEM",
      "Perception +9",
      "Melee jaws",
      "Critical Success",
      "Failure the",
      "OIL GOLEM",
      "Perception +12",
      "LAMP LORE",
      "Lamps were",
    ]);
  });

  it("[EXTRACT-034] a box in the first column whose title and body are tagged as two Sects keeps them together, apart from the entries of the next column", () => {
    const feat = (name: string, top: number): Unit[] => [
      sidebarUnit(3, `${name} FEAT 4`, {
        sect: 1,
        bbox: [319, top - 12, 538, top],
        size: 12,
      }),
      sidebarUnit(3, "LAMP", {
        sect: 1,
        bbox: [322, top - 24, 360, top - 17],
        role: "TraitLine",
        size: 7,
      }),
      sidebarUnit(3, `${name} body. ${LONG}`, {
        sect: 1,
        bbox: [319, top - 100, 538, top - 27],
      }),
    ];
    const us = [
      ...feat("BRIGHT WICK", 735),
      sidebarUnit(3, "Sample Lamplighter", {
        sect: 2,
        bbox: [146, 711, 241, 724],
        font: "FixtureSidebar",
        size: 13,
      }),
      sidebarUnit(3, "Lamps were once lit by hand.", {
        sect: 3,
        bbox: [97, 560, 291, 698],
      }),
      ...feat("DIM WICK", 600),
    ];
    expect(texts(us)).toEqual([
      "BRIGHT WICK",
      "LAMP",
      "BRIGHT WICK",
      "Sample Lamplighter",
      "Lamps were",
      "DIM WICK",
      "LAMP",
      "DIM WICK",
    ]);
  });

  it("[EXTRACT-034] a box moved to the end of its page ends at the page break, even when the next page opens with a box", () => {
    const us = [
      at(1, "WICK CARE", [242, 720, 330, 734], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      sidebarUnit(3, "WICK GOLEM CREATURE 3", {
        sect: 1,
        bbox: [242, 700, 538, 712],
        size: 12,
      }),
      stat(3, "Perception +9", 690),
      stat(3, "Languages none", 670),
      ...box(2),
      sidebarUnit(4, "OIL NOTES", {
        sect: 2,
        bbox: [86, 700, 224, 712],
        font: "FixtureSidebar",
        size: 12,
      }),
      sidebarUnit(4, "Oil is kept cool.", {
        sect: 2,
        bbox: [86, 600, 224, 695],
      }),
      sidebarUnit(4, "LAMP TABLES", {
        sect: 1,
        bbox: [242, 720, 330, 734],
        role: "H2",
        font: "FixtureHeading",
        size: 16,
      }),
      stat(4, "Tables first", 700),
      stat(4, "Tables later", 400),
      sidebarUnit(4, "WICK NOTES", {
        sect: 3,
        bbox: [86, 500, 224, 512],
        font: "FixtureSidebar",
        size: 12,
      }),
      sidebarUnit(4, "Wicks are trimmed.", {
        sect: 3,
        bbox: [86, 450, 224, 495],
      }),
    ];
    const placed = buildPaths(
      us,
      outline(false, ["Oil Notes", "Wick Notes"]),
      config,
      entry,
    );
    expect(find(placed, "WICK NOTES")?.headings).toEqual([
      "Lamp Tables",
      "Wick Notes",
    ]);
    expect(find(placed, `Tables later ${LONG}`)?.headings).toEqual([
      "Lamp Tables",
    ]);
  });
  it("[EXTRACT-034] boxes placed at the end of a page whose last entry runs onto the next page go before that entry's heading, a later box's Sect-less line included", () => {
    const feat = (page: number, name: string, top: number): Unit[] => [
      sidebarUnit(page, `${name} FEAT 4`, {
        sect: 1,
        bbox: [319, top - 12, 538, top],
        size: 12,
      }),
      sidebarUnit(page, "LAMP", {
        sect: 1,
        bbox: [322, top - 24, 360, top - 17],
        role: "TraitLine",
        size: 7,
      }),
      sidebarUnit(page, `${name} body. ${LONG}`, {
        sect: 1,
        bbox: [319, top - 100, 538, top - 27],
      }),
    ];
    const us = [
      ...feat(3, "BRIGHT WICK", 735),
      ...feat(3, "DIM WICK", 200),
      ...box(2),
      sidebarUnit(3, "LAMP NOTES", {
        sect: 3,
        bbox: [86, 500, 224, 512],
        font: "FixtureSidebar",
        size: 12,
      }),
      sidebarUnit(3, "OIL", {
        bbox: [86, 490, 120, 497],
        role: "TraitLine",
        size: 7,
      }),
      stat(4, "Dim wick goes on", 730),
      ...feat(4, "GLOW WICK", 600),
    ];
    expect(texts(us)).toEqual([
      "BRIGHT WICK",
      "LAMP",
      "BRIGHT WICK",
      "LAMP LORE",
      "Lamps were",
      "LAMP NOTES",
      "OIL",
      "DIM WICK",
      "LAMP",
      "DIM WICK",
      "Dim wick",
      "GLOW WICK",
      "LAMP",
      "GLOW WICK",
    ]);
  });

  it("[EXTRACT-034] a box placed at the end of a page whose stat block runs onto the next page goes before the stat block, after its intro", () => {
    const us = [
      at(1, "WICK GOLEM", [242, 720, 330, 734], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      stat(3, "Golems first", 700),
      stat(3, "Golems later", 660),
      sidebarUnit(3, "WICK GOLEM CREATURE 3", {
        sect: 1,
        bbox: [242, 100, 538, 112],
        size: 12,
      }),
      stat(3, "Perception +9", 90),
      ...box(2),
      stat(4, "Melee jaws", 730),
      stat(4, "Speed 25", 700),
    ];
    expect(texts(us)).toEqual([
      "WICK GOLEM",
      "Golems first",
      "Golems later",
      "LAMP LORE",
      "Lamps were",
      "WICK GOLEM",
      "Perception +9",
      "Melee jaws",
      "Speed 25",
    ]);
  });
  it("[EXTRACT-034] before a stat block that runs onto the next page, a box title tagged as its own Sect goes with its box, and an art caption stays at the page's end", () => {
    const us = [
      at(1, "WICK GOLEM", [242, 760, 330, 774], {
        role: "H1",
        font: "FixtureHeading",
        size: 16,
      }),
      stat(3, "Golems first", 745),
      stat(3, "Golems later", 730),
      sidebarUnit(3, "WICK GOLEM CREATURE 3", {
        sect: 1,
        bbox: [242, 100, 538, 112],
        size: 12,
      }),
      stat(3, "Perception +9", 90),
      sidebarUnit(3, "Sample Golem", {
        sect: 2,
        bbox: [146, 711, 241, 724],
        font: "FixtureSidebar",
        size: 13,
      }),
      sidebarUnit(3, "Lamps were once lit by hand.", {
        sect: 3,
        bbox: [97, 560, 291, 698],
      }),
      sidebarUnit(3, "WICK STATUE", {
        sect: 4,
        bbox: [86, 60, 160, 72],
        font: "FixtureSidebar",
        size: 12,
      }),
      stat(4, "Melee jaws", 730),
    ];
    expect(texts(us)).toEqual([
      "WICK GOLEM",
      "Golems first",
      "Golems later",
      "Sample Golem",
      "Lamps were",
      "WICK GOLEM",
      "Perception +9",
      "WICK STATUE",
      "Melee jaws",
    ]);
  });
});

describe("buildPaths outline sidebar depth", () => {
  /**
   * A chain of printed levels, each an outline node under the last, opened on page 3, with an outline sidebar on page 4
   * either beside the last level (its sibling) or under it (its child).
   */
  const chainOutline = (
    chain: string[],
    box: string,
    as: "sibling" | "child",
    lastPage = 3,
  ): OutlineNode[] => {
    const nodes = chain.map((title, i): OutlineNode => ({
      title,
      pdfPage: i === chain.length - 1 ? lastPage : 3,
      children: [],
    }));
    for (let i = 0; i + 1 < nodes.length; i++)
      nodes[i]?.children.push(nodes[i + 1] as OutlineNode);
    const sidebar: OutlineNode = {
      title: `Sidebar: ${box}`,
      pdfPage: 4,
      children: [],
    };
    (as === "child" ? nodes.at(-1) : nodes.at(-2))?.children.push(sidebar);
    return [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [nodes[0] as OutlineNode],
      },
    ];
  };
  const chainUnits = (chain: string[], box: string, lastPage = 3): Unit[] => [
    ...chain.flatMap((title, i) => [
      heading(
        i === chain.length - 1 ? lastPage : 3,
        `H${String(i + 1)}`,
        title.toUpperCase(),
      ),
      unit(i === chain.length - 1 ? lastPage : 3, "P", BODY),
    ]),
    unit(4, "P", "The text of the last level goes on over the page."),
    sidebarUnit(4, box.toUpperCase(), { font: "FixtureSidebar" }),
    sidebarUnit(4, "Never leave a lamp burning."),
  ];

  // Shaped like Player Core's Magical Traditions and Alternate Ancestry Boosts boxes: no outline sibling of the box starts on its page.
  it.each([
    {
      shape: "a sibling of a level two deep",
      chain: ["Lamp Spells", "Wick Spells", "Casters with Wick Spells"],
      as: "sibling" as const,
    },
    {
      shape: "a sibling of a level one deep",
      chain: ["Lamp Gear", "Lamps", "Improvised Lamps"],
      as: "sibling" as const,
    },
    {
      shape: "a sibling of a level three deep",
      chain: ["Lamp Gear", "Lamps", "Lamp Descriptions", "Martial Lamps"],
      as: "sibling" as const,
    },
    {
      shape: "a child of the open level",
      chain: ["Lamp Intro", "Lamp Creation", "Step 8: Buy Oil"],
      as: "child" as const,
    },
  ])(
    "[EXTRACT-033] an outline sidebar read in a level printed on an earlier page stays under that level ($shape)",
    ({ chain, as }) => {
      const placed = buildPaths(
        chainUnits(chain, "Wick Grades"),
        chainOutline(chain, "Wick Grades", as),
        config,
        entry,
      );
      expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
        ...chain,
        "Wick Grades",
      ]);
    },
  );

  // Shaped like Player Core's Future Clerics box between two deities and Tech Core's Explorer box between two sections.
  it("[EXTRACT-033] an outline sidebar read in a level printed on an earlier page sits beside it when the box's next outline sibling starts on the box's page", () => {
    const chain = ["Lamp Faiths", "Lamp Saints", "The Wick Cycle"];
    const outline = chainOutline(chain, "Wick Grades", "sibling");
    outline[0]?.children[0]?.children[0]?.children.push({
      title: "The Oil Cycle",
      pdfPage: 4,
      children: [],
    });
    const units = [
      ...chainUnits(chain, "Wick Grades"),
      heading(4, "H3", "THE OIL CYCLE"),
      unit(4, "P", "Oil burns slower than tallow."),
    ];
    const placed = buildPaths(units, outline, config, entry);
    expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
      "Lamp Faiths",
      "Lamp Saints",
      "Wick Grades",
    ]);
    expect(
      find(placed, "The text of the last level goes on over the page.")
        ?.headings,
    ).toEqual(chain);
    expect(find(placed, "Oil burns slower than tallow.")?.headings).toEqual([
      "Lamp Faiths",
      "Lamp Saints",
      "The Oil Cycle",
    ]);
  });

  it("[EXTRACT-033] a sidebar node between a box and its next sibling does not count as that sibling: the box stays under the level read on an earlier page", () => {
    const chain = ["Lamp Faiths", "Lamp Saints", "The Wick Cycle"];
    const outline = chainOutline(chain, "Wick Grades", "sibling");
    outline[0]?.children[0]?.children[0]?.children.push({
      title: "Sidebar: Oil Notes",
      pdfPage: 4,
      children: [],
    });
    const placed = buildPaths(
      chainUnits(chain, "Wick Grades"),
      outline,
      config,
      entry,
    );
    expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
      ...chain,
      "Wick Grades",
    ]);
  });

  it("[EXTRACT-033] a box whose next sibling starts on its page stays under an open level that is not its own sibling", () => {
    const outline: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [
          {
            title: "Lamp Top",
            pdfPage: 3,
            children: [
              {
                title: "Lamp Alpha",
                pdfPage: 3,
                children: [{ title: "Lamp Deep", pdfPage: 3, children: [] }],
              },
              {
                title: "Lamp Beta",
                pdfPage: 4,
                children: [
                  { title: "Sidebar: Wick Grades", pdfPage: 4, children: [] },
                  { title: "Lamp Gamma", pdfPage: 4, children: [] },
                ],
              },
            ],
          },
        ],
      },
    ];
    const units = [
      heading(3, "H1", "LAMP TOP"),
      heading(3, "H2", "LAMP ALPHA"),
      heading(3, "H3", "LAMP DEEP"),
      unit(3, "P", BODY),
      unit(4, "P", "The text of the open level goes on over the page."),
      sidebarUnit(4, "WICK GRADES", { font: "FixtureSidebar" }),
      sidebarUnit(4, "Never leave a lamp burning."),
    ];
    const placed = buildPaths(units, outline, config, entry);
    expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
      "Lamp Top",
      "Lamp Alpha",
      "Lamp Deep",
      "Wick Grades",
    ]);
  });

  it("[EXTRACT-033] an outline sidebar beside a level printed on the box's own page sits under the levels above its outline node", () => {
    const chain = [
      "Lamp Intro",
      "Lamp Faiths",
      "Lamp Saints",
      "The Wick Cycle",
    ];
    const placed = buildPaths(
      chainUnits(chain, "Wick Grades", 4),
      chainOutline(chain, "Wick Grades", "sibling", 4),
      config,
      entry,
    );
    expect(find(placed, "WICK GRADES")?.headings).toEqual([
      "Lamp Intro",
      "Lamp Faiths",
      "Lamp Saints",
      "Wick Grades",
    ]);
    expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
      "Lamp Intro",
      "Lamp Faiths",
      "Lamp Saints",
      "Wick Grades",
    ]);
    expect(
      find(placed, "The text of the last level goes on over the page.")
        ?.headings,
    ).toEqual(chain);
  });

  // Shaped like Player Core's Damage Types: a box that is its own page, under a page-title section in the outline.
  const fillOutline: OutlineNode[] = [
    {
      title: "Chapter 1: Lamps",
      pdfPage: 2,
      children: [
        {
          title: "Lamp Care",
          pdfPage: 3,
          children: [
            {
              title: "Oil Care",
              pdfPage: 3,
              children: [
                { title: "Refilling", pdfPage: 3, children: [] },
                {
                  title: "Sidebar: Wick Grades",
                  pdfPage: 4,
                  children: [
                    { title: "Cotton", pdfPage: 4, children: [] },
                    { title: "Linen", pdfPage: 4, children: [] },
                  ],
                },
              ],
            },
            { title: "Wick Trimming", pdfPage: 5, children: [] },
          ],
        },
      ],
    },
  ];
  /** The box's page, then a next page that opens a new section ("ended") or runs on with the section's text. */
  const fillPage = (
    title: [number, number, number, number],
    next: "ended" | "runs on" = "ended",
  ): Unit[] => [
    heading(3, "H1", "LAMP CARE"),
    heading(3, "H2", "OIL CARE"),
    heading(3, "H3", "REFILLING"),
    unit(3, "P", BODY),
    sidebarUnit(4, "WICK GRADES", { sect: 1, size: 12, bbox: title }),
    sidebarUnit(4, "Wicks come in grades.", {
      sect: 1,
      bbox: [142, 699, 441, 708],
    }),
    sidebarUnit(4, "Cotton", { sect: 2, size: 12, bbox: [136, 675, 212, 686] }),
    sidebarUnit(4, "Cotton wicks burn slowly and evenly all night.", {
      sect: 2,
      bbox: [77, 555, 283, 672],
    }),
    sidebarUnit(4, "Linen", { sect: 2, size: 12, bbox: [369, 639, 438, 650] }),
    sidebarUnit(4, "Linen wicks burn brightly but need trimming often.", {
      sect: 2,
      bbox: [301, 579, 506, 636],
    }),
    ...(next === "ended"
      ? [heading(5, "H2", "WICK TRIMMING"), unit(5, "P", BODY)]
      : [
          unit(
            5,
            "P",
            "the refilling text goes on, mid-sentence, after the box.",
          ),
        ]),
  ];

  it("[EXTRACT-033] a box that opens its page, titled over the page's middle, and holds every outline node of its page fills the page beside its outline parent", () => {
    const placed = buildPaths(
      fillPage([260, 711, 323, 723]),
      fillOutline,
      config,
      entry,
    );
    expect(find(placed, "WICK GRADES")?.headings).toEqual([
      "Lamp Care",
      "Wick Grades",
    ]);
    expect(
      find(placed, "Cotton wicks burn slowly and evenly all night.")?.headings,
    ).toEqual(["Lamp Care", "Wick Grades", "Cotton"]);
    expect(
      find(placed, "Linen wicks burn brightly but need trimming often.")
        ?.headings,
    ).toEqual(["Lamp Care", "Wick Grades", "Linen"]);
    expect(
      find(placed, "Linen wicks burn brightly but need trimming often.")
        ?.sidebar,
    ).toBe("Wick Grades");
  });

  it("[EXTRACT-033] a box titled in one column of its page does not fill the page", () => {
    const placed = buildPaths(
      fillPage([100, 711, 200, 723]),
      fillOutline,
      config,
      entry,
    );
    expect(find(placed, "WICK GRADES")?.headings).toEqual([
      "Lamp Care",
      "Oil Care",
      "Refilling",
      "Wick Grades",
    ]);
    expect(
      find(placed, "Linen wicks burn brightly but need trimming often.")
        ?.headings,
    ).not.toEqual(["Lamp Care", "Wick Grades", "Linen"]);
  });

  it("[EXTRACT-033] a page-filling box whose section runs on over the next page stays in that section, and still fills its page", () => {
    const placed = buildPaths(
      fillPage([260, 711, 323, 723], "runs on"),
      fillOutline,
      config,
      entry,
    );
    const section = ["Lamp Care", "Oil Care", "Refilling"];
    expect(find(placed, "WICK GRADES")?.headings).toEqual([
      ...section,
      "Wick Grades",
    ]);
    expect(
      find(placed, "Linen wicks burn brightly but need trimming often.")
        ?.headings,
    ).toEqual([...section, "Wick Grades", "Linen"]);
    expect(
      find(placed, "Linen wicks burn brightly but need trimming often.")
        ?.sidebar,
    ).toBe("Wick Grades");
    expect(
      find(placed, "the refilling text goes on, mid-sentence, after the box.")
        ?.headings,
    ).toEqual(section);
  });

  it("[EXTRACT-033] a box is never lifted out of the level placed at its outline parent, even when the printed nesting set that level deeper than the box's node", () => {
    const nodes: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [
          {
            title: "Lamp Intro",
            pdfPage: 3,
            children: [
              {
                title: "Lamp Creation",
                pdfPage: 3,
                children: [
                  { title: "Step 1: Concept", pdfPage: 3, children: [] },
                  {
                    title: "Step 3: Oil",
                    pdfPage: 4,
                    children: [
                      {
                        title: "Sidebar: Wick Sheet",
                        pdfPage: 4,
                        children: [],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    const us = [
      heading(3, "H1", "LAMP INTRO"),
      heading(3, "H2", "LAMP CREATION"),
      heading(3, "H3", "STEP 1: CONCEPT"),
      unit(3, "P", BODY),
      heading(4, "H3", "STEP 3: SELECT A LAMP OIL"),
      unit(4, "P", BODY),
      sidebarUnit(4, "WICK SHEET", { font: "FixtureSidebar" }),
      sidebarUnit(4, "Write the wick down on your sheet."),
    ];
    const placed = buildPaths(us, nodes, config, entry);
    const step = ["Lamp Intro", "Lamp Creation", "Step 3: Select a Lamp Oil"];
    expect(find(placed, BODY, 1)?.headings).toEqual(step);
    expect(
      find(placed, "Write the wick down on your sheet.")?.headings,
    ).toEqual([...step, "Wick Sheet"]);
  });

  // Shaped like Player Core's Lore subcategories box, read inside an action printed under a skill's trained actions.
  const chain = ["Lamp Intro", "Lamp Faiths", "Lamp Saints", "The Wick Cycle"];
  /** The chain with a heading the outline does not list printed under its last level, then the box, then `after`. */
  const interrupted = (after: Unit[]): Unit[] => {
    const us = chainUnits(chain, "Wick Grades", 4);
    const at = us.findIndex(
      (u) => u.text === "The text of the last level goes on over the page.",
    );
    us.splice(
      at,
      0,
      heading(4, "P", "TEND THE WICK", { size: 14 }),
      unit(4, "P", "Trim the wick before you light it."),
    );
    return [...us, ...after];
  };

  // Shaped like Player Core's Lore subcategories box, which interrupts an action printed under a skill's trained actions.
  it("[EXTRACT-033] an outline sidebar that interrupts the text of a heading the outline does not list, under a level printed on the box's own page, stays in that heading", () => {
    const placed = buildPaths(
      interrupted([unit(4, "P", "Then light the trimmed wick.")]),
      chainOutline(chain, "Wick Grades", "sibling", 4),
      config,
      entry,
    );
    expect(find(placed, "WICK GRADES")?.headings).toEqual([
      ...chain,
      "Tend the Wick",
      "Wick Grades",
    ]);
    expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
      ...chain,
      "Tend the Wick",
      "Wick Grades",
    ]);
    expect(find(placed, "Then light the trimmed wick.")?.headings).toEqual([
      ...chain,
      "Tend the Wick",
    ]);
  });

  it("[EXTRACT-033] a box whose title has no Sect has no end to find: the line after the title is text after the box, so it stays in the heading", () => {
    const plain = (us: Unit[]): Unit[] =>
      us.map((u) => ({ ...u, structPath: ["Document"] }));
    for (const after of [
      [],
      [heading(4, "P", "SNUFF THE WICK", { size: 14 })],
    ]) {
      const placed = buildPaths(
        plain(interrupted(after)),
        chainOutline(chain, "Wick Grades", "sibling", 4),
        config,
        entry,
      );
      expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
        ...chain,
        "Tend the Wick",
        "Wick Grades",
      ]);
    }
  });

  it("[EXTRACT-033] an outline sidebar after the end of such a heading's text on its page sits beside the open level", () => {
    for (const after of [
      [],
      [
        heading(4, "P", "SNUFF THE WICK", { size: 14 }),
        unit(4, "P", "Then light the trimmed wick."),
      ],
    ]) {
      const placed = buildPaths(
        interrupted(after),
        chainOutline(chain, "Wick Grades", "sibling", 4),
        config,
        entry,
      );
      expect(find(placed, "Never leave a lamp burning.")?.headings).toEqual([
        "Lamp Intro",
        "Lamp Faiths",
        "Lamp Saints",
        "Wick Grades",
      ]);
    }
  });
});

describe("buildPaths table-only headings", () => {
  const ol: OutlineNode[] = [
    { title: "Chapter 1: Lamp Feats", pdfPage: 2, children: [] },
  ];
  const table = (pdfPage: number): Unit =>
    unit(pdfPage, "Table", "", {
      cells: [
        ["Feat", "Level"],
        ["Bright Flame", "1"],
      ],
    });
  const feat = (pdfPage: number, text: string): Unit =>
    unit(pdfPage, "P", text, { font: "FixtureHeading", size: 12 });

  // Shaped like Player Core's general and skill feat tables, whose headings title only the tables before the feats.
  it("[EXTRACT-035] a heading whose section holds only tables does not hold the entries printed after the tables", () => {
    const us = [
      heading(2, "P", "LAMP FEATS"),
      unit(2, "P", BODY),
      heading(2, "H2", "GENERAL LAMP FEATS"),
      table(2),
      heading(2, "H2", "LAMP SKILL FEATS"),
      table(2),
      table(3),
      feat(3, "BRIGHT FLAME FEAT 1"),
      unit(3, "P", "You light a lamp with a brighter flame."),
      feat(3, "WICK TRIMMER FEAT 2"),
      unit(3, "P", "You trim wicks quickly."),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(
      placed.filter((p) => p.cells !== undefined).map((p) => p.headings),
    ).toEqual([
      ["Lamp Feats", "General Lamp Feats"],
      ["Lamp Feats", "Lamp Skill Feats"],
      ["Lamp Feats", "Lamp Skill Feats"],
    ]);
    for (const text of [
      "BRIGHT FLAME FEAT 1",
      "You light a lamp with a brighter flame.",
      "WICK TRIMMER FEAT 2",
      "You trim wicks quickly.",
    ]) {
      expect(find(placed, text)?.headings).toEqual(["Lamp Feats"]);
    }
  });

  // Shaped like Galactic Ancestries' feat table printed among the 1st-level feats.
  it("[EXTRACT-035] the entries after a table-only heading take the path open where that heading was read, with the levels it closed", () => {
    const us = [
      heading(2, "P", "LAMP FEATS"),
      unit(2, "P", BODY),
      unit(2, "P", "1ST LEVEL", { font: "FixtureLevel" }),
      feat(2, "BRIGHT FLAME FEAT 1"),
      unit(2, "P", "You light a lamp with a brighter flame."),
      heading(2, "H2", "LAMP FEAT SUMMARY"),
      table(2),
      feat(3, "WICK TRIMMER FEAT 1"),
      unit(3, "P", "You trim wicks quickly."),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.cells !== undefined)?.headings).toEqual([
      "Lamp Feats",
      "Lamp Feat Summary",
    ]);
    expect(find(placed, "WICK TRIMMER FEAT 1")?.headings).toEqual([
      "Lamp Feats",
      "1st Level",
    ]);
    expect(find(placed, "You trim wicks quickly.")?.headings).toEqual([
      "Lamp Feats",
      "1st Level",
    ]);
  });

  it("[EXTRACT-035] a table-only level under a table-only level closes with it, and the level holding text stays", () => {
    const us = [
      heading(2, "P", "LAMP FEATS"),
      unit(2, "P", BODY),
      heading(2, "H2", "LAMP KINDS"),
      table(2),
      heading(2, "H3", "WICK KINDS", { size: 12 }),
      table(2),
      feat(3, "BRIGHT FLAME FEAT 1"),
      unit(3, "P", "You light a lamp with a brighter flame."),
    ];
    const nested: OutlineNode[] = [
      {
        title: "Chapter 1: Lamp Feats",
        pdfPage: 2,
        children: [
          {
            title: "Lamp Kinds",
            pdfPage: 2,
            children: [{ title: "Wick Kinds", pdfPage: 2, children: [] }],
          },
        ],
      },
    ];
    const placed = buildPaths(us, nested, config, entry);
    expect(
      placed.filter((p) => p.cells !== undefined).map((p) => p.headings),
    ).toEqual([
      ["Lamp Feats", "Lamp Kinds"],
      ["Lamp Feats", "Lamp Kinds", "Wick Kinds"],
    ]);
    expect(find(placed, "BRIGHT FLAME FEAT 1")?.headings).toEqual([
      "Lamp Feats",
    ]);
    expect(
      find(placed, "You light a lamp with a brighter flame.")?.headings,
    ).toEqual(["Lamp Feats"]);
  });

  it("[EXTRACT-035] a chapter level holding only tables is never closed by the entries after them", () => {
    const placed = buildPaths(
      [
        heading(2, "P", "LAMP FEATS"),
        table(2),
        feat(3, "BRIGHT FLAME FEAT 1"),
        unit(3, "P", "You light a lamp with a brighter flame."),
      ],
      ol,
      config,
      entry,
    );
    expect(find(placed, "BRIGHT FLAME FEAT 1")?.headings).toEqual([
      "Lamp Feats",
    ]);
    expect(
      find(placed, "You light a lamp with a brighter flame.")?.headings,
    ).toEqual(["Lamp Feats"]);
  });

  it("[EXTRACT-035] a heading whose section holds text as well as tables holds the entries after them, and a heading over tables still holds text printed after them", () => {
    const withText = [
      heading(2, "P", "LAMP FEATS"),
      unit(2, "P", BODY),
      heading(2, "H2", "LAMP SKILL FEATS"),
      unit(2, "P", "These feats need a lit lamp."),
      table(2),
      feat(3, "BRIGHT FLAME FEAT 1"),
      unit(3, "P", "You light a lamp with a brighter flame."),
    ];
    expect(
      find(buildPaths(withText, ol, config, entry), "BRIGHT FLAME FEAT 1")
        ?.headings,
    ).toEqual(["Lamp Feats", "Lamp Skill Feats"]);
    const textAfter = [
      heading(2, "P", "LAMP FEATS"),
      unit(2, "P", BODY),
      heading(2, "H2", "LAMP SKILL FEATS"),
      table(2),
      unit(2, "P", "Each feat in the table is described below."),
    ];
    expect(
      find(
        buildPaths(textAfter, ol, config, entry),
        "Each feat in the table is described below.",
      )?.headings,
    ).toEqual(["Lamp Feats", "Lamp Skill Feats"]);
  });

  describe("before a struct heading", () => {
    const items: OutlineNode[] = [
      {
        title: "Chapter 1: Lamp Feats",
        pdfPage: 2,
        children: [{ title: "Wick Items", pdfPage: 2, children: [] }],
      },
    ];
    const title = heading(2, "P", "WICK ITEMS", { size: 12 });
    const after = (
      between: Unit[],
      role = "H1",
      size = 14,
    ): string[] | undefined =>
      buildPaths(
        [
          heading(2, "P", "LAMP FEATS"),
          unit(2, "P", BODY),
          ...between,
          heading(2, role, "WICK SECTION", { size }),
          unit(2, "P", BODY),
        ],
        items,
        config,
        entry,
      ).at(-1)?.headings;
    const beside = ["Lamp Feats", "Wick Section"];
    const under = ["Lamp Feats", "Wick Items", "Wick Section"];

    // Shaped like Tech Core's item sections, each printed after a table with a smaller title of the section's name.
    it("[EXTRACT-035] a larger struct heading closes the levels that hold only tables", () => {
      expect(after([title, table(2)])).toEqual(beside);
      expect(after([title, table(2)], "H3", 12.5)).toEqual(beside);
      expect(
        after([
          title,
          table(2),
          heading(2, "P", "WICK KINDS", { size: 11 }),
          table(2),
        ]),
      ).toEqual(beside);
    });

    it("[EXTRACT-035] a heading of the title's size or smaller, or one with no heading tag, does not close it", () => {
      expect(after([title, table(2)], "H1", 12)).toEqual(under);
      expect(after([title, table(2)], "H1", 11)).toEqual(under);
      expect(after([title, table(2)], "P", 14)).toEqual(under);
    });

    it("[EXTRACT-035] a level that holds text, itself or in a level under it, or nothing yet stays open", () => {
      const text = unit(2, "P", BODY);
      expect(after([title, text])).toEqual(under);
      expect(after([title, text, table(2)])).toEqual(under);
      expect(after([title, table(2), text])).toEqual(under);
      expect(after([title])).toEqual(under);
      expect(
        after([
          title,
          table(2),
          heading(2, "P", "WICK KINDS", { size: 11 }),
          text,
        ])?.slice(0, 2),
      ).toEqual(["Lamp Feats", "Wick Items"]);
    });

    it("[EXTRACT-035] a heading that closes its own table's title holds the subheadings after it", () => {
      expect(
        buildPaths(
          [
            heading(2, "P", "LAMP FEATS"),
            unit(2, "P", BODY),
            title,
            table(2),
            heading(2, "H1", "WICK ITEMS", { size: 14 }),
            unit(2, "P", BODY),
            heading(2, "H2", "WICK CARE", { size: 11 }),
            unit(2, "P", BODY),
          ],
          items,
          config,
          entry,
        ).at(-1)?.headings,
      ).toEqual(["Lamp Feats", "Wick Items", "Wick Care"]);
    });

    it("[EXTRACT-035] a chapter level that holds only tables stays open", () => {
      expect(
        buildPaths(
          [
            heading(2, "P", "WICK APPENDIX", { size: 12 }),
            table(2),
            heading(2, "H1", "WICK SECTION", { size: 14 }),
          ],
          items,
          config,
          entry,
        ).at(-1)?.headings,
      ).toEqual(["Wick Appendix", "Wick Section"]);
    });

    it("[EXTRACT-035] [EXTRACT-032] a heading in a margin Sect does not close a level outside it", () => {
      const main = (u: Unit, top: number): Unit => ({
        ...u,
        structPath: ["Document", "Sect"],
        sect: 1,
        bbox: [50, top - 40, 300, top],
      });
      const margin = (u: Unit, top: number): Unit => ({
        ...u,
        structPath: ["Document", "Sect"],
        sect: 2,
        bbox: [320, top - 20, 420, top],
      });
      const placed = buildPaths(
        [
          main(heading(2, "P", "LAMP FEATS"), 900),
          main(unit(2, "P", BODY.repeat(3)), 850),
          main(title, 800),
          main(table(2), 750),
          margin(heading(2, "H1", "WICK SAFETY", { size: 14 }), 600),
          margin(unit(2, "P", "Never leave a wick burning."), 570),
        ],
        items,
        config,
        entry,
      );
      expect(find(placed, "WICK SAFETY")?.headings).toEqual([
        "Lamp Feats",
        "Wick Items",
        "Wick Safety",
      ]);
    });
  });
});

describe("buildPaths derived roles", () => {
  it("[EXTRACT-018] a FAQ item set in a heading font is not a path level", () => {
    const us = [
      heading(2, "H1", "FAQ"),
      unit(2, "FaqItem", "Can a lamp glow?\nYes it can.", {
        font: "FixtureHeading",
        size: 10,
      }),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed[1]?.heading).toBeUndefined();
    expect(placed[1]?.headings).toEqual(["Faq"]);
  });
});

describe("buildPaths letter-spaced headings", () => {
  it("[EXTRACT-030] a heading printed with a space between every letter is one word; other headings keep their spaces", () => {
    const us = [
      heading(2, "P", "L A N T E R N"),
      unit(2, "P", BODY),
      heading(2, "P", "A B"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed[0]?.text).toBe("LANTERN");
    expect(placed[1]?.headings).toEqual(["Lantern"]);
    expect(placed[3]?.headings).toEqual(["A B"]);
    expect(placed[2]?.text).toBe("A B");
  });
});

describe("buildPaths glyph tokens in headings", () => {
  it("[EXTRACT-030] glyph tokens are not path levels; they go to actions, and a trailing TO or OR goes with them", () => {
    const us = [
      heading(2, "P", "LIGHT LAMP [one-action]"),
      unit(2, "P", BODY),
      heading(2, "P", "TRIM WICK [one-action] TO [three-actions]"),
      unit(2, "P", BODY),
      heading(2, "P", "SNUFF FLAME[reaction]"),
      heading(2, "P", "DIM WICK [one-action]TO[three-actions]"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed[1]?.headings).toEqual(["Light Lamp"]);
    expect(placed[0]?.actions).toEqual(["one-action"]);
    expect(placed[3]?.headings).toEqual(["Trim Wick"]);
    expect(placed[2]?.actions).toEqual(["one-action", "three-actions"]);
    expect(placed[4]?.headings).toEqual(["Snuff Flame"]);
    expect(placed[4]?.actions).toEqual(["reaction"]);
    expect(placed[0]?.text).toBe("LIGHT LAMP [one-action]");
    expect(placed[5]?.headings).toEqual(["Dim Wick"]);
    expect(placed[5]?.actions).toEqual(["one-action", "three-actions"]);
  });

  it.each([
    ["LAMP CARE Page 102", "Lamp Care"],
    ["LAMP CARE (page 7)", "Lamp Care"],
    ["LAMP CARE(PAGE 7)", "Lamp Care"],
    ["PAGE 102", "Page 102"],
    ["(PAGE 102)", "(Page 102)"],
    ["PAGE 7 NOTES", "Page 7 Notes"],
    ["LAMP CARE PAGE SEVEN", "Lamp Care Page Seven"],
    ["LAMP RAMPAGE 7", "Lamp Rampage 7"],
  ])(
    "[EXTRACT-030] the level of a heading %s is %s, and its text is as printed",
    (text, name) => {
      const placed = buildPaths(
        [heading(2, "P", text), unit(2, "P", BODY)],
        [],
        config,
        entry,
      );
      expect(placed.map((p) => p.headings)).toEqual([[name], [name]]);
      expect(placed[0]?.text).toBe(text);
    },
  );

  it("[EXTRACT-010] [EXTRACT-030] a title wrapped over stacked lines is one path level", () => {
    const line = (text: string, y: number, x0 = 200): Unit =>
      heading(2, "P", text, { size: 22, bbox: [x0, y, x0 + 150, y + 22] });
    const us = [
      line("Quiet", 432),
      line("Lanterns", 408, 180),
      unit(2, "P", BODY),
      line("Glow", 300),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Quiet Lanterns"],
      ["Quiet Lanterns"],
      ["Glow"],
      ["Glow"],
    ]);
    expect(placed[0]?.text).toBe("Quiet Lanterns");
    expect(placed[0]?.bbox).toEqual([180, 408, 350, 454]);
  });

  it("[EXTRACT-010] [EXTRACT-030] lines 0.6 sizes apart are one title", () => {
    const line = (text: string, y: number): Unit =>
      heading(2, "P", text, { size: 20, bbox: [200, y, 500, y + 20] });
    const placed = buildPaths(
      [
        line("Greetings From", 533),
        line("Quiet Harbor", 509),
        unit(2, "P", BODY),
      ],
      [],
      config,
      entry,
    );
    expect(placed.map((p) => p.headings)).toEqual([
      ["Greetings From Quiet Harbor"],
      ["Greetings From Quiet Harbor"],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a heading followed by a smaller heading, by body text or by a distant heading is not merged", () => {
    const h = (text: string, y: number, size = 22): Unit =>
      heading(2, "P", text, { size, bbox: [100, y, 250, y + size] });
    const sizes = buildPaths(
      [h("Lamp Rooms", 500), h("Wick Care", 480, 16), unit(2, "P", BODY)],
      [],
      config,
      entry,
    );
    expect(sizes.map((p) => p.text)).toEqual(["Lamp Rooms", "Wick Care", BODY]);
    const body = buildPaths(
      [
        h("Lamp Rooms", 500),
        unit(2, "P", BODY, { bbox: [100, 480, 250, 490] }),
        h("Wick Care", 456),
        unit(2, "P", BODY),
      ],
      [],
      config,
      entry,
    );
    expect(body.map((p) => p.headings)).toEqual([
      ["Lamp Rooms"],
      ["Lamp Rooms"],
      ["Wick Care"],
      ["Wick Care"],
    ]);
    const far = buildPaths(
      [h("Lamp Rooms", 500), h("Wick Care", 400), unit(2, "P", BODY)],
      [],
      config,
      entry,
    );
    expect(far.map((p) => p.headings)).toEqual([
      ["Lamp Rooms"],
      ["Wick Care"],
      ["Wick Care"],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] stacked headings that are not titles are not merged: body size, label: value lines, no letters", () => {
    const at = (text: string, y: number, extra: Partial<Unit>): Unit =>
      unit(2, "P", text, {
        bbox: [100, y, 250, y + (extra.size ?? 10)],
        ...extra,
      });
    const sub = buildPaths(
      [
        at("Lamp Tongues", 500, { role: "H2" }),
        at("Wick Signs", 487, { role: "H2" }),
        unit(2, "P", BODY),
      ],
      [],
      config,
      entry,
    );
    expect(sub.map((p) => p.text)).toEqual([
      "Lamp Tongues",
      "Wick Signs",
      BODY,
    ]);
    const title = { font: "FixtureHeading", size: 16 };
    const labels = buildPaths(
      [
        at("Lamp Keeper: Ada", 500, title),
        at("Wicks: Four", 480, title),
        unit(2, "P", BODY),
      ],
      [],
      config,
      entry,
    );
    expect(labels.map((p) => p.text)).toEqual([
      "Lamp Keeper: Ada",
      "Wicks: Four",
      BODY,
    ]);
    const callouts = buildPaths(
      [at("3 4", 500, title), at("5 6", 480, title), unit(2, "P", BODY)],
      [],
      config,
      entry,
    );
    expect(callouts.map((p) => p.text)).toEqual(["3 4", "5 6", BODY]);
  });
});

describe("buildPaths chapter levels", () => {
  it("[EXTRACT-010] [EXTRACT-030] a chapter title page printed with its label is the chapter level, and every section under it keeps that level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [
          { title: "Glowmoths", pdfPage: 2, children: [] },
          { title: "Oil", pdfPage: 3, children: [] },
        ],
      },
      { title: "Chapter 2: Wicks", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(2, "P", "LAMPS CHAPTER 1:"),
      heading(2, "H1", "GLOWMOTHS"),
      unit(2, "P", BODY),
      heading(3, "P", "OIL"),
      unit(3, "P", BODY),
      heading(3, "H1", "SNUFFERS"),
      unit(3, "P", BODY),
      heading(4, "P", "WICKSCHAPTER 2:"),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"],
      ["Lamps", "Glowmoths"],
      ["Lamps", "Glowmoths"],
      ["Lamps", "Oil"],
      ["Lamps", "Oil"],
      ["Lamps", "Oil", "Snuffers"],
      ["Lamps", "Oil", "Snuffers"],
      ["Wicks"],
      ["Wicks"],
    ]);
    expect(placed[0]?.text).toBe("LAMPS CHAPTER 1:");
  });

  it("[EXTRACT-010] [EXTRACT-030] a chapter whose title is not printed has no chapter level; front and back matter have none", () => {
    const ol: OutlineNode[] = [
      {
        title: "Frontmatter",
        pdfPage: 1,
        children: [{ title: "Credits", pdfPage: 1, children: [] }],
      },
      {
        title: "Lamp Ports",
        pdfPage: 2,
        children: [
          { title: "Harbor", pdfPage: 2, children: [] },
          { title: "Quay", pdfPage: 3, children: [] },
        ],
      },
      { title: "Backmatter", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(1, "H1", "CREDITS"),
      unit(1, "P", BODY),
      heading(2, "H1", "HARBOR"),
      unit(2, "P", BODY),
      heading(3, "H1", "QUAY"),
      heading(3, "H2", "PIER"),
      unit(3, "P", BODY),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Credits"],
      ["Credits"],
      ["Harbor"],
      ["Harbor"],
      ["Quay"],
      ["Quay", "Pier"],
      ["Quay", "Pier"],
      [],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a chapter's title printed after its first pages, as its own outline child, is the chapter level from there on", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 2,
        children: [
          { title: "Preface", pdfPage: 2, children: [] },
          { title: "Lamps", pdfPage: 4, children: [] },
          { title: "Lamplighter", pdfPage: 5, children: [] },
        ],
      },
    ];
    const us = [
      heading(2, "H1", "PREFACE"),
      unit(2, "P", BODY),
      heading(4, "P", "LAMPS"),
      heading(5, "P", "LAMPLIGHTER"),
      unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Preface"],
      ["Preface"],
      ["Lamps"],
      ["Lamps", "Lamplighter"],
      ["Lamps", "Lamplighter"],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a labelled outline node inside a chapter that repeats another chapter's name, as a list of the book's chapters does, is not a chapter", () => {
    const ol: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [
          {
            title: "Using the Book",
            pdfPage: 3,
            children: [
              { title: "Chapter 1: Lamps", pdfPage: 3, children: [] },
              { title: "Chapter 2: Wicks", pdfPage: 3, children: [] },
            ],
          },
          { title: "Snuffers", pdfPage: 4, children: [] },
        ],
      },
      { title: "Chapter 2: Wicks", pdfPage: 5, children: [] },
    ];
    const us = [
      heading(2, "P", "LAMPS CHAPTER 1:"),
      heading(3, "H1", "USING THE BOOK"),
      heading(3, "H2", "CHAPTER 2: WICKS"),
      unit(3, "P", BODY),
      heading(4, "H1", "SNUFFERS"),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(2).map((p) => p.headings)).toEqual([
      ["Lamps", "Using the Book", "Wicks"],
      ["Lamps", "Using the Book", "Wicks"],
      ["Lamps", "Snuffers"],
      ["Lamps", "Snuffers"],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] where the outline labels chapters, an unlabelled top-level node is not a chapter and a title page that is not a chapter nests under its chapter", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamp Book",
        pdfPage: 2,
        children: [
          {
            title: "Chapter 1: Lamps",
            pdfPage: 2,
            children: [
              {
                title: "Glowmoths",
                pdfPage: 3,
                children: [{ title: "Moth Lore", pdfPage: 3, children: [] }],
              },
            ],
          },
        ],
      },
      { title: "Glossary", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(2, "P", "LAMPS CHAPTER 1:"),
      heading(3, "P", "GLOWMOTHS"),
      heading(3, "H1", "MOTH LORE"),
      unit(3, "P", BODY),
      heading(4, "H1", "GLOSSARY"),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"],
      ["Lamps", "Glowmoths"],
      ["Lamps", "Glowmoths", "Moth Lore"],
      ["Lamps", "Glowmoths", "Moth Lore"],
      ["Glossary"],
      ["Glossary"],
    ]);
  });

  it("[EXTRACT-030] an appendix title printed as a styled title starts a new top level even with section headings on its page", () => {
    const ol: OutlineNode[] = [
      {
        title: "Chapter 1: Lamps",
        pdfPage: 2,
        children: [
          {
            title: "Hazard Appendix",
            pdfPage: 3,
            children: [{ title: "List of Hazards", pdfPage: 3, children: [] }],
          },
        ],
      },
      { title: "Chapter 2: Wicks", pdfPage: 5, children: [] },
    ];
    const us = [
      heading(3, "P", "HAZARD APPENDIX"),
      heading(3, "H1", "LIST OF HAZARDS"),
      heading(4, "H2", "SMOKE"),
      unit(4, "P", BODY),
      heading(5, "P", "WICKS CHAPTER 2:"),
      unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Hazard Appendix"],
      ["Hazard Appendix", "List of Hazards"],
      ["Hazard Appendix", "List of Hazards", "Smoke"],
      ["Hazard Appendix", "List of Hazards", "Smoke"],
      ["Wicks"],
      ["Wicks"],
    ]);
  });
});

describe("buildPaths sentences and body text in heading tags", () => {
  const guide: OutlineNode[] = [
    {
      title: "Chapter 1: Lamp Guide",
      pdfPage: 2,
      children: [{ title: "Lamp Moths", pdfPage: 2, children: [] }],
    },
  ];
  const AFTER = "They gather around it until the morning.";
  const placedWith = (line: Unit): Placed[] =>
    buildPaths(
      [
        heading(2, "P", "LAMP GUIDE"),
        heading(2, "H1", "LAMP MOTHS"),
        unit(2, "P", BODY),
        line,
        unit(2, "P", AFTER),
      ],
      guide,
      config,
      entry,
    );
  const isText = (line: Unit): void => {
    const placed = placedWith(line);
    const at = find(placed, line.text);
    expect(at).toBeDefined();
    expect(at?.heading).toBeUndefined();
    expect(at?.role).toBe("P");
    expect(find(placed, AFTER)?.headings).toEqual(["Lamp Guide", "Lamp Moths"]);
  };
  const isHeading = (line: Unit): void => {
    const placed = placedWith(line);
    expect(find(placed, line.text)?.heading).toBeDefined();
    expect(find(placed, AFTER)?.headings).toHaveLength(3);
  };

  it("[EXTRACT-010] a tagged heading of more than 150 characters with a lowercase letter is text", () => {
    isText(heading(2, "H2", `The moths ${"drift and ".repeat(15)}settle`));
    isHeading(heading(2, "H2", `The moths ${"drift and ".repeat(13)}settle`));
    isHeading(heading(2, "H2", `THE MOTHS ${"DRIFT AND ".repeat(15)}SETTLE`));
    isHeading(heading(2, "H2", `Moths ${"o".repeat(144)}`));
    isText(heading(2, "H2", `Moths ${"o".repeat(145)}`));
  });

  it("[EXTRACT-010] a tagged heading with a lowercase letter that ends in one full stop is text", () => {
    isText(heading(2, "H2", "The moths come back at dusk."));
    isHeading(heading(2, "H2", "THE MOTHS COME BACK AT DUSK."));
    isHeading(heading(2, "H2", "GLOW [one-action] INC."));
    isHeading(heading(2, "H2", "Do the moths come back?"));
    isHeading(heading(2, "H2", "The moths come back..."));
    isHeading(heading(2, "H2", "The moths come back…"));
  });

  it("[EXTRACT-010] a tagged heading with a lowercase letter in its page's body font and size is text", () => {
    isText(unit(2, "H3", "Moths at dusk"));
    isHeading(unit(2, "H3", "MOTHS AT DUSK"));
    isHeading(unit(2, "H3", "MOTHS [one-action]"));
    isHeading(unit(2, "H3", "Moths at dusk", { size: 11 }));
    isHeading(unit(2, "H3", "Moths at dusk", { font: "FixtureBold" }));
    const name = "Glow Moth FEAT 3";
    expect(find(placedWith(unit(2, "H3", name)), name)?.role).toBe("H3");
  });

  it("[EXTRACT-010] only a struct heading becomes text: another role keeps its own", () => {
    for (const role of ["TraitLine", "Caption"]) {
      const line = unit(2, role, "The moths come back at dusk.");
      expect(find(placedWith(line), line.text)?.role).toBe(role);
    }
  });

  it("[EXTRACT-010] the body font of a page comes from its text, never from its tagged headings", () => {
    const placed = buildPaths(
      [
        heading(2, "P", "LAMP GUIDE"),
        heading(2, "H1", "LAMP MOTHS"),
        unit(2, "P", BODY),
        unit(3, "H2", "The many moths of the lamp", { font: "FixtureBold" }),
        unit(3, "H2", "The many lamps of the moth", { font: "FixtureBold" }),
      ],
      guide,
      config,
      entry,
    );
    expect(placed.slice(-2).map((p) => p.heading !== undefined)).toEqual([
      true,
      true,
    ]);
  });

  it("[EXTRACT-010] a styled line that is a sentence is text", () => {
    isText(unit(2, "P", "The moths come back at dusk.", { size: 14 }));
    isHeading(unit(2, "P", "THE MOTHS COME BACK AT DUSK.", { size: 14 }));
    isHeading(unit(2, "P", "Do the moths come back?", { size: 14 }));
  });

  it("[EXTRACT-010] [EXTRACT-032] a sentence that opens a Sect after main text is no box title", () => {
    const NOTE = "Never leave a wick burning.";
    const opened = (first: Unit): Placed[] =>
      buildPaths(
        [
          heading(2, "P", "LAMP GUIDE"),
          heading(2, "H1", "LAMP MOTHS"),
          unit(2, "P", BODY),
          { ...first, sect: 2 },
          sidebarUnit(2, NOTE, { sect: 2 }),
        ],
        guide,
        config,
        entry,
      );
    const section = ["Lamp Guide", "Lamp Moths"];
    const dusk = "The moths come back at dusk.";
    for (const line of [
      sidebarUnit(2, dusk, { role: "H2", font: "FixtureHeading", size: 16 }),
      sidebarUnit(2, dusk),
      sidebarUnit(2, dusk, { font: "FixtureSidebar", size: 12 }),
    ]) {
      const placed = opened(line);
      expect(find(placed, dusk)?.heading).toBeUndefined();
      expect(find(placed, dusk)?.headings).toEqual(section);
      expect(find(placed, NOTE)?.headings).toEqual(section);
    }
    expect(
      find(opened(sidebarUnit(2, "Moths at dusk")), NOTE)?.headings,
    ).toEqual([...section, "Moths at Dusk"]);
  });

  it("[EXTRACT-010] [EXTRACT-032] a sentence named by an outline sidebar node is the box's title", () => {
    const dusk = "The moths come back at dusk.";
    const known = structuredClone(guide);
    known[0]?.children[0]?.children.push({
      title: "Sidebar: The Moths Come Back at Dusk.",
      pdfPage: 2,
      children: [],
    });
    const title = { font: "FixtureSidebar", size: 12, sect: 2 };
    for (const line of [
      sidebarUnit(2, dusk, title),
      sidebarUnit(2, dusk, { ...title, role: "H2" }),
    ]) {
      const placed = buildPaths(
        [
          heading(2, "P", "LAMP GUIDE"),
          heading(2, "H1", "LAMP MOTHS"),
          unit(2, "P", BODY),
          line,
          sidebarUnit(2, "Never leave a wick burning.", { sect: 2 }),
        ],
        known,
        config,
        entry,
      );
      expect(find(placed, dusk)?.heading?.source).toBe("outline");
      expect(placed.at(-1)?.headings).toEqual([
        "Lamp Guide",
        "Lamp Moths",
        "The Moths Come Back at Dusk.",
      ]);
    }
  });

  it("[EXTRACT-010] body type is that of most of the page's own text", () => {
    const last = (...us: Unit[]): Placed | undefined =>
      buildPaths(
        [
          heading(2, "P", "LAMP GUIDE"),
          heading(2, "H1", "LAMP MOTHS"),
          unit(2, "P", BODY),
          ...us,
        ],
        guide,
        config,
        entry,
      ).at(-1);
    expect(last(unit(3, "H2", "Moths at dusk"))?.heading).toBeDefined();
    expect(
      last(
        unit(2, "P", "Moths are drawn here.", { size: 11 }),
        unit(2, "H2", "Moths at dusk", { size: 11 }),
      )?.heading,
    ).toBeDefined();
  });
});

describe("buildPaths printed nesting", () => {
  it("[EXTRACT-010] a heading printed like a level on the path is that level's sibling, whatever the outline nests", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamplighter",
        pdfPage: 2,
        children: [
          {
            title: "Class Features",
            pdfPage: 2,
            children: [
              {
                title: "Lamplighter Feats",
                pdfPage: 2,
                children: [
                  { title: "Bright Tongue (19th)", pdfPage: 3, children: [] },
                ],
              },
            ],
          },
        ],
      },
    ];
    const us = [
      heading(2, "H1", "CLASS FEATURES"),
      heading(2, "H2", "LAMPLIGHTER FEATS"),
      unit(2, "P", BODY),
      heading(3, "H2", "BRIGHT TONGUE 19TH"),
      unit(3, "P", BODY),
      heading(3, "H3", "GLEAM"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(3).map((p) => p.headings)).toEqual([
      ["Class Features", "Bright Tongue"],
      ["Class Features", "Bright Tongue"],
      ["Class Features", "Bright Tongue", "Gleam"],
      ["Class Features", "Bright Tongue", "Gleam"],
    ]);
  });

  it("[EXTRACT-010] a heading printed much larger than a level on the path closes that level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Guide",
        pdfPage: 2,
        children: [
          {
            title: "Reading Entries",
            pdfPage: 2,
            children: [{ title: "Lamplighter", pdfPage: 3, children: [] }],
          },
        ],
      },
    ];
    const us = [
      heading(2, "H1", "READING ENTRIES"),
      unit(2, "P", BODY),
      heading(3, "P", "LAMPLIGHTER"),
      heading(3, "H1", "CLASS FEATURES"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(2).map((p) => p.headings)).toEqual([
      ["Lamplighter"],
      ["Lamplighter", "Class Features"],
      ["Lamplighter", "Class Features"],
    ]);
  });

  describe("a heading a little larger than an open level, with a higher tag", () => {
    const nested = (children: OutlineNode[] = []): OutlineNode[] => [
      {
        title: "Chapter 1: Lamp Guilds",
        pdfPage: 2,
        children: [
          {
            title: "Wickers",
            pdfPage: 2,
            children: [
              {
                title: "Wick Orders",
                pdfPage: 2,
                children: [
                  { title: "Wick Keeper", pdfPage: 3, children: [] },
                  ...children,
                ],
              },
            ],
          },
        ],
      },
    ];
    const guild = [
      heading(2, "P", "LAMP GUILDS"),
      heading(2, "H1", "WICKERS", { size: 20 }),
      unit(2, "P", BODY),
      heading(2, "H2", "WICK ORDERS", { size: 12 }),
      unit(2, "P", BODY),
    ];
    const place = (us: Unit[], ol = nested()): (string[] | undefined)[] =>
      buildPaths([...guild, ...us], ol, config, entry)
        .slice(guild.length)
        .map((p) => p.headings);

    it("[EXTRACT-010] closes that level, even at an outline node under it", () => {
      const at = ["Lamp Guilds", "Wickers", "Wick Keeper"];
      expect(
        place([
          heading(3, "H1", "WICK KEEPER", { size: 12.5 }),
          unit(3, "P", BODY),
        ]),
      ).toEqual([at, at]);
    });

    it("[EXTRACT-010] needs both the size and the tag, and two tagged headings", () => {
      const at = ["Lamp Guilds", "Wickers", "Wick Orders", "Wick Keeper"];
      for (const [role, size] of [
        ["H2", 12.5],
        ["H3", 12.5],
        ["H1", 12],
        ["H1", 11.5],
        ["P", 12.5],
      ] as const)
        expect(
          place([
            heading(3, role, "WICK KEEPER", { size }),
            unit(3, "P", BODY),
          ]),
        ).toEqual([at, at]);
      const styled = guild.map((u) =>
        u.text === "WICK ORDERS" ? { ...u, role: "P" } : u,
      );
      expect(
        buildPaths(
          [...styled, heading(3, "H1", "WICK KEEPER", { size: 12.5 })],
          nested(),
          config,
          entry,
        ).at(-1)?.headings,
      ).toEqual(at);
    });

    it("[EXTRACT-010] [EXTRACT-030] closes no chapter level", () => {
      const placed = buildPaths(
        [
          heading(2, "H2", "LAMP GUILDS", { size: 12 }),
          unit(2, "P", BODY),
          heading(2, "H1", "WICKERS", { size: 12.5 }),
          unit(2, "P", BODY),
        ],
        nested(),
        config,
        entry,
      );
      expect(placed.at(-1)?.headings).toEqual(["Lamp Guilds", "Wickers"]);
      const appendix = units().map((u) =>
        u.text === "HAZARD APPENDIX" ? { ...u, size: 12 } : u,
      );
      expect(
        find(buildPaths(appendix, outline(), config, entry), "LIST OF HAZARDS")
          ?.headings,
      ).toEqual(["Hazard Appendix", "List of Hazards"]);
    });

    it("[EXTRACT-010] closes no outline ancestor placed before its own heading", () => {
      const at = ["Lamp Guilds", "Wickers", "Wick Rites"];
      const rites: OutlineNode = {
        title: "Wick Rites",
        pdfPage: 3,
        children: [{ title: "Wick Vigil", pdfPage: 3, children: [] }],
      };
      const ol = nested();
      ol[0]?.children[0]?.children.push(rites);
      expect(
        place(
          [
            heading(3, "H1", "WICK VIGIL", { size: 12.5 }),
            heading(3, "H2", "WICK RITES", { size: 12 }),
          ],
          ol,
        )[0],
      ).toEqual([...at, "Wick Vigil"]);
    });

    it("[EXTRACT-010] [EXTRACT-032] closes nothing in the main flow when it is in a box", () => {
      const section = ["Lamp Guilds", "Wickers", "Wick Orders"];
      const box = (title: Unit, ol = nested()): (string[] | undefined)[] =>
        place(
          [
            title,
            unit(2, "P", "Never leave a wick burning.", { sect: 2 }),
            unit(3, "P", "The orders meet when the lamps go out."),
          ],
          ol,
        );
      const known = nested([
        { title: "Sidebar: Wick Safety", pdfPage: 2, children: [] },
      ]);
      const safety = heading(2, "H1", "WICK SAFETY", { size: 12.5, sect: 2 });
      expect(box(safety, known)).toEqual([
        [...section, "Wick Safety"],
        [...section, "Wick Safety"],
        section,
      ]);
      expect(
        box(
          sidebarUnit(2, "WICK SAFETY", {
            role: "H1",
            font: "FixtureSidebar",
            size: 12.5,
            sect: 2,
          }),
        ).at(-1),
      ).toEqual(section);
    });

    it("[EXTRACT-010] [EXTRACT-032] closes nothing outside its margin Sect, but does close a level inside it", () => {
      const main = (u: Unit, top: number): Unit => ({
        ...u,
        structPath: ["Document", "Sect"],
        sect: 1,
        bbox: [50, top - 40, 300, top],
      });
      const margin = (u: Unit, top: number): Unit => ({
        ...u,
        structPath: ["Document", "Sect"],
        sect: u.sect ?? 2,
        bbox: [320, top - 20, 420, top],
      });
      const section = ["Lamp Guilds", "Wickers", "Wick Orders"];
      const beside = (us: Unit[], ol = nested()): (string[] | undefined)[] =>
        buildPaths(
          [
            ...guild.map((u, i) => main(u, 900 - 50 * i)),
            main(unit(2, "P", BODY.repeat(3)), 650),
            ...us.map((u, i) => margin(u, 600 - 30 * i)),
            main(unit(3, "P", BODY), 900),
          ],
          ol,
          config,
          entry,
        )
          .slice(guild.length + 1)
          .map((p) => p.headings);
      const NOTE = unit(2, "P", "Never leave a wick burning.");
      expect(
        beside([heading(2, "H1", "WICK SAFETY", { size: 12.5 }), NOTE]),
      ).toEqual([
        [...section, "Wick Safety"],
        [...section, "Wick Safety"],
        section,
      ]);
      const inside = [
        {
          title: "Wick Safety",
          pdfPage: 2,
          children: [{ title: "Wick Care", pdfPage: 2, children: [] }],
        },
      ];
      expect(
        beside(
          [
            heading(2, "H2", "WICK SAFETY", { size: 11 }),
            NOTE,
            heading(2, "H1", "WICK CARE", { size: 11.5 }),
            NOTE,
          ],
          nested(inside),
        ).slice(-2),
      ).toEqual([[...section, "Wick Care"], section]);
      // Another margin Sect of the page, and the Sect of the same number on the next page.
      for (const [page, sect] of [
        [2, 3],
        [3, 2],
      ] as const)
        expect(
          beside(
            [
              heading(2, "H2", "WICK SAFETY", { size: 11 }),
              NOTE,
              heading(page, "H1", "WICK CARE", { size: 11.5, sect }),
            ],
            nested([
              {
                title: "Wick Safety",
                pdfPage: 2,
                children: [{ title: "Wick Care", pdfPage: page, children: [] }],
              },
            ]),
          ).at(-2),
        ).toEqual([...section, "Wick Safety", "Wick Care"]);
      expect(
        place([
          main(heading(3, "H1", "WICK KEEPER", { size: 12.5 }), 900),
          main(unit(3, "P", BODY), 850),
        ]).at(-1),
      ).toEqual(["Lamp Guilds", "Wickers", "Wick Keeper"]);
    });
  });

  it("[EXTRACT-010] a heading printed again below a level of the same name is its own level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 2,
        children: [
          {
            title: "Lamps",
            pdfPage: 3,
            children: [{ title: "Oil", pdfPage: 3, children: [] }],
          },
        ],
      },
    ];
    const us = [
      heading(2, "P", "LAMPS"),
      unit(2, "P", BODY),
      heading(3, "H1", "LAMPS"),
      unit(3, "P", BODY),
      heading(3, "H1", "OIL"),
      heading(3, "H2", "OIL"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"],
      ["Lamps"],
      ["Lamps", "Lamps"],
      ["Lamps", "Lamps"],
      ["Lamps", "Oil"],
      ["Lamps", "Oil", "Oil"],
      ["Lamps", "Oil", "Oil"],
    ]);
  });

  it("[EXTRACT-010] an outline ancestor's printed heading reached again after its descendant takes the ancestor's level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 1,
        children: [
          {
            title: "Wick Lore",
            pdfPage: 2,
            children: [{ title: "Wick Shapes", pdfPage: 2, children: [] }],
          },
        ],
      },
    ];
    const us = [
      heading(1, "P", "LAMPS"),
      heading(2, "H2", "WICK SHAPES"),
      unit(2, "P", BODY),
      heading(2, "H1", "WICK LORE"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"],
      ["Lamps", "Wick Lore", "Wick Shapes"],
      ["Lamps", "Wick Lore", "Wick Shapes"],
      ["Lamps", "Wick Lore"],
      ["Lamps", "Wick Lore"],
    ]);
  });

  it("[EXTRACT-010] a level closed by a heading of its own style or a larger one is not reopened as a later heading's outline ancestor", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 1,
        children: [
          {
            title: "Reading Entries",
            pdfPage: 2,
            children: [
              {
                title: "Kinds",
                pdfPage: 3,
                children: [
                  {
                    title: "Lamplighter",
                    pdfPage: 3,
                    children: [
                      {
                        title: "Class Features",
                        pdfPage: 3,
                        children: [
                          {
                            title: "Lamplighter Feats",
                            pdfPage: 3,
                            children: [
                              {
                                title: "Skill Boosts (2nd)",
                                pdfPage: 4,
                                children: [],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  { title: "Glowsmith", pdfPage: 5, children: [] },
                ],
              },
            ],
          },
        ],
      },
    ];
    const us = [
      heading(1, "P", "LAMPS"),
      heading(2, "H1", "READING ENTRIES"),
      unit(2, "P", BODY),
      heading(3, "P", "LAMPLIGHTER"),
      heading(3, "H1", "CLASS FEATURES"),
      heading(3, "H2", "LAMPLIGHTER FEATS"),
      unit(3, "P", BODY),
      heading(4, "H2", "WICK FEATS 2ND"),
      unit(4, "P", BODY),
      heading(4, "H2", "SKILL BOOSTS 2ND"),
      unit(4, "P", BODY),
      heading(5, "P", "GLOWSMITH"),
      unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(7).map((p) => p.headings)).toEqual([
      ["Lamps", "Lamplighter", "Class Features", "Wick Feats"],
      ["Lamps", "Lamplighter", "Class Features", "Wick Feats"],
      ["Lamps", "Lamplighter", "Class Features", "Skill Boosts"],
      ["Lamps", "Lamplighter", "Class Features", "Skill Boosts"],
      ["Lamps", "Glowsmith"],
      ["Lamps", "Glowsmith"],
    ]);
  });

  it("[EXTRACT-010] a heading that repeats a level's name is its own level in its own style, so a later heading in that style is its sibling", () => {
    const ol: OutlineNode[] = [
      {
        title: "Guide",
        pdfPage: 2,
        children: [
          {
            title: "Wick Care",
            pdfPage: 3,
            children: [{ title: "Soot Damage", pdfPage: 3, children: [] }],
          },
        ],
      },
    ];
    const caption = (text: string): Unit =>
      heading(3, "P", text, {
        font: "FixtureCaption",
        size: 11,
        structPath: ["Document"],
      });
    const us = [
      unit(2, "P", BODY),
      heading(3, "H1", "WICK CARE"),
      heading(3, "H2", "SOOT DAMAGE"),
      unit(3, "P", BODY),
      caption("SOOT DAMAGE"),
      unit(3, "Table", "", { cells: [["a", "b"]] }),
      caption("WICK FEATURES"),
      unit(3, "Table", "", { cells: [["c", "d"]] }),
    ];
    const placed = buildPaths(
      us,
      ol,
      {
        ...config,
        profiles: {
          ...config.profiles,
          tagged: {
            ...settings,
            styledHeadingFonts: ["FixtureHeading", "FixtureCaption"],
          },
        },
      },
      entry,
    );
    expect(placed.slice(4).map((p) => p.headings)).toEqual([
      ["Wick Care", "Soot Damage", "Soot Damage"],
      ["Wick Care", "Soot Damage", "Soot Damage"],
      ["Wick Care", "Soot Damage", "Wick Features"],
      ["Wick Care", "Soot Damage", "Wick Features"],
    ]);
  });
});
describe("buildPaths outline ancestors", () => {
  const ol = (): OutlineNode[] => [
    {
      title: "Guide",
      pdfPage: 2,
      children: [
        {
          title: "Wick Lore",
          pdfPage: 2,
          children: [
            {
              title: "Wick Shapes",
              pdfPage: 3,
              children: [{ title: "Braided Wicks", pdfPage: 4, children: [] }],
            },
          ],
        },
        { title: "Oil Lore", pdfPage: 5, children: [] },
      ],
    },
  ];

  it("[EXTRACT-010] a heading matched to a deep outline node gets every ancestor level printed as a heading, in its printed wording", () => {
    const us = [
      heading(2, "H1", "WICK LORE"),
      unit(2, "P", BODY),
      unit(3, "P", "WICK SHAPES"),
      unit(3, "P", BODY),
      heading(4, "H3", "BRAIDED WICKS"),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol(), config, entry);
    expect(placed.at(-1)?.headings).toEqual([
      "Wick Lore",
      "Wick Shapes",
      "Braided Wicks",
    ]);
  });

  it("[EXTRACT-010] an outline ancestor with no printed heading is left out of the path", () => {
    const us = [
      heading(2, "H1", "WICK LORE"),
      unit(2, "P", BODY),
      unit(3, "P", BODY),
      heading(4, "H3", "BRAIDED WICKS"),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol(), config, entry);
    expect(placed.at(-1)?.headings).toEqual(["Wick Lore", "Braided Wicks"]);
  });

  it("[EXTRACT-010] a level outside a matched heading's outline branch is not kept above it", () => {
    const us = [
      heading(2, "H1", "OIL LORE"),
      heading(2, "H2", "OIL KINDS"),
      unit(2, "P", BODY),
      unit(3, "P", "WICK LORE"),
      unit(3, "P", "WICK SHAPES"),
      heading(4, "H3", "BRAIDED WICKS"),
      unit(4, "P", BODY),
    ];
    const ol2: OutlineNode[] = [
      {
        title: "Guide",
        pdfPage: 2,
        children: [
          {
            title: "Oil Lore",
            pdfPage: 2,
            children: [{ title: "Oil Kinds", pdfPage: 2, children: [] }],
          },
          {
            title: "Wick Lore",
            pdfPage: 3,
            children: [
              {
                title: "Wick Shapes",
                pdfPage: 3,
                children: [
                  { title: "Braided Wicks", pdfPage: 4, children: [] },
                ],
              },
            ],
          },
        ],
      },
    ];
    const placed = buildPaths(us, ol2, config, entry);
    expect(placed.at(-1)?.headings).toEqual([
      "Wick Lore",
      "Wick Shapes",
      "Braided Wicks",
    ]);
  });

  it("[EXTRACT-010] an unmatched heading gets the printed levels of the outline node it follows and that node's ancestors", () => {
    const us = [
      heading(2, "H1", "WICK LORE"),
      unit(2, "P", BODY),
      unit(3, "P", "WICK SHAPES"),
      unit(3, "P", BODY),
      heading(4, "H3", "THREAD COUNTS"),
      unit(4, "P", BODY),
    ];
    const noDeep = ol();
    (
      ((noDeep[0] as OutlineNode).children[0] as OutlineNode)
        .children[0] as OutlineNode
    ).children = [];
    const placed = buildPaths(us, noDeep, config, entry);
    expect(placed.at(-1)?.headings).toEqual([
      "Wick Lore",
      "Wick Shapes",
      "Thread Counts",
    ]);
  });

  it("[EXTRACT-012] a chapter level printed in capitals only is title case", () => {
    const caps: OutlineNode[] = [
      {
        title: "LAMP CARE",
        pdfPage: 2,
        children: [{ title: "Oil Types", pdfPage: 3, children: [] }],
      },
    ];
    const placed = buildPaths(
      [
        heading(2, "P", "LAMP CARE"),
        heading(3, "H1", "OIL TYPES"),
        unit(3, "P", BODY),
      ],
      caps,
      config,
      entry,
    );
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamp Care"],
      ["Lamp Care", "Oil Types"],
      ["Lamp Care", "Oil Types"],
    ]);
  });
});
describe("buildPaths outline typos", () => {
  const ol: OutlineNode[] = [
    {
      title: "Guide",
      pdfPage: 2,
      children: [
        {
          title: "Lanterrn Care",
          pdfPage: 3,
          children: [{ title: "Trimming", pdfPage: 3, children: [] }],
        },
      ],
    },
  ];

  it("[EXTRACT-010] an outline node whose name is one letter off the printed heading on its page still matches it", () => {
    const us = [
      heading(2, "H1", "GUIDE"),
      unit(2, "P", BODY),
      heading(3, "H1", "LANTERN CARE"),
      unit(3, "P", BODY),
      heading(3, "H2", "TRIMMING"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.at(-1)?.headings).toEqual([
      "Guide",
      "Lantern Care",
      "Trimming",
    ]);
  });

  it("[EXTRACT-010] a name one digit off is not a match", () => {
    const rooms: OutlineNode[] = [
      {
        title: "Guide",
        pdfPage: 2,
        children: [{ title: "Lamp Room 1", pdfPage: 3, children: [] }],
      },
    ];
    const us = [
      heading(2, "H1", "GUIDE"),
      unit(2, "P", BODY),
      heading(3, "H1", "LAMP ROOM 2"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, rooms, config, entry);
    expect(
      placed.find((p) => p.text === "LAMP ROOM 2")?.heading?.source,
    ).not.toBe("outline");
  });

  it("[EXTRACT-010] a short name one letter off is not a match", () => {
    const short: OutlineNode[] = [
      {
        title: "Guide",
        pdfPage: 2,
        children: [{ title: "Oils", pdfPage: 3, children: [] }],
      },
    ];
    const us = [
      heading(2, "H1", "GUIDE"),
      unit(2, "P", BODY),
      heading(3, "H1", "OIL"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, short, config, entry);
    expect(placed.find((p) => p.text === "OIL")?.heading?.source).not.toBe(
      "outline",
    );
  });
});

describe("buildPaths transposed letters and appendix siblings", () => {
  const one = (name: string, printed: string): Placed | undefined => {
    const ol: OutlineNode[] = [
      {
        title: "Guide",
        pdfPage: 2,
        children: [{ title: name, pdfPage: 3, children: [] }],
      },
    ];
    const us = [
      heading(2, "H1", "GUIDE"),
      unit(2, "P", BODY),
      heading(3, "H1", printed),
      unit(3, "P", BODY),
    ];
    return find(buildPaths(us, ol, config, entry), printed);
  };

  it("[EXTRACT-010] two swapped adjacent letters in a name of six letters or more still match the outline node", () => {
    expect(one("Lantren Care", "LANTERN CARE")?.heading?.source).toBe(
      "outline",
    );
  });

  it("[EXTRACT-010] a swap in a key of under six letters is not a match", () => {
    expect(one("Lmap", "LAMP")?.heading?.source).not.toBe("outline");
  });

  it("[EXTRACT-010] a swap in a key with a digit is not a match", () => {
    expect(one("Lamp Rooms 12", "LAMP ROOMS 21")?.heading?.source).not.toBe(
      "outline",
    );
  });

  it("[EXTRACT-010] two swaps are not a match", () => {
    expect(one("Lantren Crae", "LANTERN CARE")?.heading?.source).not.toBe(
      "outline",
    );
  });

  it("[EXTRACT-010] a swap of letters that are not adjacent is not a match", () => {
    expect(one("Lenternn Cara", "LANTERN CARE")?.heading?.source).not.toBe(
      "outline",
    );
    expect(one("Larnten Care", "LANTERN CARE")?.heading?.source).not.toBe(
      "outline",
    );
  });

  const appendices = (sibling: string): OutlineNode[] => [
    {
      title: "Playing the Game",
      pdfPage: 2,
      children: [
        {
          title: "Hazard Appendix",
          pdfPage: 2,
          children: [{ title: "List of Hazards", pdfPage: 3, children: [] }],
        },
        { title: sibling, pdfPage: 4, children: [] },
      ],
    },
  ];

  it.each(["Glossary & Index", "Glossary and Index"])(
    "[EXTRACT-030] a styled title at an outline node (%s) beside a rooted appendix opens its own top level",
    (sibling) => {
      const us = [
        heading(2, "P", "HAZARD APPENDIX"),
        heading(3, "H1", "LIST OF HAZARDS"),
        unit(3, "P", BODY),
        heading(4, "P", "GLOSSARY & INDEX"),
        unit(4, "P", BODY),
      ];
      const placed = buildPaths(us, appendices(sibling), config, entry);
      expect(find(placed, "LIST OF HAZARDS")?.headings).toEqual([
        "Hazard Appendix",
        "List of Hazards",
      ]);
      expect(find(placed, "GLOSSARY & INDEX")?.headings).toEqual([
        "Glossary & Index",
      ]);
      expect(placed.at(-1)?.headings).toEqual(["Glossary & Index"]);
    },
  );

  it("[EXTRACT-030] a struct heading at a sibling node of a rooted appendix stays inside it", () => {
    const us = [
      heading(2, "P", "HAZARD APPENDIX"),
      heading(3, "H1", "LIST OF HAZARDS"),
      unit(3, "P", BODY),
      heading(4, "H1", "GLOSSARY & INDEX"),
      unit(4, "P", BODY),
    ];
    expect(
      find(
        buildPaths(us, appendices("Glossary & Index"), config, entry),
        "GLOSSARY & INDEX",
      )?.headings[0],
    ).toBe("Hazard Appendix");
  });
});

describe("buildPaths printed chapter titles", () => {
  it("[EXTRACT-030] a chapter title printed alone on the page before its outline node is the chapter level from that page", () => {
    const ol: OutlineNode[] = [
      {
        title: "Frontmatter",
        pdfPage: 1,
        children: [{ title: "Credits", pdfPage: 1, children: [] }],
      },
      {
        title: "Lanterns",
        pdfPage: 3,
        children: [{ title: "Glass Lanterns", pdfPage: 3, children: [] }],
      },
    ];
    const us = [
      heading(1, "H1", "CREDITS"),
      unit(1, "P", BODY),
      heading(2, "P", "LANTERNS"),
      unit(2, "P", BODY),
      heading(3, "H1", "GLASS LANTERNS"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Credits"],
      ["Credits"],
      ["Lanterns"],
      ["Lanterns"],
      ["Lanterns", "Glass Lanterns"],
      ["Lanterns", "Glass Lanterns"],
    ]);
    expect(placed[2]?.heading).toEqual({ level: 1, source: "outline" });
  });

  it("[EXTRACT-030] a chapter title printed as the last words of its outline name, two pages early, is the chapter level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Wicks",
        pdfPage: 1,
        children: [{ title: "Snuffers", pdfPage: 1, children: [] }],
      },
      {
        title: "Old Lanterns",
        pdfPage: 4,
        children: [{ title: "Brass", pdfPage: 4, children: [] }],
      },
    ];
    const us = [
      heading(1, "P", "WICKS"),
      heading(1, "H1", "SNUFFERS"),
      unit(1, "P", BODY),
      heading(2, "H1", "LANTERNS"),
      unit(2, "P", BODY),
      unit(3, "P", BODY),
      heading(4, "H1", "BRASS"),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Wicks"],
      ["Wicks", "Snuffers"],
      ["Wicks", "Snuffers"],
      ["Lanterns"],
      ["Lanterns"],
      ["Lanterns"],
      ["Lanterns", "Brass"],
      ["Lanterns", "Brass"],
    ]);
  });

  it("[EXTRACT-030] a chapter's name printed more than two pages early, or beside other headings, is no chapter level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Wicks",
        pdfPage: 1,
        children: [{ title: "Snuffers", pdfPage: 1, children: [] }],
      },
      { title: "Lanterns", pdfPage: 5, children: [] },
    ];
    const us = [
      heading(1, "P", "WICKS"),
      heading(1, "H1", "SNUFFERS"),
      unit(1, "P", BODY),
      heading(2, "P", "LANTERNS"),
      unit(2, "P", BODY),
      unit(3, "P", BODY),
      heading(4, "P", "LANTERNS"),
      heading(4, "H1", "WICK CARE"),
      unit(4, "P", BODY),
      unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    for (const p of placed.filter((x) => x.pdfPage < 5))
      expect(p.headings[0]).toBe("Wicks");
    expect(placed.at(-1)?.headings).toEqual([]);
  });

  it("[EXTRACT-030] a title piece set on the same line as a wrapped title's last line, after body text in reading order, joins that title", () => {
    const ol: OutlineNode[] = [
      { title: "Frontmatter", pdfPage: 1, children: [] },
      {
        title: "Welcome to Lamp Hall!",
        pdfPage: 2,
        children: [{ title: "Getting Lit", pdfPage: 3, children: [] }],
      },
    ];
    const us = [
      unit(1, "P", BODY),
      heading(2, "H1", "WELCOME TO", { size: 20, bbox: [200, 550, 560, 570] }),
      heading(2, "H1", "LAMP", { size: 20, bbox: [120, 516, 390, 537] }),
      unit(2, "P", BODY, { bbox: [40, 300, 280, 500] }),
      unit(2, "P", BODY, { bbox: [300, 300, 560, 500] }),
      heading(2, "H1", "HALL!", { size: 20, bbox: [395, 516, 650, 537] }),
      heading(3, "H1", "GETTING LIT", { size: 20 }),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => [p.text, p.headings])).toEqual([
      [BODY, []],
      ["WELCOME TO LAMP HALL!", ["Welcome to Lamp Hall!"]],
      [BODY, ["Welcome to Lamp Hall!"]],
      [BODY, ["Welcome to Lamp Hall!"]],
      ["GETTING LIT", ["Welcome to Lamp Hall!", "Getting Lit"]],
      [BODY, ["Welcome to Lamp Hall!", "Getting Lit"]],
    ]);
    expect(placed[1]?.bbox).toEqual([120, 516, 650, 570]);
  });

  it("[EXTRACT-030] a title piece on another line, or not just after the title's last line, stays apart", () => {
    const us = [
      heading(2, "H1", "LAMP", { size: 20, bbox: [120, 516, 390, 537] }),
      unit(2, "P", BODY),
      heading(2, "H1", "HALL", { size: 20, bbox: [500, 516, 650, 537] }),
      unit(2, "P", BODY),
      heading(2, "H1", "OIL", { size: 20, bbox: [120, 200, 390, 221] }),
      unit(2, "P", BODY),
      heading(2, "H1", "WICK", { size: 20, bbox: [395, 100, 650, 121] }),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed.filter((p) => p.role === "H1").map((p) => p.text)).toEqual([
      "LAMP",
      "HALL",
      "OIL",
      "WICK",
    ]);
  });
});

describe("buildPaths sheet pages", () => {
  const label = (pdfPage: number, text: string, size = 8): Unit =>
    unit(pdfPage, "MapLabel", text, { structPath: [], size });

  it("[EXTRACT-019] a sheet page that is its own chapter takes its printed title as the chapter level", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 1,
        children: [{ title: "Oil", pdfPage: 1, children: [] }],
      },
      { title: "Lamp Sheet", pdfPage: 2, children: [] },
      { title: "Backmatter", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(1, "P", "LAMPS"),
      heading(1, "H1", "OIL"),
      unit(1, "P", BODY),
      label(2, "Lamp Name"),
      label(2, "Lamp Sheet", 14),
      label(2, "Wick Length"),
      label(3, "Lamp Name"),
      label(3, "Lamp Sheet", 14),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"],
      ["Lamps", "Oil"],
      ["Lamps", "Oil"],
      ["Lamp Sheet"],
      ["Lamp Sheet"],
      ["Lamp Sheet"],
      ["Lamp Sheet"],
      ["Lamp Sheet"],
      [],
    ]);
    const labels = placed.filter((p) => p.role === "MapLabel");
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.every((p) => p.heading === undefined)).toBe(true);
  });

  it("[EXTRACT-019] map labels on a page of a chapter that has a level keep that path", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 1,
        children: [{ title: "Oil", pdfPage: 1, children: [] }],
      },
    ];
    const us = [
      heading(1, "P", "LAMPS"),
      heading(1, "H1", "OIL"),
      unit(1, "P", BODY),
      label(2, "Lamps"),
      label(2, "Wick"),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(3).map((p) => p.headings)).toEqual([
      ["Lamps", "Oil"],
      ["Lamps", "Oil"],
    ]);
  });
  it("[EXTRACT-030] [EXTRACT-019] a map label is never a sidebar title or a path level, whatever its outline node or font", () => {
    const ol: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 1,
        children: [
          { title: "Oil", pdfPage: 1, children: [] },
          { title: "Sidebar: Wick Room", pdfPage: 2, children: [] },
        ],
      },
    ];
    const us = [
      heading(1, "P", "LAMPS"),
      heading(1, "H1", "OIL"),
      unit(1, "P", BODY),
      label(2, "Wick Room"),
      unit(2, "MapLabel", "Lamp Hall", {
        structPath: [],
        font: "FixtureSidebar",
        size: 8,
      }),
      label(2, "Oil Store"),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(
      placed.slice(3).map((p) => [p.headings, p.heading, p.sidebar]),
    ).toEqual([
      [["Lamps", "Oil"], undefined, undefined],
      [["Lamps", "Oil"], undefined, undefined],
      [["Lamps", "Oil"], undefined, undefined],
    ]);
  });
});

describe("buildPaths art captions", () => {
  const ol: OutlineNode[] = [
    {
      title: "Bestiary",
      pdfPage: 2,
      children: [{ title: "Lamp Moths", pdfPage: 2, children: [] }],
    },
  ];
  const statHead = (pdfPage: number, text: string): Unit =>
    unit(pdfPage, "P", text, { font: "FixtureHeading", size: 24 });

  it("[EXTRACT-039] a styled line repeating a stat block's name on its page or the next is an art caption, not a path level", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      unit(2, "P", BODY),
      statHead(2, "GLOW MOTH CREATURE 2"),
      unit(2, "P", BODY),
      statHead(2, "DIM MOTH CREATURE 3"),
      unit(2, "P", BODY),
      statHead(3, "GLOW MOTH"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    const caption = placed.find(
      (p) => p.pdfPage === 3 && p.text === "GLOW MOTH",
    );
    expect(caption?.heading).toBeUndefined();
    expect(caption?.role).toBe("Caption");
    expect(placed.at(-1)?.headings).toEqual(["Lamp Moths"]);
  });

  describe("a styled line before a larger one that opens another Sect", () => {
    const inSect = (n: number, u: Unit, size = u.size): Unit => ({
      ...u,
      sect: n,
      structPath: ["Document", "Sect"],
      size,
    });
    const styled = (n: number, text: string, size: number): Unit =>
      inSect(n, heading(3, "P", text), size);
    const text = (n: number): Unit => inSect(n, unit(3, "P", BODY));
    const read = (us: Unit[], outlined: string[] = []): Placed[] =>
      buildPaths(
        [heading(2, "H1", "LAMP MOTHS"), unit(2, "P", BODY), ...us],
        [
          ...ol,
          ...outlined.map((title) => ({ title, pdfPage: 3, children: [] })),
        ],
        config,
        entry,
      );
    const label = styled(1, "OLD LANTERN", 14);
    const title = styled(2, "WICK ROW", 20);

    it("[EXTRACT-039] is a caption when it is alone in its Sect", () => {
      const placed = read([label, title, text(2)]);
      expect(find(placed, "OLD LANTERN")).toMatchObject({
        role: "Caption",
        caption: true,
      });
      expect(find(placed, "OLD LANTERN")?.heading).toBeUndefined();
      expect(find(placed, "WICK ROW")?.heading).toBeDefined();
      expect(placed.at(-1)?.headings.at(-1)).toBe("Wick Row");
      expect(placed.at(-1)?.headings).not.toContain("Old Lantern");
    });
    it("[EXTRACT-039] is no caption when it is not set in a heading font", () => {
      const plain = inSect(1, unit(3, "P", "OLD LANTERN"), 14);
      const placed = read([plain, title, text(2)]);
      expect(find(placed, "OLD LANTERN")).toBeDefined();
      expect(find(placed, "OLD LANTERN")?.caption).toBeUndefined();
    });
    it.each([
      ["names an outline node", [label, title, text(2)], ["Old Lantern"]],
      ["has text in its Sect", [text(1), label, title, text(2)], []],
      [
        "comes before a title of its own size",
        [label, styled(2, "WICK ROW", 14), text(2)],
        [],
      ],
      [
        "comes before a line inside a Sect opened earlier",
        [text(2), label, title, text(2)],
        [],
      ],
      ["comes before plain text", [label, text(2), title, text(2)], []],
      [
        "is part of a title wrapped over both lines",
        [label, title, text(2)],
        ["Old Lantern Wick Row"],
      ],
      [
        "is the last words of its chapter's title",
        [label, title, text(2)],
        ["The Grand Old Lantern"],
      ],
      [
        "comes before a struct heading",
        [label, inSect(2, heading(3, "H1", "WICK ROW"), 20), text(2)],
        [],
      ],
      [
        "is a struct heading",
        [inSect(1, heading(3, "H2", "OLD LANTERN"), 14), title, text(2)],
        [],
      ],
    ])("[EXTRACT-039] stays a heading when it %s", (_, us, outlined) => {
      const placed = read(us, outlined);
      expect(find(placed, "OLD LANTERN")?.heading).toBeDefined();
      expect(find(placed, "OLD LANTERN")?.caption).toBeUndefined();
    });
  });

  it("[EXTRACT-039] a structural heading repeating a stat block's name stays a heading", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      heading(2, "H2", "GLOW MOTH"),
      statHead(2, "GLOW MOTH CREATURE 2"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "GLOW MOTH")?.heading).toBeDefined();
  });

  it("[EXTRACT-039] a styled line whose next heading is its own stat block is the block's title, not a caption", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      statHead(2, "GLOW MOTH"),
      unit(2, "P", BODY),
      statHead(2, "GLOW MOTH CREATURE 2"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    const title = placed.find((p) => p.text === "GLOW MOTH");
    expect(title?.heading).toBeDefined();
    expect(placed.find((p) => p.text === BODY)?.headings.at(-1)).toBe(
      "Glow Moth",
    );
  });

  it("[EXTRACT-039] a styled line repeating a stat block's name with a trait line directly under it is a heading", () => {
    const placedWith = (traits: Unit["bbox"], role = "TraitLine"): Placed[] =>
      buildPaths(
        [
          heading(2, "H1", "LAMP MOTHS", { size: 24 }),
          statHead(2, "GLOW MOTH CREATURE 2"),
          unit(2, "P", BODY),
          unit(2, "P", "GLOW MOTH", {
            font: "FixtureHeading",
            size: 24,
            bbox: [50, 400, 200, 424],
          }),
          unit(2, role, "COMPANION", { bbox: traits }),
          unit(2, "P", "It follows the light."),
        ],
        ol,
        config,
        entry,
      );
    for (const under of [
      [50, 366, 120, 376],
      [190, 391, 260, 401],
    ] as Unit["bbox"][]) {
      const placed = placedWith(under);
      expect(find(placed, "GLOW MOTH")?.heading).toBeDefined();
      expect(placed.at(-1)?.headings).toEqual(["Lamp Moths", "Glow Moth"]);
    }
    for (const apart of [
      [50, 365, 120, 375],
      [300, 380, 370, 390],
      [10, 380, 40, 390],
      [50, 430, 120, 440],
    ] as Unit["bbox"][]) {
      const placed = placedWith(apart);
      expect(find(placed, "GLOW MOTH")?.role).toBe("Caption");
      expect(placed.at(-1)?.headings).toEqual(["Lamp Moths"]);
    }
    const other = placedWith([50, 380, 120, 390], "P");
    expect(find(other, "GLOW MOTH")?.role).toBe("Caption");
  });

  it("[EXTRACT-039] a styled line repeating a feat's name is not taken for a caption", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      statHead(2, "WICK TRIMMING"),
      statHead(2, "WICK TRIMMING FEAT 1"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(
      placed.find((p) => p.text === "WICK TRIMMING")?.heading,
    ).toBeDefined();
  });

  it("[EXTRACT-039] styled lines ending a page with no text after them, naming entries printed up to two pages before, are art captions", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      statHead(2, "WICK TRIMMING FEAT 1"),
      unit(2, "P", BODY),
      statHead(2, "SNUFFING FEAT 1"),
      unit(2, "P", BODY),
      statHead(2, "GLASS CHIMNEY FEAT 2"),
      unit(2, "P", BODY),
      heading(4, "H2", "TALLOW"),
      unit(4, "P", BODY),
      statHead(4, "WICK TRIMMING"),
      statHead(4, "SNUFFING/GLASS CHIMNEY"),
      statHead(5, "BEESWAX FEAT 3"),
      unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    for (const text of ["WICK TRIMMING", "SNUFFING/GLASS CHIMNEY"])
      expect(placed.find((p) => p.text === text)?.role).toBe("Caption");
    expect(placed.find((p) => p.text === "BEESWAX FEAT 3")?.headings).toEqual([
      "Lamp Moths",
      "Tallow",
    ]);
  });

  it("[EXTRACT-039] a styled line naming an earlier entry stays a heading when text follows it on its page", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      statHead(2, "WICK TRIMMING FEAT 1"),
      unit(2, "P", BODY),
      statHead(3, "WICK TRIMMING"),
      unit(3, "P", "Invented body text under the repeated name."),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(
      placed.find((p) => p.text === "WICK TRIMMING")?.heading,
    ).toBeDefined();
  });

  it("[EXTRACT-039] a styled line ending a page is not a caption when the next entry is its own", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      statHead(2, "WICK TRIMMING FEAT 1"),
      unit(2, "P", BODY),
      statHead(3, "SNUFFING FEAT 1"),
      unit(3, "P", BODY),
      statHead(3, "WICK TRIMMING"),
      statHead(4, "WICK TRIMMING FEAT 2"),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "WICK TRIMMING")?.role).not.toBe(
      "Caption",
    );
  });

  it("[EXTRACT-039] every line of a page-ending caption run is a caption when one of them names an entry printed within two pages after", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      statHead(2, "WICK TRIMMING FEAT 1"),
      unit(2, "P", BODY),
      statHead(2, "CANDLE SNUFFER"),
      statHead(2, "BEESWAX"),
      statHead(3, "HONEYCOMB FEAT 3"),
      unit(3, "P", BODY),
      statHead(3, "BEESWAX FEAT 4"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    for (const text of ["CANDLE SNUFFER", "BEESWAX"])
      expect(placed.find((p) => p.text === text)?.role).toBe("Caption");
  });
  const artOutline: OutlineNode[] = [
    { title: "Contents", pdfPage: 1, children: [] },
    { title: "Chapter 2: Lamp Gear", pdfPage: 2, children: [] },
    { title: "Chapter 3: Lamp Lore", pdfPage: 8, children: [] },
  ];
  const lampTable = (pdfPage: number, column = "Weapon Traits"): Unit =>
    unit(pdfPage, "Table", "", {
      cells: [
        ["Simple Lamp Weapons"],
        ["Weapon", column],
        ["Wick hook", "2"],
        ["Tallow fork", "3"],
      ],
    });

  it("[EXTRACT-039] styled lines naming weapons in a table of the chapter, with no text under them, are art captions and leave the path open above them", () => {
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      heading(3, "H2", "LAMP TRAITS"),
      unit(3, "P", BODY),
      statHead(3, "WICK HOOK"),
      statHead(3, "TALLOW FORK"),
      unit(4, "P", "Bright: an invented trait of lamps."),
      lampTable(7),
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    for (const text of ["WICK HOOK", "TALLOW FORK"])
      expect(placed.find((p) => p.text === text)).toMatchObject({
        role: "Caption",
        caption: true,
        headings: ["Lamp Gear", "Lamp Traits"],
      });
    expect(placed.find((p) => p.text.startsWith("Bright"))?.headings).toEqual([
      "Lamp Gear",
      "Lamp Traits",
    ]);
  });

  it("[EXTRACT-039] a weapon's name above its description, or above a table, is a heading", () => {
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      statHead(3, "WICK HOOK"),
      unit(3, "P", BODY),
      statHead(3, "TALLOW FORK"),
      lampTable(3),
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    for (const text of ["WICK HOOK", "TALLOW FORK"])
      expect(placed.find((p) => p.text === text)?.heading).toBeDefined();
    expect(placed.find((p) => p.text === BODY)?.headings).toEqual([
      "Lamp Gear",
      "Wick Hook",
    ]);
  });

  it("[EXTRACT-039] the name of an entry of the chapter that ends its page is an art caption, with or without weapon names beside it", () => {
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      statHead(3, "WICK HOOK"),
      statHead(3, "REED LAUNCHER"),
      statHead(3, "TALLOW FORK"),
      unit(4, "P", BODY),
      statHead(4, "REED LAUNCHER"),
      lampTable(5),
      statHead(6, "RUSH MOTH CREATURE 1"),
      unit(6, "P", BODY),
      statHead(7, "REED LAUNCHER CREATURE 1"),
      unit(7, "P", BODY),
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    const names = placed.filter(
      (p) => p.pdfPage < 5 && p.text !== "LAMP GEAR" && p.text !== BODY,
    );
    expect(names.map((p) => p.role)).toEqual([
      "Caption",
      "Caption",
      "Caption",
      "Caption",
    ]);
  });

  it("[EXTRACT-039] a weapon's name whose next entry heading is its own entry is a heading", () => {
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      unit(3, "P", BODY),
      statHead(3, "WICK HOOK"),
      lampTable(4),
      statHead(5, "WICK HOOK FEAT 1"),
      unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    expect(placed.find((p) => p.text === "WICK HOOK")?.heading).toBeDefined();
  });

  it("[EXTRACT-039] a styled line with the title of a group of rows in a weapon table is a heading", () => {
    const table = unit(7, "Table", "", {
      cells: [
        ["Weapon", "Damage", "Weapon Traits"],
        ["Simple Lamps"],
        ["Wick hook", "1d4", "—"],
        ["Martial Lamps", "", " "],
        ["Tallow fork", "1d6", ""],
      ],
    });
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      unit(3, "P", BODY),
      statHead(3, "SIMPLE LAMPS"),
      unit(4, "P", "Bright: an invented lamp."),
      statHead(4, "MARTIAL LAMPS"),
      unit(5, "P", "Dim: an invented lamp."),
      statHead(5, "TALLOW FORK"),
      table,
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    const under = (start: string): string[] | undefined =>
      placed.find((p) => p.text.startsWith(start))?.headings;
    expect(under("Bright")).toEqual(["Lamp Gear", "Simple Lamps"]);
    expect(under("Dim")).toEqual(["Lamp Gear", "Martial Lamps"]);
    expect(placed.find((p) => p.text === "TALLOW FORK")?.caption).toBe(true);
  });

  it("[EXTRACT-039] a styled line that ends its page and names a row of any kind of table is an art caption", () => {
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      unit(3, "P", BODY),
      statHead(3, "WICK HOOK"),
      lampTable(4, "Armor Traits"),
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    expect(placed.find((p) => p.text === "WICK HOOK")?.caption).toBe(true);
  });

  it("[EXTRACT-039] a styled line that ends its page and names a row above the header row of a weapon table is an art caption", () => {
    const table = unit(4, "Table", "", {
      cells: [
        ["Reed lamp", "2"],
        ["Weapon", "Weapon Traits"],
        ["Wick hook", "2"],
      ],
    });
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      unit(3, "P", BODY),
      statHead(3, "REED LAMP"),
      table,
      unit(5, "P", BODY),
      statHead(5, "WICK HOOK"),
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    expect(placed.find((p) => p.text === "REED LAMP")?.caption).toBe(true);
    expect(placed.find((p) => p.text === "WICK HOOK")?.caption).toBe(true);
  });

  it("[EXTRACT-039] a styled line that ends its page is an art caption also when only another chapter's table has its name; one with a line and text after it is a heading", () => {
    const us = [
      heading(2, "H1", "LAMP GEAR"),
      lampTable(3),
      statHead(4, "TALLOW FORK"),
      statHead(4, "FORK CARE"),
      unit(4, "P", BODY),
      heading(8, "H1", "LAMP LORE"),
      unit(8, "P", BODY),
      unit(9, "P", BODY),
      statHead(9, "WICK HOOK"),
    ];
    const placed = buildPaths(us, artOutline, config, entry);
    expect(placed.find((p) => p.text === "TALLOW FORK")?.heading).toBeDefined();
    expect(placed.find((p) => p.text === "WICK HOOK")?.caption).toBe(true);
  });

  describe("a run of styled lines at the foot of a page", () => {
    const gear = (...children: OutlineNode[]): OutlineNode[] => [
      { title: "Lamp Gear", pdfPage: 2, children },
      { title: "Lamp Lore", pdfPage: 8, children: [] },
    ];
    const node = (title: string, pdfPage: number): OutlineNode => ({
      title,
      pdfPage,
      children: [],
    });
    const open = [heading(2, "H1", "LAMP GEAR"), unit(2, "P", BODY)];
    const place = (us: Unit[], ol = gear()): Placed[] =>
      buildPaths([...open, ...us], ol, config, entry);
    /** Whether each line with the text is a caption, in tag order. */
    const isCaptioned = (placed: Placed[], text: string): boolean[] =>
      placed
        .filter((p) => p.text === text)
        .map((p) => {
          expect(p.caption === true).toBe(p.heading === undefined);
          return p.caption === true;
        });

    it("[EXTRACT-039] lines that name no outline node are captions and leave the open section open", () => {
      const placed = place([
        unit(3, "P", BODY),
        statHead(3, "WICK KIT"),
        statHead(3, "LAMP BOOTS"),
        unit(4, "P", "Bright: an invented rule."),
      ]);
      expect(isCaptioned(placed, "WICK KIT")).toEqual([true]);
      expect(isCaptioned(placed, "LAMP BOOTS")).toEqual([true]);
      expect(placed.at(-1)?.headings).toEqual(["Lamp Gear"]);
    });

    it("[EXTRACT-039] the first line that names an outline node of its page is a heading, a later one of the same name a caption", () => {
      const placed = place(
        [
          statHead(3, "LAMP KEEPER"),
          unit(3, "P", BODY),
          statHead(3, "LAMP KEEPER"),
        ],
        gear(node("Lamp Keeper", 3)),
      );
      expect(isCaptioned(placed, "LAMP KEEPER")).toEqual([false, true]);
    });

    it("[EXTRACT-039] a line is a caption when a struct heading above it on its page names the same outline node", () => {
      const placed = place(
        [
          heading(3, "H2", "LAMP KEEPER"),
          unit(3, "P", BODY),
          statHead(3, "LAMP KEEPER"),
        ],
        gear(node("Lamp Keeper", 3)),
      );
      expect(isCaptioned(placed, "LAMP KEEPER")).toEqual([false, true]);
    });

    it("[EXTRACT-039] a line is a caption when its own entry heading above it on its page names the same outline node", () => {
      const placed = place(
        [
          statHead(3, "WICK HOOK FEAT 1"),
          unit(3, "P", BODY),
          statHead(3, "WICK HOOK"),
          unit(4, "P", BODY),
        ],
        gear(node("Wick Hook", 3)),
      );
      expect(isCaptioned(placed, "WICK HOOK")).toEqual([true]);
      expect(placed.at(-1)?.headings).toEqual(["Lamp Gear"]);
    });

    it("[EXTRACT-039] a line above a struct heading is a heading", () => {
      const placed = place([
        unit(3, "P", BODY),
        statHead(3, "WICK KIT"),
        heading(3, "H2", "LAMP BOOTS"),
        unit(4, "P", BODY),
      ]);
      expect(isCaptioned(placed, "WICK KIT")).toEqual([false]);
      expect(isCaptioned(placed, "LAMP BOOTS")).toEqual([false]);
    });

    it("[EXTRACT-039] a line of the run that is the first to name an outline node of its page is a heading, with or without a chapter label", () => {
      const placed = place(
        [
          unit(3, "P", BODY),
          statHead(3, "LAMP KEEPER"),
          statHead(3, "WICK KIT"),
          unit(8, "P", BODY),
          statHead(8, "CHAPTER 3: LAMP LORE"),
          statHead(8, "LAMP BOOTS"),
        ],
        gear(node("Lamp Keeper", 3)),
      );
      expect(isCaptioned(placed, "LAMP KEEPER")).toEqual([false]);
      expect(isCaptioned(placed, "WICK KIT")).toEqual([true]);
      expect(isCaptioned(placed, "CHAPTER 3: LAMP LORE")).toEqual([false]);
      expect(isCaptioned(placed, "LAMP BOOTS")).toEqual([true]);
    });

    it.each([
      { where: "its page", pdfPage: 3 },
      { where: "the next page", pdfPage: 4 },
    ])(
      "[EXTRACT-039] lines that join into the name of an outline node of $where are headings",
      ({ pdfPage }) => {
        const placed = place(
          [
            unit(3, "P", BODY),
            statHead(3, "WICK KIT"),
            statHead(3, "QUIET"),
            statHead(3, "LANTERN"),
          ],
          gear(node("Quiet Lantern", pdfPage)),
        );
        expect(isCaptioned(placed, "WICK KIT")).toEqual([true]);
        expect(isCaptioned(placed, "QUIET")).toEqual([false]);
        expect(isCaptioned(placed, "LANTERN")).toEqual([false]);
      },
    );

    it("[EXTRACT-039] lines with text between them do not join into an outline node's name", () => {
      const placed = place(
        [statHead(3, "QUIET"), unit(3, "P", BODY), statHead(3, "LANTERN")],
        gear(node("Quiet Lantern", 3)),
      );
      expect(isCaptioned(placed, "LANTERN")).toEqual([true]);
    });

    it("[EXTRACT-039] the only line of its page is a heading", () => {
      expect(isCaptioned(place([statHead(3, "LAMP OIL")]), "LAMP OIL")).toEqual(
        [false],
      );
    });

    it("[EXTRACT-039] two lines that are all of their page are captions", () => {
      const placed = place([statHead(3, "WICK KIT"), statHead(3, "LAMP OIL")]);
      expect(isCaptioned(placed, "WICK KIT")).toEqual([true]);
      expect(isCaptioned(placed, "LAMP OIL")).toEqual([true]);
    });

    it("[EXTRACT-039] the title of a group of rows in a table of its chapter is a heading, that of another chapter's table a caption", () => {
      const placed = place([
        unit(3, "P", BODY),
        statHead(3, "LAMP OIL"),
        unit(4, "Table", "", {
          cells: [
            ["Item", "Price"],
            ["Lamp Oil", ""],
            ["Whale oil", "2"],
          ],
        }),
        unit(8, "P", BODY),
        statHead(8, "LAMP OIL"),
      ]);
      expect(isCaptioned(placed, "LAMP OIL")).toEqual([false, true]);
    });

    it("[EXTRACT-039] a line that is not the last of the run is a caption also when the next entry is its own", () => {
      const placed = place([
        unit(3, "P", BODY),
        statHead(3, "WICK PIKE"),
        statHead(3, "GLOW ROD"),
        statHead(4, "WICK PIKE FEAT 1"),
        unit(4, "P", BODY),
      ]);
      expect(isCaptioned(placed, "WICK PIKE")).toEqual([true]);
    });

    it("[EXTRACT-039] the last line of the run is a heading when the next entry is its own", () => {
      const placed = place([
        unit(3, "P", BODY),
        statHead(3, "GLOW ROD"),
        statHead(4, "GLOW ROD FEAT 1"),
        unit(4, "P", BODY),
      ]);
      expect(isCaptioned(placed, "GLOW ROD")).toEqual([false]);
    });

    it("[EXTRACT-039] a line with text under it on its page is a heading", () => {
      const placed = place([statHead(3, "WICK KIT"), unit(3, "P", BODY)]);
      expect(isCaptioned(placed, "WICK KIT")).toEqual([false]);
    });

    it("[EXTRACT-039] a letter-spaced caption has the text its heading would have", () => {
      const placed = place([
        unit(3, "P", BODY),
        statHead(3, "L A N T E R N"),
        statHead(3, "A B"),
      ]);
      expect(isCaptioned(placed, "LANTERN")).toEqual([true]);
      expect(isCaptioned(placed, "A B")).toEqual([true]);
    });

    it.each([
      {
        where: "the page before its outline node",
        title: "Lanterns",
        pdfPage: 4,
      },
      {
        where: "its node's page, as the last words of its name",
        title: "Old Lanterns",
        pdfPage: 3,
      },
    ])(
      "[EXTRACT-039] a chapter's title on $where is a heading and opens the chapter",
      ({ title, pdfPage }) => {
        const placed = place(
          [
            unit(3, "P", BODY),
            statHead(3, "LANTERNS"),
            unit(4, "P", "Bright: an invented rule."),
          ],
          [node("Lamp Gear", 2), node(title, pdfPage)],
        );
        expect(isCaptioned(placed, "LANTERNS")).toEqual([false]);
        expect(placed.at(-1)?.headings).toEqual(["Lanterns"]);
      },
    );

    it("[EXTRACT-039] a line in another face than the heading fonts, large as it is, is a heading", () => {
      const placed = place([
        unit(3, "P", BODY),
        unit(3, "P", "WICK KIT", { font: "FixtureDisplay", size: 24 }),
      ]);
      expect(isCaptioned(placed, "WICK KIT")).toEqual([false]);
    });
  });

  it("[EXTRACT-039] a non-heading line set larger than the body that repeats a stat block's name on a facing page is an art caption", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"),
      statHead(2, "GLOW MOTH CREATURE 2"),
      unit(2, "P", BODY),
      unit(3, "P", BODY),
      unit(3, "P", "GLOW MOTH", { font: "FixtureCaption", size: 12 }),
      unit(3, "P", "DIM MOTH", { font: "FixtureCaption", size: 12 }),
      unit(3, "P", "GLOW MOTH"),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(
      placed.filter((p) => p.text === "GLOW MOTH").map((p) => p.role),
    ).toEqual(["Caption", "P"]);
    expect(placed.find((p) => p.text === "DIM MOTH")?.role).toBe("P");
  });
});

describe("buildPaths outline-matched terms", () => {
  const ol: OutlineNode[] = [
    {
      title: "Chapter 1: Lamp Basics",
      pdfPage: 2,
      children: [
        {
          title: "Key Words",
          pdfPage: 2,
          children: [
            { title: "Glow", pdfPage: 2, children: [] },
            { title: "Dim", pdfPage: 2, children: [] },
            { title: "Wick Notes", pdfPage: 2, children: [] },
            { title: "Sidebar: Burn", pdfPage: 2, children: [] },
          ],
        },
      ],
    },
  ];
  const term = (text: string, extra: Partial<Unit> = {}): Unit =>
    unit(2, "P", text, { size: 12, ...extra });
  const base = (): Unit[] => [
    heading(2, "P", "LAMP BASICS"),
    heading(2, "H1", "KEY WORDS"),
    unit(2, "P", BODY),
    unit(2, "P", BODY),
  ];

  it("[EXTRACT-037] a plain larger P that exactly matches an unused outline node is a heading at that node", () => {
    const placed = buildPaths(
      [
        ...base(),
        term("Glow"),
        unit(2, "P", BODY),
        term("Dim"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(find(placed, "Glow")?.headings).toEqual([
      "Lamp Basics",
      "Key Words",
      "Glow",
    ]);
    expect(find(placed, "Glow")?.heading).toEqual({
      level: 3,
      source: "outline",
    });
    expect(find(placed, "Dim")?.headings).toEqual([
      "Lamp Basics",
      "Key Words",
      "Dim",
    ]);
  });
  it("[EXTRACT-037] a term at body size is not promoted", () => {
    const placed = buildPaths(
      [...base(), unit(2, "P", "Glow")],
      ol,
      config,
      entry,
    );
    expect(find(placed, "Glow")?.heading).toBeUndefined();
  });
  it("[EXTRACT-037] a sentence-like P is not promoted", () => {
    const placed = buildPaths([...base(), term("Glow.")], ol, config, entry);
    expect(find(placed, "Glow.")?.heading).toBeUndefined();
  });
  it("[EXTRACT-037] a P matching only inexactly is not promoted by this rule", () => {
    const placed = buildPaths([...base(), term("Glowy")], ol, config, entry);
    expect(find(placed, "Glowy")?.heading).toBeUndefined();
  });
  it("[EXTRACT-037] a term matching a sidebar node is not promoted", () => {
    const placed = buildPaths([...base(), term("Burn")], ol, config, entry);
    expect(find(placed, "Burn")?.sidebar).toBe("Burn");
    expect(find(placed, "Burn")?.headings).toEqual([
      "Lamp Basics",
      "Key Words",
      "Burn",
    ]);
    expect(
      placed.some(
        (p) =>
          p.heading?.source === "outline" &&
          p.text === "Burn" &&
          p.sidebar === undefined,
      ),
    ).toBe(false);
  });
  it("[EXTRACT-037] a node already used by an earlier heading does not promote a repeat", () => {
    const placed = buildPaths(
      [...base(), term("Glow"), unit(2, "P", BODY), term("Glow")],
      ol,
      config,
      entry,
    );
    expect(
      placed
        .filter((p) => p.text === "Glow")
        .map((p) => p.heading !== undefined),
    ).toEqual([true, false]);
  });
  it("[EXTRACT-037] a term naming a top-level outline node is not promoted", () => {
    const top: OutlineNode[] = [
      ...ol,
      { title: "Legal Notes", pdfPage: 3, children: [] },
    ];
    const us = [
      ...base(),
      unit(3, "P", BODY),
      unit(3, "P", BODY),
      term("Legal Notes", { pdfPage: 3 }),
    ];
    const placed = buildPaths(us, top, config, entry);
    expect(find(placed, "Legal Notes")?.headings).not.toEqual(["Legal Notes"]);
  });
  it("[EXTRACT-037] a term naming a node inside back matter is not promoted", () => {
    const back: OutlineNode[] = [
      ...ol,
      {
        title: "Backmatter",
        pdfPage: 3,
        children: [{ title: "Legal Notes", pdfPage: 3, children: [] }],
      },
    ];
    const us = [
      ...base(),
      unit(3, "P", BODY),
      unit(3, "P", BODY),
      term("Legal Notes", { pdfPage: 3 }),
    ];
    const placed = buildPaths(us, back, config, entry);
    expect(find(placed, "Legal Notes")?.heading?.source).not.toBe("outline");
  });
  // The outline nodes carry the ending, so the printed text matches exactly and only the endings rule can refuse it.
  it("[EXTRACT-037] a term ending in . ! ? : ; or , is not promoted, whatever its outline node says", () => {
    const names = ["Wow!", "Why?", "Note:", "Pair;", "Then,", "Done."];
    const endings: OutlineNode[] = [
      {
        ...(ol[0] as OutlineNode),
        children: [
          {
            title: "Key Words",
            pdfPage: 2,
            children: [...names, "Wow"].map((title) => ({
              title,
              pdfPage: 2,
              children: [],
            })),
          },
        ],
      },
    ];
    const placed = buildPaths(
      [
        ...base(),
        ...names.flatMap((n) => [term(n), unit(2, "P", BODY)]),
        term("Wow"),
        unit(2, "P", BODY),
      ],
      endings,
      config,
      entry,
    );
    for (const n of names) expect(find(placed, n)?.heading).toBeUndefined();
    expect(find(placed, "Wow")?.headings).toEqual([
      "Lamp Basics",
      "Key Words",
      "Wow",
    ]);
  });
  it("[EXTRACT-037] a term of 60 characters is promoted, one of 61 is not", () => {
    const at60 = `Lamp ${"o".repeat(55)}`;
    const at61 = `Lamp ${"o".repeat(56)}`;
    const long: OutlineNode[] = [
      {
        ...(ol[0] as OutlineNode),
        children: [
          {
            title: "Key Words",
            pdfPage: 2,
            children: [at60, at61].map((title) => ({
              title,
              pdfPage: 2,
              children: [],
            })),
          },
        ],
      },
    ];
    const placed = buildPaths(
      [
        ...base(),
        term(at61),
        unit(2, "P", BODY),
        term(at60),
        unit(2, "P", BODY),
      ],
      long,
      config,
      entry,
    );
    expect(at60).toHaveLength(60);
    expect(find(placed, at60)?.headings).toEqual([
      "Lamp Basics",
      "Key Words",
      at60,
    ]);
    expect(find(placed, at61)?.heading).toBeUndefined();
  });
  it("[EXTRACT-037] a table, a unit of a derived role and an entry heading line are never promoted", () => {
    const named: OutlineNode[] = [
      {
        ...(ol[0] as OutlineNode),
        children: [
          {
            title: "Key Words",
            pdfPage: 2,
            children: ["Glow", "Dim", "Wick Notes", "Bright Flame Feat 1"].map(
              (title) => ({ title, pdfPage: 2, children: [] }),
            ),
          },
        ],
      },
    ];
    const us = [
      ...base(),
      term("Glow", { cells: [["Glow", "Level"]] }),
      term("Dim", { role: "TraitLine" }),
      term("BRIGHT FLAME FEAT 1"),
      unit(2, "P", BODY),
    ];
    const placed = buildPaths(us, named, config, entry);
    for (const p of placed.filter(
      (x) =>
        ["Glow", "Dim"].includes(x.text) || x.text === "BRIGHT FLAME FEAT 1",
    ))
      expect(p.heading).toBeUndefined();
    expect(placed.at(-1)?.headings).toEqual(["Lamp Basics", "Key Words"]);
    // The same node is still free for the plain P that follows.
    expect(
      find(
        buildPaths([...us, term("Wick Notes")], named, config, entry),
        "Wick Notes",
      )?.heading?.source,
    ).toBe("outline");
  });
  it("[EXTRACT-037] a term on another page than its outline node is not promoted", () => {
    const placed = buildPaths(
      [
        ...base(),
        unit(3, "P", BODY),
        unit(3, "P", BODY),
        unit(3, "P", "Glow", { size: 12 }),
      ],
      ol,
      config,
      entry,
    );
    expect(find(placed, "Glow")?.heading).toBeUndefined();
  });
});

describe("buildPaths printed level lines", () => {
  const ol: OutlineNode[] = [
    {
      title: "Chapter 1: Lamp Basics",
      pdfPage: 2,
      children: [
        { title: "Lamp Feats", pdfPage: 2, children: [] },
        { title: "Wick Feats", pdfPage: 3, children: [] },
      ],
    },
  ];
  const level = (text: string, extra: Partial<Unit> = {}): Unit =>
    unit(2, "P", text, { font: "FixtureLevel", ...extra });
  const base = (): Unit[] => [
    heading(2, "P", "LAMP BASICS"),
    heading(2, "H1", "LAMP FEATS"),
    unit(2, "P", BODY),
    unit(2, "P", BODY),
  ];

  it("[EXTRACT-036] a level line between feats is a path level the following feats nest under", () => {
    const placed = buildPaths(
      [
        ...base(),
        level("1ST LEVEL"),
        unit(2, "P", "Glow Brightly FEAT 1"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(find(placed, "1ST LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "1st Level",
    ]);
    expect(find(placed, "1ST LEVEL")?.heading).toEqual({
      level: 3,
      source: "styled",
    });
    expect(find(placed, "Glow Brightly FEAT 1")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "1st Level",
    ]);
    expect(placed.filter((p) => p.text === BODY).at(-1)?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "1st Level",
    ]);
  });
  it("[EXTRACT-036] a second level line closes the first, at the same depth", () => {
    const placed = buildPaths(
      [
        ...base(),
        level("1ST LEVEL"),
        unit(2, "P", BODY),
        level("5TH LEVEL"),
        unit(2, "P", BODY),
        level("20th Level"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(find(placed, "5TH LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "5th Level",
    ]);
    expect(placed.filter((p) => p.text === BODY).at(-2)?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "5th Level",
    ]);
    expect(find(placed, "20th Level")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "20th Level",
    ]);
  });
  it("[EXTRACT-036] the next section heading closes the level", () => {
    const placed = buildPaths(
      [
        ...base(),
        level("1ST LEVEL"),
        unit(2, "P", BODY),
        heading(3, "H1", "WICK FEATS"),
        unit(3, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(find(placed, "WICK FEATS")?.headings).toEqual([
      "Lamp Basics",
      "Wick Feats",
    ]);
    expect(placed.filter((p) => p.text === BODY).at(-1)?.headings).toEqual([
      "Lamp Basics",
      "Wick Feats",
    ]);
  });
  it("[EXTRACT-036] a level line in the body face is not a level", () => {
    const placed = buildPaths(
      [...base(), unit(2, "P", "1ST LEVEL")],
      ol,
      config,
      entry,
    );
    expect(find(placed, "1ST LEVEL")?.heading).toBeUndefined();
    expect(find(placed, "1ST LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
    ]);
  });
  it("[EXTRACT-036] '1st level' inside a sentence is not a level", () => {
    const placed = buildPaths(
      [
        ...base(),
        level("Take this at 1st level"),
        level("1st level or higher"),
      ],
      ol,
      config,
      entry,
    );
    expect(
      placed.filter(
        (p) =>
          p.heading !== undefined &&
          p.text !== "LAMP FEATS" &&
          p.text !== "LAMP BASICS",
      ),
    ).toEqual([]);
  });
  it("[EXTRACT-036] a level line is a sibling of a printed subheading under the section, not inside it", () => {
    const placed = buildPaths(
      [
        ...base(),
        heading(2, "H2", "LINEAGES", { font: "FixtureLevel", size: 11 }),
        unit(2, "P", BODY),
        level("1ST LEVEL"),
        unit(2, "P", "Glow Brightly FEAT 1"),
        level("5TH LEVEL"),
      ],
      ol,
      config,
      entry,
    );
    expect(find(placed, "LINEAGES")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "Lineages",
    ]);
    expect(find(placed, "1ST LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "1st Level",
    ]);
    expect(find(placed, "Glow Brightly FEAT 1")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "1st Level",
    ]);
    expect(find(placed, "5TH LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "5th Level",
    ]);
  });
  it("[EXTRACT-036] directly under the book's title level, a level line nests in the subheading instead of closing it", () => {
    const band = heading(2, "H2", "LINEAGES", {
      font: "FixtureLevel",
      size: 11,
    });
    // A labelled chapter elsewhere makes "Lamp Basics" an ordinary level: the book's title, with a printed size.
    const titled: OutlineNode[] = [
      { title: "Chapter 9: Wicks", pdfPage: 9, children: [] },
      {
        title: "Lamp Basics",
        pdfPage: 2,
        children: [{ title: "Lineages", pdfPage: 2, children: [] }],
      },
    ];
    const placed = buildPaths(
      [
        heading(2, "P", "LAMP BASICS"),
        band,
        unit(2, "P", BODY),
        level("1ST LEVEL"),
        unit(2, "P", "Glow Brightly FEAT 1"),
      ],
      titled,
      config,
      entry,
    );
    expect(find(placed, "LINEAGES")?.headings).toEqual([
      "Lamp Basics",
      "Lineages",
    ]);
    expect(find(placed, "1ST LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lineages",
      "1st Level",
    ]);
    expect(find(placed, "Glow Brightly FEAT 1")?.headings).toEqual([
      "Lamp Basics",
      "Lineages",
      "1st Level",
    ]);
    // One level deeper the same subheading is closed (the sibling case above).
    const deeper = buildPaths(
      [...base(), band, unit(2, "P", BODY), level("1ST LEVEL")],
      ol,
      config,
      entry,
    );
    expect(find(deeper, "1ST LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "1st Level",
    ]);
  });
  it("[EXTRACT-036] a level line already made a heading by an outline node is not promoted twice", () => {
    const withNode: OutlineNode[] = [
      {
        ...(ol[0] as OutlineNode),
        children: [
          {
            title: "Lamp Feats",
            pdfPage: 2,
            children: [{ title: "1st Level", pdfPage: 2, children: [] }],
          },
        ],
      },
    ];
    const placed = buildPaths(
      [...base(), level("1ST LEVEL", { size: 12 }), unit(2, "P", BODY)],
      withNode,
      config,
      entry,
    );
    expect(find(placed, "1ST LEVEL")?.headings).toEqual([
      "Lamp Basics",
      "Lamp Feats",
      "1st Level",
    ]);
    expect(find(placed, "1ST LEVEL")?.heading?.source).toBe("outline");
    expect(
      placed.filter((p) => p.heading !== undefined && p.text === "1ST LEVEL"),
    ).toHaveLength(1);
  });
});

describe("buildPaths number labels and diagram keys", () => {
  const ol: OutlineNode[] = [
    {
      title: "Lamps",
      pdfPage: 2,
      children: [{ title: "Wicks", pdfPage: 2, children: [] }],
    },
  ];
  const main = (text: string, extra: Partial<Unit> = {}): Unit =>
    unit(2, "P", text, { structPath: ["Document", "Sect"], sect: 1, ...extra });
  const label = (text: string): Unit =>
    unit(2, "P", text, { font: "FixtureLabel", size: 20 });
  const box = (text: string, extra: Partial<Unit> = {}): Unit =>
    sidebarUnit(2, text, { sect: 2, ...extra });
  const captions = (placed: Placed[]): string[] =>
    placed.filter((p) => p.caption === true).map((p) => p.text);

  it("[EXTRACT-030] a line of digits alone is never a heading", () => {
    const placed = buildPaths(
      [
        heading(2, "H1", "WICKS"),
        unit(2, "P", BODY),
        heading(2, "P", "7"),
        heading(2, "H2", "12"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    for (const text of ["7", "12"])
      expect(find(placed, text)?.heading).toBeUndefined();
    expect(placed.at(-1)?.headings).toEqual(["Wicks"]);
    expect(captions(placed)).toEqual([]);
  });

  it("[EXTRACT-039] three or more number labels on a page are captions, two are not", () => {
    const three = buildPaths(
      [
        heading(2, "H1", "WICKS"),
        unit(2, "P", BODY),
        label("1"),
        label("3 4 5"),
        label("10 feet"),
        label("15-foot cone"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(three)).toEqual(["1", "3 4 5", "10 feet", "15-foot cone"]);
    for (const text of captions(three))
      expect([
        find(three, text)?.role,
        find(three, text)?.heading,
        find(three, text)?.headings,
      ]).toEqual(["Caption", undefined, ["Wicks"]]);
    const two = buildPaths(
      [
        heading(2, "H1", "WICKS"),
        unit(2, "P", BODY),
        label("1"),
        label("10 feet"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(two)).toEqual([]);
    expect(find(two, "1")?.role).toBe("P");
  });

  it("[EXTRACT-032] [EXTRACT-039] number labels in a box outside every Sect keep the box's path", () => {
    const placed = buildPaths(
      [
        heading(2, "H1", "WICKS"),
        unit(2, "P", BODY),
        unit(2, "P", "LAMP CARE", { font: "FixtureSidebar", size: 12 }),
        unit(2, "P", "Trim the wick each night."),
        label("1"),
        label("3 4 5"),
        label("10 feet"),
        { ...label("20 feet"), sect: 2 },
        unit(2, "P", "Keep the oil dry."),
      ],
      [...ol, { title: "Sidebar: Lamp Care", pdfPage: 2, children: [] }],
      config,
      entry,
    );
    expect(captions(placed)).toEqual(["1", "3 4 5", "10 feet", "20 feet"]);
    for (const text of ["1", "3 4 5", "10 feet", "Keep the oil dry."])
      expect(find(placed, text)?.headings).toEqual(["Lamp Care"]);
    expect(find(placed, "20 feet")?.headings).toEqual(["Wicks"]);
  });

  it("[EXTRACT-039] on a page of number labels, a short line alone in its Sect in a label's font is a name label: a caption", () => {
    const tag = (text: string, sect: number, size = 20): Unit =>
      unit(2, "P", text, {
        font: "FixtureLabel",
        size,
        structPath: ["Document", "Sect"],
        sect,
      });
    const placed = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        main("More lamp text here."),
        tag("1", 3),
        tag("Old Keeper", 4, 8),
        tag("2", 5),
        tag("Lamp Imp", 6, 8),
        tag("3", 7),
        unit(2, "P", "Wick Notes", {
          font: "FixtureLabel",
          size: 8,
          structPath: ["Document", "Sect"],
          sect: 8,
        }),
        sidebarUnit(2, "Notes on wicks follow here.", { sect: 8 }),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(placed)).toEqual(["1", "Old Keeper", "2", "Lamp Imp", "3"]);
    for (const text of ["Old Keeper", "Lamp Imp"])
      expect(find(placed, text)?.headings).toEqual(["Wicks"]);
    expect(find(placed, "Wick Notes")?.caption).toBeUndefined();
  });

  describe("name labels", () => {
    const tag = (text: string, sect: number, extra: Partial<Unit> = {}): Unit =>
      unit(2, "P", text, {
        font: "FixtureLabel",
        size: 8,
        structPath: ["Document", "Sect"],
        sect,
        ...extra,
      });
    const numbers = (): Unit[] => [
      tag("1", 3, { size: 20 }),
      tag("2", 5, { size: 20 }),
      tag("3", 7, { size: 20 }),
    ];
    const page = (...rest: Unit[]): Unit[] => [
      heading(2, "H1", "WICKS", { structPath: ["Document", "Sect"], sect: 1 }),
      main(BODY),
      main("More lamp text here."),
      ...rest,
    ];
    const named = (name: Unit, nums: Unit[] = numbers()): string[] =>
      captions(
        buildPaths(
          page(nums[0] as Unit, name, ...nums.slice(1)),
          ol,
          config,
          entry,
        ),
      );

    it("[EXTRACT-039] a name in the body face and size is text, not a label", () => {
      expect(
        named(
          tag("Old Keeper", 4, { font: "FixtureBody", size: 10 }),
          numbers().map((n) => ({ ...n, font: "FixtureBody" })),
        ),
      ).toEqual(["1", "2", "3"]);
      expect(
        named(tag("Old Keeper", 4, { font: "FixtureBody", size: 10 })),
      ).toEqual(["1", "2", "3"]);
    });

    it("[EXTRACT-039] a name with closing punctuation, or of more than three words, is not a label", () => {
      for (const name of [
        "Old Keeper.",
        "Old Keeper!",
        "Old Keeper?",
        "Old Keeper:",
        "Old Keeper;",
        "Old Keeper,",
        "The Old Lamp Keeper",
      ])
        expect(named(tag(name, 4))).toEqual(["1", "2", "3"]);
      expect(named(tag("The Lamp Keeper", 4))).toEqual([
        "1",
        "The Lamp Keeper",
        "2",
        "3",
      ]);
    });

    it("[EXTRACT-039] an entry heading line in a label's font is not a label", () => {
      expect(named(tag("GLOWMOTH CREATURE 3", 4))).toEqual(["1", "2", "3"]);
    });

    it("[EXTRACT-039] on a page with fewer than three number labels, a name in a label's font is not a label", () => {
      const placed = buildPaths(
        page(
          tag("1", 3, { size: 20 }),
          tag("Old Keeper", 4),
          tag("2", 5, { size: 20 }),
        ),
        ol,
        config,
        entry,
      );
      expect(captions(placed)).toEqual([]);
    });

    it("[EXTRACT-039] a name alone in its Sect is a label, one sharing its Sect with other lines is not", () => {
      const shared = buildPaths(
        page(
          ...numbers(),
          tag("Old Keeper", 4),
          tag("Wick Notes follow here.", 4),
        ),
        ol,
        config,
        entry,
      );
      expect(captions(shared)).toEqual(["1", "2", "3"]);
    });

    it("[EXTRACT-039] a styled heading of up to three words in the numbers' face, alone in its Sect, stays a heading", () => {
      const heads = (): Unit[] =>
        numbers().map((n) => ({ ...n, font: "FixtureHeading", size: 24 }));
      const placed = buildPaths(
        page(
          ...heads(),
          heading(2, "P", "WICK NOTES", {
            structPath: ["Document", "Sect"],
            sect: 4,
          }),
          main("Wick notes follow here."),
        ),
        ol,
        config,
        entry,
      );
      expect(captions(placed)).toEqual(["1", "2", "3"]);
      expect(find(placed, "WICK NOTES")?.heading).toBeDefined();
    });
  });

  it("[EXTRACT-039] a mixed-case line set larger than the body, alone in a Sect beside the main flow, is an art caption", () => {
    const solo = (text: string, sect: number, font = "FixtureArt"): Unit =>
      unit(2, "P", text, {
        font,
        size: 12,
        structPath: ["Document", "Sect"],
        sect,
      });
    const art = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        main("More lamp text here."),
        solo("Old Lamp Keeper", 3),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(art)).toEqual(["Old Lamp Keeper"]);
    expect(find(art, "Old Lamp Keeper")?.headings).toEqual(["Wicks"]);
    // Lines in a row in one face are a legend, and a line before a box of more lines is its title: neither is a caption.
    const legend = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        main("More lamp text here."),
        solo("Lamp Oils", 3),
        solo("Lamp Wicks", 4),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(legend)).toEqual([]);
    const titled = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        main("More lamp text here."),
        solo("Lamp Oils", 3),
        sidebarUnit(2, "Oil burns slowly.", { sect: 4 }),
        sidebarUnit(2, "Keep it sealed.", { sect: 4 }),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(titled)).toEqual([]);
  });

  describe("names on art refusals", () => {
    const art = (text: string, extra: Partial<Unit> = {}): Unit =>
      unit(2, "P", text, {
        font: "FixtureArt",
        size: 12,
        structPath: ["Document", "Sect"],
        sect: 3,
        ...extra,
      });
    const lead = (): Unit[] => [
      heading(2, "H1", "WICKS", { structPath: ["Document", "Sect"], sect: 1 }),
      main(BODY),
      main(`More lamp text here. ${"A lamp glows. ".repeat(20)}`),
    ];
    const isArt = (u: Unit): boolean =>
      captions(buildPaths([...lead(), u], ol, config, entry)).includes(u.text);

    it("[EXTRACT-039] the unit the refusals vary is a caption", () => {
      expect(isArt(art("Old Lamp Keeper"))).toBe(true);
    });

    it.each([
      {
        why: "a line longer than a heading",
        unit: art(`Old ${"lamp ".repeat(31)}keeper`),
      },
      { why: "closing punctuation", unit: art("Old Lamp Keeper.") },
      { why: "a struct heading", unit: art("Old Lamp Keeper", { role: "H3" }) },
      {
        why: "a derived role",
        unit: art("Old Lamp Keeper", { role: "Flavor" }),
      },
      { why: "an entry heading", unit: art("Glowmoth CREATURE 3") },
      {
        why: "a table cell",
        unit: art("Old Lamp Keeper", {
          cells: [["Old Lamp Keeper"]],
        } as Partial<Unit>),
      },
      {
        why: "capitals only",
        unit: art("OLD LAMP KEEPER", { font: "FixtureArt" }),
      },
      { why: "body size", unit: art("Old Lamp Keeper", { size: 10 }) },
    ])("[EXTRACT-039] a name on art is refused for $why", ({ unit: u }) => {
      expect(isArt(u)).toBe(false);
    });

    it("[EXTRACT-039] a line alone in the page's main Sect is not a name on art", () => {
      const page = [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main("Ok"),
        art("Old Lamp Keeper"),
      ];
      expect(captions(buildPaths(page, ol, config, entry))).toEqual([]);
      expect(
        captions(
          buildPaths([...page, main(BODY.repeat(3))], ol, config, entry),
        ),
      ).toEqual(["Old Lamp Keeper"]);
    });
  });

  it("[EXTRACT-039] an all-capitals name on art in the heading face and size that ends its page is a caption", () => {
    const art = heading(2, "P", "OLD LAMP KEEPER", {
      structPath: ["Document", "Sect"],
      sect: 3,
    });
    const placed = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        main("More lamp text here."),
        art,
      ],
      ol,
      config,
      entry,
    );
    expect(captions(placed)).toEqual(["OLD LAMP KEEPER"]);
  });

  it("[EXTRACT-039] a name on art that names an outline node on its page stays a heading, also once the node is used", () => {
    const named: OutlineNode[] = [
      {
        title: "Lamps",
        pdfPage: 2,
        children: [
          {
            title: "Wicks",
            pdfPage: 2,
            children: [{ title: "Old Lamp Keeper", pdfPage: 2, children: [] }],
          },
        ],
      },
    ];
    const solo = (sect: number): Unit =>
      unit(2, "P", "Old Lamp Keeper", {
        font: "FixtureArt",
        size: 12,
        structPath: ["Document", "Sect"],
        sect,
      });
    const lead = [
      heading(2, "H1", "WICKS", { structPath: ["Document", "Sect"], sect: 1 }),
      main(BODY),
      main("More lamp text here."),
    ];
    const first = buildPaths([...lead, solo(3)], named, config, entry);
    expect(captions(first)).toEqual([]);
    expect(find(first, "Old Lamp Keeper")?.heading?.source).toBe("outline");
    const again = buildPaths(
      [...lead, solo(3), main("Text under the keeper."), solo(4)],
      named,
      config,
      entry,
    );
    expect(captions(again)).toEqual([]);
  });

  it("[EXTRACT-039] stat values beside a number are not number labels", () => {
    const placed = buildPaths(
      [
        heading(2, "H1", "WICKS"),
        unit(2, "P", BODY),
        heading(2, "H3", "10"),
        heading(2, "H3", "HP"),
        unit(2, "P", "SPEED: 20 FEET"),
        unit(2, "P", "8 + Constitution modifier"),
        unit(2, "P", "5 AG: Lamps were lit"),
        unit(2, "P", "1st glow, flicker"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(placed)).toEqual([]);
    expect(find(placed, "10")?.heading).toBeUndefined();
  });

  it("[EXTRACT-030] a struct heading of digits opens no level but closes the levels it is set larger than", () => {
    const placed = buildPaths(
      [
        heading(2, "H1", "WICKS", { size: 13 }),
        unit(2, "P", BODY),
        heading(2, "H3", "10", { size: 16 }),
        unit(2, "P", "SIZE: SMALL"),
      ],
      ol,
      config,
      entry,
    );
    expect([find(placed, "10")?.heading, find(placed, "10")?.headings]).toEqual(
      [undefined, []],
    );
    expect(find(placed, "SIZE: SMALL")?.headings).toEqual([]);
  });

  describe("a number over its label", () => {
    const number = (extra: Partial<Unit> = {}): Unit =>
      heading(2, "H3", "10", {
        size: 16,
        bbox: [100, 580, 130, 596],
        ...extra,
      });
    const name = (extra: Partial<Unit> = {}): Unit =>
      heading(2, "H3", "HP", { size: 8, bbox: [105, 570, 145, 578], ...extra });
    const place = (...us: Unit[]): Placed[] =>
      buildPaths(
        [
          heading(2, "H1", "WICKS", { size: 18 }),
          unit(2, "P", BODY),
          heading(2, "H2", "TRIMMING", { size: 13 }),
          unit(2, "P", "A trimmed wick burns evenly."),
          ...us,
          unit(2, "P", "SIZE: SMALL"),
        ],
        ol,
        config,
        entry,
      );
    const texts = (...us: Unit[]): string[] =>
      place(...us)
        .slice(4, -1)
        .map((p) => p.text);

    it("[EXTRACT-030] is one badge: a body unit, label first, that opens no level and closes those the digits are larger than", () => {
      const placed = place(number(), name());
      expect(texts(number(), name())).toEqual(["HP 10"]);
      const badge = find(placed, "HP 10");
      expect(badge?.heading).toBeUndefined();
      expect(badge?.headings).toEqual(["Wicks"]);
      expect(badge?.bbox).toEqual([100, 570, 145, 596]);
      expect(find(placed, "SIZE: SMALL")?.headings).toEqual(["Wicks"]);
    });

    it("[EXTRACT-030] closes a level it is larger than at any ratio, not one of its size", () => {
      const after = (size: number): string[] | undefined =>
        find(place(number({ size }), name()), "SIZE: SMALL")?.headings;
      expect(after(13.5)).toEqual(["Wicks"]);
      expect(after(13)).toEqual(["Wicks", "Trimming"]);
    });

    it("[EXTRACT-030] is a badge up to the label's size away, overlapping or apart", () => {
      expect(texts(number(), name({ bbox: [105, 564, 145, 572] }))).toEqual([
        "HP 10",
      ]);
      expect(texts(number(), name({ bbox: [105, 580, 145, 588] }))).toEqual([
        "HP 10",
      ]);
    });

    it("[EXTRACT-030] is no badge unless the label is a smaller struct heading with a letter directly below it", () => {
      const apart: [string, Unit, Unit][] = [
        ["too far below", number(), name({ bbox: [105, 563, 145, 571] })],
        ["printed above", number(), name({ bbox: [105, 597, 145, 605] })],
        ["to the right", number(), name({ bbox: [130, 570, 150, 578] })],
        ["to the left", number(), name({ bbox: [80, 570, 100, 578] })],
        ["as large", number(), name({ size: 16 })],
        ["a plain line", number(), name({ role: "P" })],
        ["no letter", number(), name({ text: "20" })],
        ["not digits alone", number({ text: "10 FEET" }), name()],
        ["a plain number", number({ role: "P" }), name()],
        ["on the next page", number(), name({ pdfPage: 3 })],
      ];
      for (const [why, a, b] of apart)
        expect(
          place(a, b).filter((p) => /^\S+ 10/.test(p.text)),
          why,
        ).toEqual([]);
      expect(texts(number(), unit(2, "P", "Soot."), name())).toEqual([
        "10",
        "Soot.",
        "HP",
      ]);
    });

    it("[EXTRACT-030] closes no chapter level", () => {
      const placed = buildPaths(
        [
          heading(2, "P", "HAZARD APPENDIX", { size: 14 }),
          heading(3, "H1", "LIST OF HAZARDS", { size: 12 }),
          unit(3, "P", BODY),
          number({ pdfPage: 3 }),
          name({ pdfPage: 3 }),
        ],
        outline(),
        config,
        entry,
      );
      expect(find(placed, "HP 10")?.headings).toEqual(["Hazard Appendix"]);
    });
  });

  it("[EXTRACT-030] a struct heading of digits closes a level it is larger than at any ratio, not one of its size", () => {
    const after = (size: number): string[] | undefined =>
      find(
        buildPaths(
          [
            heading(2, "H1", "WICKS", { size: 14 }),
            unit(2, "P", BODY),
            heading(2, "H3", "10", { size }),
            unit(2, "P", "SIZE: SMALL"),
          ],
          ol,
          config,
          entry,
        ),
        "SIZE: SMALL",
      )?.headings;
    expect(after(14.5)).toEqual([]);
    expect(after(14)).toEqual(["Wicks"]);
  });

  it("[EXTRACT-030] a struct heading of digits never closes a chapter level it is larger than", () => {
    const placed = buildPaths(
      [
        heading(2, "P", "HAZARD APPENDIX", { size: 14 }),
        heading(3, "H1", "LIST OF HAZARDS", { size: 12 }),
        unit(3, "P", BODY),
        heading(3, "H3", "10", { size: 16 }),
        unit(3, "P", "SIZE: SMALL"),
      ],
      outline(),
      config,
      entry,
    );
    expect(find(placed, BODY)?.headings).toEqual([
      "Hazard Appendix",
      "List of Hazards",
    ]);
    expect(find(placed, "SIZE: SMALL")?.headings).toEqual(["Hazard Appendix"]);
  });

  it("[EXTRACT-039] numbers in the body type, or each the only text under its own heading, are not number labels", () => {
    const body = buildPaths(
      [
        heading(2, "H1", "WICKS"),
        unit(2, "P", BODY),
        unit(2, "P", "1 hour"),
        unit(2, "P", "3 actions"),
        unit(2, "P", "2 rounds"),
        unit(2, "P", BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(body)).toEqual([]);
    const stats = buildPaths(
      [
        heading(2, "H1", "WICKS"),
        unit(2, "P", BODY),
        heading(2, "H2", "HP"),
        label("8"),
        heading(2, "H2", "SPEED"),
        label("25 feet"),
        heading(2, "H2", "REACH"),
        label("5 feet"),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(stats)).toEqual([]);
  });

  const key = (title: string, items: string[], sect = 2): Unit[] => [
    box(title, { font: "FixtureSidebar", sect }),
    ...items.map((t) => box(t, { sect })),
  ];
  const numbered = [
    "1. The left wick is lit.",
    "2. The right wick is not.",
    "3. Neither is the third.",
  ];
  const boxNode = (title: string): OutlineNode => ({
    title: `Sidebar: ${title}`,
    pdfPage: 2,
    children: [],
  });

  it("[EXTRACT-039] a box titled like a level on the path, holding a numbered key, is a diagram key: no level, all captions", () => {
    const placed = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        ...key("WICKS", numbered),
        main("More lamp text after the key."),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(placed)).toEqual(["WICKS", ...numbered]);
    for (const p of placed.filter((x) => x.caption === true))
      expect([p.heading, p.sidebar, p.headings]).toEqual([
        undefined,
        undefined,
        ["Wicks"],
      ]);
    expect(find(placed, "More lamp text after the key.")?.headings).toEqual([
      "Wicks",
    ]);
  });

  it("[EXTRACT-039] a diagram key read before its page's heading of the same name is a key", () => {
    const placed = buildPaths(
      [
        ...key("WICKS", numbered),
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(placed)).toEqual(["WICKS", ...numbered]);
    expect(find(placed, "WICKS", 0)?.heading).toBeDefined();
  });

  it("[EXTRACT-039] a diagram key read before its page's heading of the same name goes under that heading, after it", () => {
    const placed = buildPaths(
      [
        heading(2, "H1", "LAMPS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        ...key("WICKS", numbered),
        heading(2, "H2", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main("Wick text."),
      ],
      ol,
      config,
      entry,
    );
    expect(placed.map((p) => p.text)).toEqual([
      "LAMPS",
      BODY,
      "WICKS",
      "WICKS",
      ...numbered,
      "Wick text.",
    ]);
    expect(find(placed, "WICKS")?.heading).toBeDefined();
    for (const p of placed.filter((x) => x.caption === true))
      expect(p.headings).toEqual(["Lamps", "Wicks"]);
    expect(find(placed, "Wick text.")?.headings).toEqual(["Lamps", "Wicks"]);
  });

  it("[EXTRACT-039] two diagram keys read before the heading they both name both go under it, none lost", () => {
    const second = ["1. The wax is soft.", "2. The wax is hard."];
    const placed = buildPaths(
      [
        heading(2, "H1", "LAMPS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        ...key("WICKS", numbered),
        ...key("WICKS", second, 3),
        heading(2, "H2", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main("Wick text."),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(placed)).toEqual([
      "WICKS",
      ...numbered,
      "WICKS",
      ...second,
    ]);
    for (const p of placed.filter((x) => x.caption === true))
      expect(p.headings).toEqual(["Lamps", "Wicks"]);
  });

  it("[EXTRACT-039] a held key's line read after its heading's section was placed still comes out, where it is read", () => {
    const [title, ...items] = key("WICKS", numbered);
    const placed = buildPaths(
      [
        heading(2, "H1", "LAMPS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        title as Unit,
        heading(2, "H2", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        ...items,
        main("Wick text."),
      ],
      ol,
      config,
      entry,
    );
    expect(captions(placed)).toEqual(["WICKS", ...numbered]);
    expect(placed.map((p) => p.text)).toEqual([
      "LAMPS",
      BODY,
      "WICKS",
      "WICKS",
      ...numbered,
      "Wick text.",
    ]);
  });

  it("[EXTRACT-039] a numbered box whose items are out of order, or that holds one item, is a normal box", () => {
    const head = heading(2, "H1", "WICKS", {
      structPath: ["Document", "Sect"],
      sect: 1,
    });
    for (const items of [
      [numbered[0] as string, numbered[2] as string, numbered[1] as string],
      ["2. The right wick is not.", "3. Neither is the third."],
      [numbered[0] as string],
    ]) {
      const placed = buildPaths(
        [head, main(BODY), ...key("WICKS", items)],
        [...ol, boxNode("Wicks")],
        config,
        entry,
      );
      expect(captions(placed)).toEqual([]);
      expect(find(placed, items[0] as string)?.sidebar).toBe("Wicks");
    }
  });

  it("[EXTRACT-039] a box with another title, or with paragraphs that are not a numbered key, is a normal box", () => {
    const other = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        ...key("WICK CARE", numbered),
      ],
      [...ol, boxNode("Wick Care")],
      config,
      entry,
    );
    expect(captions(other)).toEqual([]);
    expect(find(other, "WICK CARE")?.heading).toBeDefined();
    expect(find(other, numbered[0] as string)?.sidebar).toBe("Wick Care");
    const plain = ["Trim the wick often.", "Keep the glass clean."];
    const unnumbered = buildPaths(
      [
        heading(2, "H1", "WICKS", {
          structPath: ["Document", "Sect"],
          sect: 1,
        }),
        main(BODY),
        ...key("WICKS", plain),
      ],
      [...ol, boxNode("Wicks")],
      config,
      entry,
    );
    expect(captions(unnumbered)).toEqual([]);
    expect(find(unnumbered, "WICKS", 1)?.heading).toBeDefined();
    expect(find(unnumbered, plain[0] as string)?.sidebar).toBe("Wicks");
  });
});
