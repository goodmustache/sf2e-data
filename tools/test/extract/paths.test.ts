// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { buildPaths } from "../../extract/paths.ts";
import type { BookEntry, BooksConfig, OutlineNode, ProfileSettings, Unit } from "../../extract/types.ts";

const settings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.96, chapterTabY: 0.95, footerY: 0.05 },
  styledHeadingFonts: ["FixtureHeading"],
  sidebarTitleFont: "FixtureSidebar",
  glyphMap: {},
};
const config = {
  books: [],
  profiles: { tagged: settings, absalom: settings, scenario: settings, web: settings, sheet: settings, map: settings },
  entryTypes: ["FEAT", "CREATURE", "HAZARD"],
  keepCaps: ["SRO", "ZO!", "VESK-8", "AbadarCorp"],
  reservedHeadings: [],
} as BooksConfig;
const entry = { sha256: "0".repeat(64), id: "t", title: "T", kind: "core", profile: "tagged" } as BookEntry;

const unit = (pdfPage: number, role: string, text: string, extra: Partial<Unit> = {}): Unit => ({
  pdfPage, role, structPath: ["Document"], text, font: "FixtureBody", size: 10, bbox: [0, 0, 1, 1], ...extra,
});
const heading = (pdfPage: number, role: string, text: string, extra: Partial<Unit> = {}): Unit =>
  unit(pdfPage, role, text, { font: "FixtureHeading", size: role === "P" ? 24 : 16, ...extra });
const BODY = "This lamp glows when it is dark outside.";
const sidebarUnit = (pdfPage: number, text: string, extra: Partial<Unit> = {}): Unit =>
  unit(pdfPage, "P", text, { structPath: ["Document", "Sect"], ...extra });

const outline = (sidebarNode = true): OutlineNode[] => [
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
            children: sidebarNode ? [{ title: "Sidebar: Lamp Safety", pdfPage: 3, children: [] }] : [],
          },
          { title: "Lamp Tables", pdfPage: 4, children: [] },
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
    expect(placed.find((p) => p.text === "HAZARD APPENDIX")?.headings).toEqual(["Hazard Appendix"]);
    expect(placed.find((p) => p.pdfPage === 3 && p.text === BODY)?.headings).toEqual(["Hazard Appendix", "List of Hazards"]);
  });

  it("[EXTRACT-010] sidebar title becomes a level under the current section", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    const title = placed.find((p) => p.text === "LAMP SAFETY");
    expect(title?.heading).toEqual({ level: 3, source: "outline" });
    const body = placed.find((p) => p.text.startsWith("Never leave"));
    expect(body?.headings).toEqual(["Hazard Appendix", "List of Hazards", "Lamp Safety"]);
    expect(body?.sidebar).toBe("Lamp Safety");
  });

  it("[EXTRACT-010] structural sidebar without outline node", () => {
    const noFont = units().map((u) => (u.font === "FixtureSidebar" ? { ...u, font: "FixtureBody" } : u));
    const placed = buildPaths(noFont, outline(false), config, entry);
    const body = placed.find((p) => p.text.startsWith("Never leave"));
    expect(body?.headings).toEqual(["Hazard Appendix", "List of Hazards", "Lamp Safety"]);
    expect(placed.find((p) => p.text === "LAMP SAFETY")?.heading?.source).toBe("sidebar");
  });

  it("[EXTRACT-010] path carries over a page break", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    expect(placed.find((p) => p.pdfPage === 5)?.headings).toEqual(["Hazard Appendix", "Lamp Tables"]);
  });

  it("[EXTRACT-010] outline wording is never used", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    expect(placed.flatMap((p) => p.headings)).not.toContain("Hazzard Appendix");
    expect(placed.flatMap((p) => p.headings)).not.toContain("Playing Along");
  });

  it("[EXTRACT-010] contents pages are dropped", () => {
    const placed = buildPaths(units(), outline(), config, entry);
    expect(placed.some((p) => p.pdfPage === 1)).toBe(false);
  });

  it("[EXTRACT-010] entry headings are not path levels", () => {
    const us = [...units().slice(0, 4), heading(3, "P", "GLOWMOTH [two-actions] CREATURE 3")];
    const placed = buildPaths(us, outline(false), config, entry);
    expect(placed.at(-1)?.heading).toBeUndefined();
  });
});

describe("buildPaths review fixes", () => {
  it("[EXTRACT-010] outline match is exact: a near-miss heading does not take the node", () => {
    const ol: OutlineNode[] = [
      { title: "Ch", pdfPage: 2, children: [{ title: "Spells", pdfPage: 2, children: [{ title: "Spell Lists", pdfPage: 2, children: [] }] }] },
    ];
    const us = [heading(2, "H1", "CH"), heading(2, "H1", "SKILLS"), unit(2, "P", BODY), heading(2, "H1", "SPELLS"), heading(2, "H2", "SPELL LISTS"), unit(2, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "SKILLS")?.heading?.source).not.toBe("outline");
    expect(placed.find((p) => p.text === "SPELLS")?.heading?.source).toBe("outline");
    expect(placed.find((p) => p.text === "SPELL LISTS")?.heading?.source).toBe("outline");
    expect(placed.find((p) => p.text === "SPELL LISTS")?.headings).toEqual(["Ch", "Spells", "Spell Lists"]);
  });

  it("[EXTRACT-010] a sidebar ends at the page break; its continuation is main flow and adds no level", () => {
    const us = [...units().slice(0, 6), sidebarUnit(4, "The lamp must be trimmed weekly."), unit(4, "P", BODY)];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed.find((p) => p.text.startsWith("The lamp must"))?.headings).toEqual(["Hazard Appendix", "List of Hazards"]);
    expect(placed.find((p) => p.pdfPage === 4 && p.text === BODY)?.headings).toEqual(["Hazard Appendix", "List of Hazards"]);
  });

  it("[EXTRACT-010] a Sect title must follow the page's main flow and be short", () => {
    const us = [
      unit(2, "P", BODY),
      sidebarUnit(3, "A whole page inside one Sect is not a sidebar title at all, it is long text."),
      sidebarUnit(3, "More text in the same Sect."),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed.every((p) => p.sidebar === undefined && p.heading === undefined)).toBe(true);
    const mixed = [unit(3, "P", BODY), sidebarUnit(3, "x".repeat(200))];
    expect(buildPaths(mixed, [], config, entry).every((p) => p.sidebar === undefined)).toBe(true);
  });

  it("[EXTRACT-010] unmatched headings are children of the current outline node", () => {
    const ol: OutlineNode[] = [{ title: "Senses", pdfPage: 2, children: [] }];
    const us = [heading(2, "H1", "SENSES"), heading(2, "H3", "DARKVISION"), heading(2, "H1", "LOW-LIGHT VISION"), heading(2, "H3", "SCENT")];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(1).map((p) => p.headings)).toEqual([["Senses", "Darkvision"], ["Senses", "Low-Light Vision"], ["Senses", "Scent"]]);
  });

  it("[EXTRACT-010] [EXTRACT-030] only a chapter or appendix title page starts a new top level", () => {
    const ol: OutlineNode[] = [
      { title: "Chapter 1: Lamps", pdfPage: 2, children: [{ title: "Glowmoths", pdfPage: 3, children: [] }, { title: "Oil", pdfPage: 4, children: [] }] },
    ];
    const us = [heading(2, "P", "LAMPS"), heading(3, "P", "GLOWMOTHS"), unit(3, "P", "x"), heading(4, "H1", "OIL")];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "OIL")?.headings).toEqual(["Lamps", "Oil"]);
    expect(placed.find((p) => p.text === "GLOWMOTHS")?.headings).toEqual(["Lamps", "Glowmoths"]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a lone title matching a prefixed outline node roots", () => {
    const ol: OutlineNode[] = [
      { title: "Chapter 1: Lamps", pdfPage: 1, children: [{ title: "Chapter 2: Oil", pdfPage: 2, children: [] }] },
    ];
    const placed = buildPaths([heading(1, "P", "LAMPS"), heading(2, "P", "OIL")], ol, config, entry);
    expect(placed[1]?.headings).toEqual(["Oil"]);
  });

  it("[EXTRACT-010] body-size helpers are exported", async () => {
    const m = await import("../../extract/headings.ts");
    expect(m.sizeMode([unit(1, "P", BODY)])).toBe(10);
    expect(m.isStyledHeading(heading(1, "P", "X"), 10, new Set(["FixtureHeading"]))).toBe(true);
    expect(m.isStyledHeading(unit(1, "P", "X"), 10, new Set(["FixtureHeading"]))).toBe(false);
  });
});

describe("buildPaths unmatched headings and sidebars", () => {
  it("[EXTRACT-010] an unmatched heading does not nest under the previous chapter's deepest heading", () => {
    const ol: OutlineNode[] = [
      { title: "Chapter 1: One", pdfPage: 1, children: [{ title: "A", pdfPage: 1, children: [{ title: "Deep", pdfPage: 1, children: [] }] }] },
      { title: "Chapter 2: Two", pdfPage: 2, children: [] },
    ];
    const us = [heading(1, "H1", "ONE"), heading(1, "H2", "A"), heading(1, "H3", "DEEP"), unit(1, "P", BODY), heading(2, "H1", "PREFACE"), unit(2, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "PREFACE")?.headings).toEqual(["Preface"]);
    expect(placed.at(-1)?.headings).toEqual(["Preface"]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a typo'd chapter title page roots via its chapter outline node", () => {
    const ol: OutlineNode[] = [
      { title: "Chapter 1: One", pdfPage: 1, children: [{ title: "A", pdfPage: 1, children: [] }] },
      { title: "Chapter 2: Charater Creation", pdfPage: 2, children: [{ title: "Names", pdfPage: 3, children: [] }] },
    ];
    const us = [heading(1, "P", "ONE"), heading(1, "H1", "A"), heading(2, "P", "CHARACTER CREATION"), unit(3, "P", BODY), heading(3, "H1", "NAMES"), unit(3, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "CHARACTER CREATION")?.headings).toEqual(["Character Creation"]);
    expect(placed.at(-1)?.headings).toEqual(["Character Creation", "Names"]);
  });

  it("[EXTRACT-010] a too-long first Sect unit leaves the sidebar untitled and flagged", () => {
    const us = [unit(3, "P", BODY), sidebarUnit(3, "x".repeat(200)), sidebarUnit(3, "tail")];
    const placed = buildPaths(us, [], config, entry);
    expect(placed.slice(1).every((p) => p.heading === undefined && p.needsReview?.includes("sidebar-untitled"))).toBe(true);
  });

  it("[EXTRACT-010] a titled Sect sidebar on the page after a sidebar starts a new sidebar", () => {
    const us = [
      ...units().slice(0, 6),
      sidebarUnit(4, "Trim the wick weekly."),
      sidebarUnit(4, "WICK CARE", { font: "FixtureSidebar" }),
      sidebarUnit(4, "Use sharp shears."),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed.find((p) => p.text === "Trim the wick weekly.")?.headings.at(-1)).toBe("List of Hazards");
    expect(placed.find((p) => p.text === "Use sharp shears.")?.headings.at(-1)).toBe("Wick Care");
  });
});

describe("buildPaths typo'd outline nodes", () => {
  it("[EXTRACT-010] a rooted heading with a typo'd outline node stays in the path of later unmatched headings", () => {
    const ol: OutlineNode[] = [
      {
        title: "Playing the Game",
        pdfPage: 2,
        children: [{ title: "Conditons Appendix", pdfPage: 2, children: [{ title: "List of Conditions", pdfPage: 3, children: [] }] }],
      },
    ];
    const us = [
      heading(2, "P", "CONDITIONS APPENDIX"),
      heading(3, "H1", "LIST OF CONDITIONS"),
      heading(3, "H2", "OFF-GUARD"),
      unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "OFF-GUARD")?.headings).toEqual(["Conditions Appendix", "List of Conditions", "Off-Guard"]);
    expect(placed.at(-1)?.headings).toEqual(["Conditions Appendix", "List of Conditions", "Off-Guard"]);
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
  const sect = (pdfPage: number, n: number, text: string, extra: Partial<Unit> = {}): Unit => sidebarUnit(pdfPage, text, { sect: n, ...extra });

  it("[EXTRACT-010] a Sect sidebar ends where its Sect ends, when the main flow is itself in Sects", () => {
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

  it("[EXTRACT-010] a numbered Sect sidebar does not carry onto the next page", () => {
    const us = [sect(3, 1, BODY), sect(3, 2, "LAMP SAFETY", { font: "FixtureSidebar" }), sect(3, 2, "Never leave a lamp burning."), sect(4, 1, "Body of the next page.")];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[3]?.sidebar).toBeUndefined();
  });

  const boxed = (pdfPage: number, n: number, text: string, bbox: [number, number, number, number], extra: Partial<Unit> = {}): Unit => sect(pdfPage, n, text, { bbox, ...extra });
  const sub = (n: number, text: string, bbox: [number, number, number, number]): Unit => boxed(3, n, text, bbox, { size: 12 });

  it("[EXTRACT-010] a subheading in a boxed sidebar is a level under the sidebar title, and its text keeps the sidebar", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], { font: "FixtureSidebar", size: 12 }),
      boxed(3, 2, "Read these notes before you light a lamp.", [97, 400, 526, 440]),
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

  it("[EXTRACT-010] a heading and text below a box, in the box's column, are the main flow and not part of the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], { font: "FixtureSidebar" }),
      boxed(3, 2, "Read these notes before you light a lamp.", [97, 400, 526, 440]),
      boxed(3, 3, "Step Two: Trim the Wick", [97, 300, 300, 314], { font: "FixtureHeading", size: 14 }),
      boxed(3, 3, "Cut the wick short.", [97, 200, 526, 290]),
      boxed(3, 3, "Light it again.", [97, 100, 526, 190]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[2]?.sidebar).toBe("Lamp Safety");
    expect(placed[3]?.sidebar).toBe("Lamp Safety");
    expect(placed[4]?.headings).toEqual(["List of Hazards", "Step Two: Trim the Wick"]);
    expect(placed[4]?.sidebar).not.toBe("Lamp Safety");
    expect(placed[5]?.headings).toEqual(["List of Hazards", "Step Two: Trim the Wick"]);
    expect(placed[5]?.sidebar).not.toBe("Lamp Safety");
    expect(placed[6]?.headings).toEqual(["List of Hazards", "Step Two: Trim the Wick"]);
  });

  it("[EXTRACT-010] a heading below a box in the same Sect as the box (a column set as one Sect) is the main flow", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 1, "LAMP SAFETY", [97, 450, 526, 462], { font: "FixtureSidebar" }),
      boxed(3, 1, "Read these notes before you light a lamp.", [97, 400, 526, 440]),
      boxed(3, 1, "STEP TWO: TRIM THE WICK", [97, 300, 300, 314], { role: "H2", font: "FixtureHeading", size: 14 }),
      boxed(3, 1, "Cut the wick short.", [97, 200, 526, 290]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[3]?.sidebar).toBe("Lamp Safety");
    expect(placed[4]?.headings).toEqual(["List of Hazards", "Step Two: Trim the Wick"]);
    expect(placed[4]?.sidebar).toBeUndefined();
    expect(placed[5]?.headings).toEqual(["List of Hazards", "Step Two: Trim the Wick"]);
    expect(placed[5]?.sidebar).toBeUndefined();
  });

  it("[EXTRACT-010] a main-flow heading set close below a box in the box's own Sect ends the box, and the text and headings after it stay in the main flow", () => {
    for (const step of [
      { role: "H1", font: "FixtureHeading", size: 14 },
      { role: "P", font: "FixtureHeading", size: 16 },
    ]) {
      const us = [
        heading(3, "H1", "LIST OF HAZARDS"),
        boxed(3, 1, BODY, [321, 480, 538, 560]),
        boxed(3, 1, "LAMP SAFETY", [391, 455, 468, 467], { font: "FixtureSidebar", size: 12 }),
        boxed(3, 1, "Read these notes before you light a lamp.", [333, 400, 526, 452]),
        boxed(3, 1, "STEP TWO: TRIM THE WICK", [331, 374, 470, 388], step),
        boxed(3, 1, "Cut the wick short.", [321, 330, 538, 364]),
        boxed(3, 1, "WICK STORAGE", [321, 312, 400, 323], { role: "H2", font: "FixtureHeading", size: 11 }),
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

  it("[EXTRACT-010] a subheading close under a box's text, in the box's own Sect, stays inside the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [321, 480, 538, 560]),
      boxed(3, 1, "LAMP SAFETY", [391, 455, 468, 467], { font: "FixtureSidebar", size: 12 }),
      boxed(3, 1, "Read these notes before you light a lamp.", [333, 400, 526, 452]),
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

  it("[EXTRACT-010] a structural heading printed with a box's name is a main-flow level, and the box's title is the plain unit", () => {
    const us = [
      boxed(3, 1, "LIST OF HAZARDS", [65, 600, 283, 620], { role: "H1", font: "FixtureHeading", size: 16 }),
      boxed(3, 1, "LAMP SAFETY", [75, 395, 159, 409], { role: "H1", font: "FixtureHeading", size: 14 }),
      boxed(3, 1, "Keep a lamp away from curtains.", [65, 339, 283, 384]),
      boxed(3, 2, "LAMP SAFETY", [116, 711, 158, 723], { size: 12 }),
      boxed(3, 2, "1. Check the oil.", [77, 627, 197, 708]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[1]?.sidebar).toBeUndefined();
    expect(placed[2]?.sidebar).toBeUndefined();
    expect(placed[2]?.headings).toEqual(["List of Hazards", "Lamp Safety"]);
    expect(placed[3]?.sidebar).toBe("Lamp Safety");
    expect(placed[4]?.sidebar).toBe("Lamp Safety");
  });

  it("[EXTRACT-010] a box whose first unit after its title is a subheading stays a box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [321, 480, 538, 560]),
      boxed(3, 1, "LAMP SAFETY", [391, 455, 468, 467], { font: "FixtureSidebar", size: 12 }),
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
  const titled = (n: number, text: string, bbox: [number, number, number, number]): Unit => boxed(3, n, text, bbox, { font: "FixtureHeading", size: 12 });
  const stepPage = (): Unit[] => [
    titled(1, "LAMP SAFETY", [135, 291, 212, 303]),
    boxed(3, 1, "Read these notes before you light a lamp.", [77, 111, 271, 288]),
    boxed(3, 1, "STEP TWO: TRIM THE WICK", [75, 71, 206, 97], { role: "H1", font: "FixtureHeading", size: 14 }),
    boxed(3, 1, "Cut the wick short.", [301, 135, 518, 228]),
    titled(1, "LAMP SAFETY", [371, 111, 448, 123]),
    boxed(3, 1, "Turn the lamp down before you trim it.", [313, 51, 506, 108]),
  ];

  it("[EXTRACT-010] a box title printed again on its page, after the first such box has ended, opens a second box", () => {
    const placed = buildPaths(stepPage(), outline(), config, entry);
    expect(placed[0]?.sidebar).toBe("Lamp Safety");
    expect(placed[1]?.sidebar).toBe("Lamp Safety");
    expect(placed[3]?.sidebar).toBeUndefined();
    expect(placed[4]?.sidebar).toBe("Lamp Safety");
    expect(placed[5]?.sidebar).toBe("Lamp Safety");
    expect(placed[5]?.headings.at(-1)).toBe("Lamp Safety");
  });

  it("[EXTRACT-010] on a page all in Sects, a later Sect that opens with a title in a box title's font and size is a box, and its subheadings are levels under it", () => {
    const us = [
      ...stepPage(),
      titled(2, "WICK OVERVIEW", [224, 711, 359, 723]),
      boxed(3, 2, "Every lamp has a wick and a reservoir.", [77, 579, 506, 708]),
      sub(3, "Oil", [137, 555, 210, 566]),
      boxed(3, 3, "Use only clean oil.", [77, 459, 283, 552]),
      sub(3, "Wicks", [375, 483, 444, 494]),
      boxed(3, 3, "Trim a wick before each use.", [301, 423, 506, 480]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[6]?.sidebar).toBe("Wick Overview");
    expect(placed[6]?.headings.at(-1)).toBe("Wick Overview");
    expect(placed[7]?.sidebar).toBe("Wick Overview");
    expect(placed[8]?.headings.slice(-2)).toEqual(["Wick Overview", "Oil"]);
    expect(placed[9]?.sidebar).toBe("Wick Overview");
    expect(placed[10]?.headings.slice(-2)).toEqual(["Wick Overview", "Wicks"]);
    expect(placed[11]?.sidebar).toBe("Wick Overview");
    expect(placed[11]?.headings.slice(-2)).toEqual(["Wick Overview", "Wicks"]);
  });

  it("[EXTRACT-010] on a page all in Sects, a later Sect that opens with a heading in another face than the page's box titles is the main flow", () => {
    const us = [
      ...stepPage(),
      boxed(3, 2, "STEP THREE: LIGHT THE LAMP", [224, 711, 359, 725], { font: "FixtureHeading", size: 14 }),
      boxed(3, 2, "Strike a match.", [77, 663, 506, 708]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[6]?.sidebar).toBeUndefined();
    expect(placed[7]?.sidebar).toBeUndefined();
  });

  it("[EXTRACT-010] a box found by its face sits under the printed level that holds its outline node, not the level open where it is read", () => {
    const nodes = outline();
    const hazards = nodes[1]?.children[0]?.children[0];
    hazards?.children.push({ title: "Wick Overview", pdfPage: 3, children: [] }, { title: "Step Two: Trim the Wick", pdfPage: 3, children: [] });
    const us = [
      boxed(3, 1, "LIST OF HAZARDS", [75, 740, 206, 760], { role: "H1", font: "FixtureHeading", size: 16 }),
      ...stepPage(),
      titled(2, "WICK OVERVIEW", [224, 711, 359, 723]),
      boxed(3, 2, "Every lamp has a wick and a reservoir.", [77, 579, 506, 708]),
    ];
    const placed = buildPaths(us, nodes, config, entry);
    expect(placed[3]?.headings).toEqual(["List of Hazards", "Step Two: Trim the Wick"]);
    expect(placed[7]?.headings).toEqual(["List of Hazards", "Wick Overview"]);
    expect(placed[7]?.heading?.level).toBe(2);
    expect(placed[8]?.headings).toEqual(["List of Hazards", "Wick Overview"]);
    expect(placed[8]?.sidebar).toBe("Wick Overview");
  });

  it("[EXTRACT-010] on a page all in Sects, a title in a box title's font and size that is alone in its Sect is a heading, not a box", () => {
    const us = [
      ...stepPage(),
      titled(2, "WICK OVERVIEW", [224, 711, 359, 723]),
      boxed(3, 3, "Every lamp has a wick and a reservoir.", [77, 579, 506, 708]),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[6]?.sidebar).toBeUndefined();
    expect(placed[7]?.sidebar).toBeUndefined();
    expect(placed[7]?.headings.at(-1)).toBe("Wick Overview");
  });

  it("[EXTRACT-010] a caption at the foot of the page below a box is not nested under the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], { font: "FixtureSidebar" }),
      boxed(3, 2, "Read these notes before you light a lamp.", [97, 400, 526, 440]),
      boxed(3, 3, "Lamp In A Cellar", [97, 40, 200, 52], { size: 12 }),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[4]?.headings).not.toContain("Lamp Safety");
    expect(placed[4]?.sidebar).not.toBe("Lamp Safety");
  });

  it("[EXTRACT-010] a later Sect that opens with a structural heading is not part of the box", () => {
    const us = [
      heading(3, "H1", "LIST OF HAZARDS"),
      boxed(3, 1, BODY, [85, 500, 538, 560]),
      boxed(3, 2, "LAMP SAFETY", [97, 450, 526, 462], { font: "FixtureSidebar" }),
      boxed(3, 2, "Read these notes before you light a lamp.", [97, 400, 526, 440]),
      boxed(3, 3, "WICK CARE", [97, 300, 200, 312], { role: "H2", font: "FixtureHeading", size: 14 }),
    ];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[4]?.headings).toEqual(["List of Hazards", "Wick Care"]);
  });

  const wickOutline: OutlineNode[] = [
    { title: "Chapter 1: Lamps", pdfPage: 2, children: [{ title: "Wick Care", pdfPage: 3, children: [{ title: "Soot Lore", pdfPage: 3, children: [] }] }] },
  ];
  const wide = (pdfPage: number, n: number, text: string, extra: Partial<Unit> = {}): Unit => sect(pdfPage, n, text, { bbox: [240, 400, 540, 460], ...extra });
  const narrow = (pdfPage: number, n: number, text: string, extra: Partial<Unit> = {}): Unit => sect(pdfPage, n, text, { bbox: [85, 600, 224, 680], ...extra });

  it("[EXTRACT-010] a heading in a narrow margin Sect beside a main flow in Sects is a level that ends with its Sect and at the page break", () => {
    const us = [
      wide(3, 1, "WICK CARE", { role: "H1", font: "FixtureHeading", size: 16 }),
      wide(3, 1, BODY),
      wide(3, 1, BODY),
      narrow(3, 2, "SOOT LORE", { font: "FixtureHeading", size: 12 }),
      narrow(3, 2, "Soot gathers where a wick is trimmed badly."),
      wide(4, 1, "The wick care text goes on over the page."),
    ];
    const placed = buildPaths(us, wickOutline, config, entry);
    expect(placed.map((u) => u.headings)).toEqual([["Wick Care"], ["Wick Care"], ["Wick Care"], ["Wick Care", "Soot Lore"], ["Wick Care", "Soot Lore"], ["Wick Care"]]);
  });

  it("[EXTRACT-010] a heading in a second Sect as wide as the main flow's is a level that carries over the page break", () => {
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
  it("[EXTRACT-010] a Sect sidebar whose Sects carry no ordinal still ends at the page break", () => {
    const us = [unit(3, "P", BODY), sidebarUnit(3, "LAMP SAFETY", { font: "FixtureSidebar" }), sidebarUnit(3, "Never leave a lamp burning."), sidebarUnit(4, "Body of the next page.")];
    const placed = buildPaths(us, outline(), config, entry);
    expect(placed[2]?.sidebar).toBe("Lamp Safety");
    expect(placed[3]?.sidebar).toBeUndefined();
  });
});

describe("buildPaths derived roles", () => {
  it("[EXTRACT-018] a FAQ item set in a heading font is not a path level", () => {
    const us = [heading(2, "H1", "FAQ"), unit(2, "FaqItem", "Can a lamp glow?\nYes it can.", { font: "FixtureHeading", size: 10 }), unit(2, "P", BODY)];
    const placed = buildPaths(us, [], config, entry);
    expect(placed[1]?.heading).toBeUndefined();
    expect(placed[1]?.headings).toEqual(["Faq"]);
  });
});

describe("buildPaths letter-spaced headings", () => {
  it("[EXTRACT-010] a heading printed with a space between every letter is one word; other headings keep their spaces", () => {
    const us = [heading(2, "P", "L A N T E R N"), unit(2, "P", BODY), heading(2, "P", "A B"), unit(2, "P", BODY)];
    const placed = buildPaths(us, [], config, entry);
    expect(placed[0]?.text).toBe("LANTERN");
    expect(placed[1]?.headings).toEqual(["Lantern"]);
    expect(placed[3]?.headings).toEqual(["A B"]);
    expect(placed[2]?.text).toBe("A B");
  });
});

describe("buildPaths glyph tokens in headings", () => {
  it("[EXTRACT-010] glyph tokens are not path levels; they go to actions, and a trailing TO or OR goes with them", () => {
    const us = [
      heading(2, "P", "LIGHT LAMP [one-action]"),
      unit(2, "P", BODY),
      heading(2, "P", "TRIM WICK [one-action] TO [three-actions]"),
      unit(2, "P", BODY),
      heading(2, "P", "SNUFF FLAME[reaction]"),
      heading(2, "P", "DIM WICK [one-action]TO[three-actions]"),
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

  it("[EXTRACT-010] [EXTRACT-030] a title wrapped over stacked lines is one path level", () => {
    const line = (text: string, y: number, x0 = 200): Unit => heading(2, "P", text, { size: 22, bbox: [x0, y, x0 + 150, y + 22] });
    const us = [line("Quiet", 432), line("Lanterns", 408, 180), unit(2, "P", BODY), line("Glow", 300)];
    const placed = buildPaths(us, [], config, entry);
    expect(placed.map((p) => p.headings)).toEqual([["Quiet Lanterns"], ["Quiet Lanterns"], ["Glow"]]);
    expect(placed[0]?.text).toBe("Quiet Lanterns");
    expect(placed[0]?.bbox).toEqual([180, 408, 350, 454]);
  });

  it("[EXTRACT-010] [EXTRACT-030] lines 0.6 sizes apart are one title", () => {
    const line = (text: string, y: number): Unit => heading(2, "P", text, { size: 20, bbox: [200, y, 500, y + 20] });
    const placed = buildPaths([line("Greetings From", 533), line("Quiet Harbor", 509), unit(2, "P", BODY)], [], config, entry);
    expect(placed.map((p) => p.headings)).toEqual([["Greetings From Quiet Harbor"], ["Greetings From Quiet Harbor"]]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a heading followed by a smaller heading, by body text or by a distant heading is not merged", () => {
    const h = (text: string, y: number, size = 22): Unit => heading(2, "P", text, { size, bbox: [100, y, 250, y + size] });
    const sizes = buildPaths([h("Lamp Rooms", 500), h("Wick Care", 480, 16)], [], config, entry);
    expect(sizes.map((p) => p.text)).toEqual(["Lamp Rooms", "Wick Care"]);
    const body = buildPaths([h("Lamp Rooms", 500), unit(2, "P", BODY, { bbox: [100, 480, 250, 490] }), h("Wick Care", 456)], [], config, entry);
    expect(body.map((p) => p.headings)).toEqual([["Lamp Rooms"], ["Lamp Rooms"], ["Wick Care"]]);
    const far = buildPaths([h("Lamp Rooms", 500), h("Wick Care", 400)], [], config, entry);
    expect(far.map((p) => p.headings)).toEqual([["Lamp Rooms"], ["Wick Care"]]);
  });

  it("[EXTRACT-010] [EXTRACT-030] stacked headings that are not titles are not merged: body size, label: value lines, no letters", () => {
    const at = (text: string, y: number, extra: Partial<Unit>): Unit => unit(2, "P", text, { bbox: [100, y, 250, y + (extra.size ?? 10)], ...extra });
    const sub = buildPaths([at("Lamp Tongues", 500, { role: "H2" }), at("Wick Signs", 487, { role: "H2" }), unit(2, "P", BODY)], [], config, entry);
    expect(sub.map((p) => p.text)).toEqual(["Lamp Tongues", "Wick Signs", BODY]);
    const title = { font: "FixtureHeading", size: 16 };
    const labels = buildPaths([at("Lamp Keeper: Ada", 500, title), at("Wicks: Four", 480, title), unit(2, "P", BODY)], [], config, entry);
    expect(labels.map((p) => p.text)).toEqual(["Lamp Keeper: Ada", "Wicks: Four", BODY]);
    const callouts = buildPaths([at("3 4", 500, title), at("5 6", 480, title), unit(2, "P", BODY)], [], config, entry);
    expect(callouts.map((p) => p.text)).toEqual(["3 4", "5 6", BODY]);
  });
});

describe("buildPaths chapter levels", () => {
  it("[EXTRACT-010] [EXTRACT-030] a chapter title page printed with its label is the chapter level, and every section under it keeps that level", () => {
    const ol: OutlineNode[] = [
      { title: "Chapter 1: Lamps", pdfPage: 2, children: [{ title: "Glowmoths", pdfPage: 2, children: [] }, { title: "Oil", pdfPage: 3, children: [] }] },
      { title: "Chapter 2: Wicks", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(2, "P", "LAMPS CHAPTER 1:"), heading(2, "H1", "GLOWMOTHS"), unit(2, "P", BODY),
      heading(3, "P", "OIL"), unit(3, "P", BODY), heading(3, "H1", "SNUFFERS"), unit(3, "P", BODY),
      heading(4, "P", "WICKSCHAPTER 2:"), unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"], ["Lamps", "Glowmoths"], ["Lamps", "Glowmoths"],
      ["Lamps", "Oil"], ["Lamps", "Oil"], ["Lamps", "Oil", "Snuffers"], ["Lamps", "Oil", "Snuffers"],
      ["Wicks"], ["Wicks"],
    ]);
    expect(placed[0]?.text).toBe("LAMPS CHAPTER 1:");
  });

  it("[EXTRACT-010] [EXTRACT-030] a chapter whose title is not printed has no chapter level; front and back matter have none", () => {
    const ol: OutlineNode[] = [
      { title: "Frontmatter", pdfPage: 1, children: [{ title: "Credits", pdfPage: 1, children: [] }] },
      { title: "Lamp Ports", pdfPage: 2, children: [{ title: "Harbor", pdfPage: 2, children: [] }, { title: "Quay", pdfPage: 3, children: [] }] },
      { title: "Backmatter", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(1, "H1", "CREDITS"), unit(1, "P", BODY),
      heading(2, "H1", "HARBOR"), unit(2, "P", BODY), heading(3, "H1", "QUAY"), heading(3, "H2", "PIER"), unit(3, "P", BODY),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Credits"], ["Credits"],
      ["Harbor"], ["Harbor"], ["Quay"], ["Quay", "Pier"], ["Quay", "Pier"],
      [],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a chapter's title printed after its first pages, as its own outline child, is the chapter level from there on", () => {
    const ol: OutlineNode[] = [
      { title: "Lamps", pdfPage: 2, children: [
        { title: "Preface", pdfPage: 2, children: [] }, { title: "Lamps", pdfPage: 4, children: [] }, { title: "Lamplighter", pdfPage: 5, children: [] },
      ] },
    ];
    const us = [heading(2, "H1", "PREFACE"), unit(2, "P", BODY), heading(4, "P", "LAMPS"), heading(5, "P", "LAMPLIGHTER"), unit(5, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([["Preface"], ["Preface"], ["Lamps"], ["Lamps", "Lamplighter"], ["Lamps", "Lamplighter"]]);
  });

  it("[EXTRACT-010] [EXTRACT-030] a labelled outline node inside a chapter that repeats another chapter's name, as a list of the book's chapters does, is not a chapter", () => {
    const ol: OutlineNode[] = [
      { title: "Chapter 1: Lamps", pdfPage: 2, children: [
        { title: "Using the Book", pdfPage: 3, children: [{ title: "Chapter 1: Lamps", pdfPage: 3, children: [] }, { title: "Chapter 2: Wicks", pdfPage: 3, children: [] }] },
        { title: "Snuffers", pdfPage: 4, children: [] },
      ] },
      { title: "Chapter 2: Wicks", pdfPage: 5, children: [] },
    ];
    const us = [
      heading(2, "P", "LAMPS CHAPTER 1:"),
      heading(3, "H1", "USING THE BOOK"), heading(3, "H2", "CHAPTER 2: WICKS"), unit(3, "P", BODY),
      heading(4, "H1", "SNUFFERS"), unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(2).map((p) => p.headings)).toEqual([
      ["Lamps", "Using the Book", "Wicks"], ["Lamps", "Using the Book", "Wicks"], ["Lamps", "Snuffers"], ["Lamps", "Snuffers"],
    ]);
  });

  it("[EXTRACT-010] [EXTRACT-030] where the outline labels chapters, an unlabelled top-level node is not a chapter and a title page that is not a chapter nests under its chapter", () => {
    const ol: OutlineNode[] = [
      { title: "Lamp Book", pdfPage: 2, children: [
        { title: "Chapter 1: Lamps", pdfPage: 2, children: [{ title: "Glowmoths", pdfPage: 3, children: [{ title: "Moth Lore", pdfPage: 3, children: [] }] }] },
      ] },
      { title: "Glossary", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(2, "P", "LAMPS CHAPTER 1:"),
      heading(3, "P", "GLOWMOTHS"), heading(3, "H1", "MOTH LORE"), unit(3, "P", BODY),
      heading(4, "H1", "GLOSSARY"), unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"], ["Lamps", "Glowmoths"], ["Lamps", "Glowmoths", "Moth Lore"], ["Lamps", "Glowmoths", "Moth Lore"],
      ["Glossary"], ["Glossary"],
    ]);
  });

  it("[EXTRACT-010] an appendix title printed as a styled title starts a new top level even with section headings on its page", () => {
    const ol: OutlineNode[] = [
      { title: "Chapter 1: Lamps", pdfPage: 2, children: [{ title: "Hazard Appendix", pdfPage: 3, children: [{ title: "List of Hazards", pdfPage: 3, children: [] }] }] },
      { title: "Chapter 2: Wicks", pdfPage: 5, children: [] },
    ];
    const us = [
      heading(3, "P", "HAZARD APPENDIX"), heading(3, "H1", "LIST OF HAZARDS"), heading(4, "H2", "SMOKE"), unit(4, "P", BODY),
      heading(5, "P", "WICKS CHAPTER 2:"), unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Hazard Appendix"], ["Hazard Appendix", "List of Hazards"], ["Hazard Appendix", "List of Hazards", "Smoke"], ["Hazard Appendix", "List of Hazards", "Smoke"],
      ["Wicks"], ["Wicks"],
    ]);
  });
});

describe("buildPaths printed nesting", () => {
  it("[EXTRACT-010] a heading printed like a level on the path is that level's sibling, whatever the outline nests", () => {
    const ol: OutlineNode[] = [
      { title: "Lamplighter", pdfPage: 2, children: [{ title: "Class Features", pdfPage: 2, children: [
        { title: "Lamplighter Feats", pdfPage: 2, children: [{ title: "Bright Tongue (19th)", pdfPage: 3, children: [] }] },
      ] }] },
    ];
    const us = [
      heading(2, "H1", "CLASS FEATURES"), heading(2, "H2", "LAMPLIGHTER FEATS"), unit(2, "P", BODY),
      heading(3, "H2", "BRIGHT TONGUE 19TH"), unit(3, "P", BODY), heading(3, "H3", "GLEAM"), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(3).map((p) => p.headings)).toEqual([
      ["Class Features", "Bright Tongue"], ["Class Features", "Bright Tongue"],
      ["Class Features", "Bright Tongue", "Gleam"], ["Class Features", "Bright Tongue", "Gleam"],
    ]);
  });

  it("[EXTRACT-010] a heading printed much larger than a level on the path closes that level", () => {
    const ol: OutlineNode[] = [
      { title: "Guide", pdfPage: 2, children: [{ title: "Reading Entries", pdfPage: 2, children: [{ title: "Lamplighter", pdfPage: 3, children: [] }] }] },
    ];
    const us = [
      heading(2, "H1", "READING ENTRIES"), unit(2, "P", BODY),
      heading(3, "P", "LAMPLIGHTER"), heading(3, "H1", "CLASS FEATURES"), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(2).map((p) => p.headings)).toEqual([["Lamplighter"], ["Lamplighter", "Class Features"], ["Lamplighter", "Class Features"]]);
  });

  it("[EXTRACT-010] a heading printed again below a level of the same name is its own level", () => {
    const ol: OutlineNode[] = [
      { title: "Lamps", pdfPage: 2, children: [{ title: "Lamps", pdfPage: 3, children: [{ title: "Oil", pdfPage: 3, children: [] }] }] },
    ];
    const us = [
      heading(2, "P", "LAMPS"), unit(2, "P", BODY),
      heading(3, "H1", "LAMPS"), unit(3, "P", BODY), heading(3, "H1", "OIL"), heading(3, "H2", "OIL"), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"], ["Lamps"], ["Lamps", "Lamps"], ["Lamps", "Lamps"], ["Lamps", "Oil"], ["Lamps", "Oil", "Oil"], ["Lamps", "Oil", "Oil"],
    ]);
  });

  it("[EXTRACT-010] an outline ancestor's printed heading reached again after its descendant takes the ancestor's level", () => {
    const ol: OutlineNode[] = [{ title: "Lamps", pdfPage: 1, children: [{ title: "Wick Lore", pdfPage: 2, children: [{ title: "Wick Shapes", pdfPage: 2, children: [] }] }] }];
    const us = [heading(1, "P", "LAMPS"), heading(2, "H2", "WICK SHAPES"), unit(2, "P", BODY), heading(2, "H1", "WICK LORE"), unit(2, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([["Lamps"], ["Lamps", "Wick Lore", "Wick Shapes"], ["Lamps", "Wick Lore", "Wick Shapes"], ["Lamps", "Wick Lore"], ["Lamps", "Wick Lore"]]);
  });

  it("[EXTRACT-010] a level closed by a heading of its own style or a larger one is not reopened as a later heading's outline ancestor", () => {
    const ol: OutlineNode[] = [
      { title: "Lamps", pdfPage: 1, children: [{ title: "Reading Entries", pdfPage: 2, children: [{ title: "Kinds", pdfPage: 3, children: [
        { title: "Lamplighter", pdfPage: 3, children: [{ title: "Class Features", pdfPage: 3, children: [
          { title: "Lamplighter Feats", pdfPage: 3, children: [{ title: "Skill Boosts (2nd)", pdfPage: 4, children: [] }] },
        ] }] },
        { title: "Glowsmith", pdfPage: 5, children: [] },
      ] }] }] },
    ];
    const us = [
      heading(1, "P", "LAMPS"),
      heading(2, "H1", "READING ENTRIES"), unit(2, "P", BODY),
      heading(3, "P", "LAMPLIGHTER"), heading(3, "H1", "CLASS FEATURES"), heading(3, "H2", "LAMPLIGHTER FEATS"), unit(3, "P", BODY),
      heading(4, "H2", "WICK FEATS 2ND"), unit(4, "P", BODY), heading(4, "H2", "SKILL BOOSTS 2ND"), unit(4, "P", BODY),
      heading(5, "P", "GLOWSMITH"), unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(7).map((p) => p.headings)).toEqual([
      ["Lamps", "Lamplighter", "Class Features", "Wick Feats"], ["Lamps", "Lamplighter", "Class Features", "Wick Feats"],
      ["Lamps", "Lamplighter", "Class Features", "Skill Boosts"], ["Lamps", "Lamplighter", "Class Features", "Skill Boosts"],
      ["Lamps", "Glowsmith"], ["Lamps", "Glowsmith"],
    ]);
  });

  it("[EXTRACT-010] a heading that repeats a level's name is its own level in its own style, so a later heading in that style is its sibling", () => {
    const ol: OutlineNode[] = [
      { title: "Guide", pdfPage: 2, children: [{ title: "Wick Care", pdfPage: 3, children: [{ title: "Soot Damage", pdfPage: 3, children: [] }] }] },
    ];
    const caption = (text: string): Unit => heading(3, "P", text, { font: "FixtureCaption", size: 11, structPath: ["Document"] });
    const us = [
      unit(2, "P", BODY), heading(3, "H1", "WICK CARE"), heading(3, "H2", "SOOT DAMAGE"), unit(3, "P", BODY),
      caption("SOOT DAMAGE"), unit(3, "Table", "", { cells: [["a", "b"]] }), caption("WICK FEATURES"), unit(3, "Table", "", { cells: [["c", "d"]] }),
    ];
    const placed = buildPaths(us, ol, { ...config, profiles: { ...config.profiles, tagged: { ...settings, styledHeadingFonts: ["FixtureHeading", "FixtureCaption"] } } }, entry);
    expect(placed.slice(4).map((p) => p.headings)).toEqual([
      ["Wick Care", "Soot Damage", "Soot Damage"], ["Wick Care", "Soot Damage", "Soot Damage"],
      ["Wick Care", "Soot Damage", "Wick Features"], ["Wick Care", "Soot Damage", "Wick Features"],
    ]);
  });
});
describe("buildPaths outline ancestors", () => {
  const ol = (): OutlineNode[] => [
    {
      title: "Guide", pdfPage: 2, children: [
        { title: "Wick Lore", pdfPage: 2, children: [
          { title: "Wick Shapes", pdfPage: 3, children: [{ title: "Braided Wicks", pdfPage: 4, children: [] }] },
        ] },
        { title: "Oil Lore", pdfPage: 5, children: [] },
      ],
    },
  ];

  it("[EXTRACT-010] a heading matched to a deep outline node gets every ancestor level printed as a heading, in its printed wording", () => {
    const us = [
      heading(2, "H1", "WICK LORE"), unit(2, "P", BODY),
      unit(3, "P", "WICK SHAPES"), unit(3, "P", BODY),
      heading(4, "H3", "BRAIDED WICKS"), unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol(), config, entry);
    expect(placed.at(-1)?.headings).toEqual(["Wick Lore", "Wick Shapes", "Braided Wicks"]);
  });

  it("[EXTRACT-010] an outline ancestor with no printed heading is left out of the path", () => {
    const us = [heading(2, "H1", "WICK LORE"), unit(2, "P", BODY), unit(3, "P", BODY), heading(4, "H3", "BRAIDED WICKS"), unit(4, "P", BODY)];
    const placed = buildPaths(us, ol(), config, entry);
    expect(placed.at(-1)?.headings).toEqual(["Wick Lore", "Braided Wicks"]);
  });

  it("[EXTRACT-010] a level outside a matched heading's outline branch is not kept above it", () => {
    const us = [
      heading(2, "H1", "OIL LORE"), heading(2, "H2", "OIL KINDS"), unit(2, "P", BODY),
      unit(3, "P", "WICK LORE"), unit(3, "P", "WICK SHAPES"), heading(4, "H3", "BRAIDED WICKS"), unit(4, "P", BODY),
    ];
    const ol2: OutlineNode[] = [{ title: "Guide", pdfPage: 2, children: [
      { title: "Oil Lore", pdfPage: 2, children: [{ title: "Oil Kinds", pdfPage: 2, children: [] }] },
      { title: "Wick Lore", pdfPage: 3, children: [{ title: "Wick Shapes", pdfPage: 3, children: [{ title: "Braided Wicks", pdfPage: 4, children: [] }] }] },
    ] }];
    const placed = buildPaths(us, ol2, config, entry);
    expect(placed.at(-1)?.headings).toEqual(["Wick Lore", "Wick Shapes", "Braided Wicks"]);
  });

  it("[EXTRACT-010] an unmatched heading gets the printed levels of the outline node it follows and that node's ancestors", () => {
    const us = [
      heading(2, "H1", "WICK LORE"), unit(2, "P", BODY),
      unit(3, "P", "WICK SHAPES"), unit(3, "P", BODY),
      heading(4, "H3", "THREAD COUNTS"), unit(4, "P", BODY),
    ];
    const noDeep = ol();
    ((((noDeep[0] as OutlineNode).children[0] as OutlineNode).children[0] as OutlineNode).children = []);
    const placed = buildPaths(us, noDeep, config, entry);
    expect(placed.at(-1)?.headings).toEqual(["Wick Lore", "Wick Shapes", "Thread Counts"]);
  });

  it("[EXTRACT-012] a chapter level printed in capitals only is title case", () => {
    const caps: OutlineNode[] = [{ title: "LAMP CARE", pdfPage: 2, children: [{ title: "Oil Types", pdfPage: 3, children: [] }] }];
    const placed = buildPaths([heading(2, "P", "LAMP CARE"), heading(3, "H1", "OIL TYPES"), unit(3, "P", BODY)], caps, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([["Lamp Care"], ["Lamp Care", "Oil Types"], ["Lamp Care", "Oil Types"]]);
  });
});
describe("buildPaths outline typos", () => {
  const ol: OutlineNode[] = [
    { title: "Guide", pdfPage: 2, children: [{ title: "Lanterrn Care", pdfPage: 3, children: [{ title: "Trimming", pdfPage: 3, children: [] }] }] },
  ];

  it("[EXTRACT-010] an outline node whose name is one letter off the printed heading on its page still matches it", () => {
    const us = [
      heading(2, "H1", "GUIDE"), unit(2, "P", BODY),
      heading(3, "H1", "LANTERN CARE"), unit(3, "P", BODY), heading(3, "H2", "TRIMMING"), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.at(-1)?.headings).toEqual(["Guide", "Lantern Care", "Trimming"]);
  });

  it("[EXTRACT-010] a name one digit off is not a match", () => {
    const rooms: OutlineNode[] = [{ title: "Guide", pdfPage: 2, children: [{ title: "Lamp Room 1", pdfPage: 3, children: [] }] }];
    const us = [heading(2, "H1", "GUIDE"), unit(2, "P", BODY), heading(3, "H1", "LAMP ROOM 2"), unit(3, "P", BODY)];
    const placed = buildPaths(us, rooms, config, entry);
    expect(placed.find((p) => p.text === "LAMP ROOM 2")?.heading?.source).not.toBe("outline");
  });

  it("[EXTRACT-010] a short name one letter off is not a match", () => {
    const short: OutlineNode[] = [{ title: "Guide", pdfPage: 2, children: [{ title: "Oils", pdfPage: 3, children: [] }] }];
    const us = [heading(2, "H1", "GUIDE"), unit(2, "P", BODY), heading(3, "H1", "OIL"), unit(3, "P", BODY)];
    const placed = buildPaths(us, short, config, entry);
    expect(placed.find((p) => p.text === "OIL")?.heading?.source).not.toBe("outline");
  });
});

describe("buildPaths printed chapter titles", () => {
  it("[EXTRACT-010] a chapter title printed alone on the page before its outline node is the chapter level from that page", () => {
    const ol: OutlineNode[] = [
      { title: "Frontmatter", pdfPage: 1, children: [{ title: "Credits", pdfPage: 1, children: [] }] },
      { title: "Lanterns", pdfPage: 3, children: [{ title: "Glass Lanterns", pdfPage: 3, children: [] }] },
    ];
    const us = [
      heading(1, "H1", "CREDITS"), unit(1, "P", BODY),
      heading(2, "P", "LANTERNS"), unit(2, "P", BODY),
      heading(3, "H1", "GLASS LANTERNS"), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Credits"], ["Credits"], ["Lanterns"], ["Lanterns"], ["Lanterns", "Glass Lanterns"], ["Lanterns", "Glass Lanterns"],
    ]);
    expect(placed[2]?.heading).toEqual({ level: 1, source: "outline" });
  });

  it("[EXTRACT-010] a chapter title printed as the last words of its outline name, two pages early, is the chapter level", () => {
    const ol: OutlineNode[] = [
      { title: "Wicks", pdfPage: 1, children: [{ title: "Snuffers", pdfPage: 1, children: [] }] },
      { title: "Old Lanterns", pdfPage: 4, children: [{ title: "Brass", pdfPage: 4, children: [] }] },
    ];
    const us = [
      heading(1, "P", "WICKS"), heading(1, "H1", "SNUFFERS"), unit(1, "P", BODY),
      heading(2, "H1", "LANTERNS"), unit(2, "P", BODY), unit(3, "P", BODY),
      heading(4, "H1", "BRASS"), unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Wicks"], ["Wicks", "Snuffers"], ["Wicks", "Snuffers"],
      ["Lanterns"], ["Lanterns"], ["Lanterns"], ["Lanterns", "Brass"], ["Lanterns", "Brass"],
    ]);
  });

  it("[EXTRACT-010] a chapter's name printed more than two pages early, or beside other headings, is no chapter level", () => {
    const ol: OutlineNode[] = [
      { title: "Wicks", pdfPage: 1, children: [{ title: "Snuffers", pdfPage: 1, children: [] }] },
      { title: "Lanterns", pdfPage: 5, children: [] },
    ];
    const us = [
      heading(1, "P", "WICKS"), heading(1, "H1", "SNUFFERS"), unit(1, "P", BODY),
      heading(2, "P", "LANTERNS"), unit(2, "P", BODY), unit(3, "P", BODY),
      heading(4, "P", "LANTERNS"), heading(4, "H1", "WICK CARE"), unit(4, "P", BODY),
      unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    for (const p of placed.filter((x) => x.pdfPage < 5)) expect(p.headings[0]).toBe("Wicks");
    expect(placed.at(-1)?.headings).toEqual([]);
  });

  it("[EXTRACT-010] a title piece set on the same line as a wrapped title's last line, after body text in reading order, joins that title", () => {
    const ol: OutlineNode[] = [
      { title: "Frontmatter", pdfPage: 1, children: [] },
      { title: "Welcome to Lamp Hall!", pdfPage: 2, children: [{ title: "Getting Lit", pdfPage: 3, children: [] }] },
    ];
    const us = [
      unit(1, "P", BODY),
      heading(2, "H1", "WELCOME TO", { size: 20, bbox: [200, 550, 560, 570] }),
      heading(2, "H1", "LAMP", { size: 20, bbox: [120, 516, 390, 537] }),
      unit(2, "P", BODY, { bbox: [40, 300, 280, 500] }), unit(2, "P", BODY, { bbox: [300, 300, 560, 500] }),
      heading(2, "H1", "HALL!", { size: 20, bbox: [395, 516, 650, 537] }),
      heading(3, "H1", "GETTING LIT", { size: 20 }), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => [p.text, p.headings])).toEqual([
      [BODY, []],
      ["WELCOME TO LAMP HALL!", ["Welcome to Lamp Hall!"]],
      [BODY, ["Welcome to Lamp Hall!"]], [BODY, ["Welcome to Lamp Hall!"]],
      ["GETTING LIT", ["Welcome to Lamp Hall!", "Getting Lit"]], [BODY, ["Welcome to Lamp Hall!", "Getting Lit"]],
    ]);
    expect(placed[1]?.bbox).toEqual([120, 516, 650, 570]);
  });

  it("[EXTRACT-010] a title piece on another line, or not just after the title's last line, stays apart", () => {
    const us = [
      heading(2, "H1", "LAMP", { size: 20, bbox: [120, 516, 390, 537] }), unit(2, "P", BODY),
      heading(2, "H1", "HALL", { size: 20, bbox: [500, 516, 650, 537] }), unit(2, "P", BODY),
      heading(2, "H1", "OIL", { size: 20, bbox: [120, 200, 390, 221] }), unit(2, "P", BODY),
      heading(2, "H1", "WICK", { size: 20, bbox: [395, 100, 650, 121] }),
    ];
    const placed = buildPaths(us, [], config, entry);
    expect(placed.filter((p) => p.role === "H1").map((p) => p.text)).toEqual(["LAMP", "HALL", "OIL", "WICK"]);
  });
});

describe("buildPaths sheet pages", () => {
  const label = (pdfPage: number, text: string, size = 8): Unit => unit(pdfPage, "MapLabel", text, { structPath: [], size });

  it("[EXTRACT-019] a sheet page that is its own chapter takes its printed title as the chapter level", () => {
    const ol: OutlineNode[] = [
      { title: "Lamps", pdfPage: 1, children: [{ title: "Oil", pdfPage: 1, children: [] }] },
      { title: "Lamp Sheet", pdfPage: 2, children: [] },
      { title: "Backmatter", pdfPage: 4, children: [] },
    ];
    const us = [
      heading(1, "P", "LAMPS"), heading(1, "H1", "OIL"), unit(1, "P", BODY),
      label(2, "Lamp Name"), label(2, "Lamp Sheet", 14), label(2, "Wick Length"),
      label(3, "Lamp Name"), label(3, "Lamp Sheet", 14),
      unit(4, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.map((p) => p.headings)).toEqual([
      ["Lamps"], ["Lamps", "Oil"], ["Lamps", "Oil"],
      ["Lamp Sheet"], ["Lamp Sheet"], ["Lamp Sheet"], ["Lamp Sheet"], ["Lamp Sheet"],
      [],
    ]);
    expect(placed.filter((p) => p.role === "MapLabel").every((p) => p.heading === undefined)).toBe(true);
  });

  it("[EXTRACT-019] map labels on a page of a chapter that has a level keep that path", () => {
    const ol: OutlineNode[] = [{ title: "Lamps", pdfPage: 1, children: [{ title: "Oil", pdfPage: 1, children: [] }] }];
    const us = [heading(1, "P", "LAMPS"), heading(1, "H1", "OIL"), unit(1, "P", BODY), label(2, "Lamps"), label(2, "Wick")];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(3).map((p) => p.headings)).toEqual([["Lamps", "Oil"], ["Lamps", "Oil"]]);
  });
  it("[EXTRACT-030] [EXTRACT-019] a map label is never a sidebar title or a path level, whatever its outline node or font", () => {
    const ol: OutlineNode[] = [{ title: "Lamps", pdfPage: 1, children: [{ title: "Oil", pdfPage: 1, children: [] }, { title: "Sidebar: Wick Room", pdfPage: 2, children: [] }] }];
    const us = [
      heading(1, "P", "LAMPS"), heading(1, "H1", "OIL"), unit(1, "P", BODY),
      label(2, "Wick Room"), unit(2, "MapLabel", "Lamp Hall", { structPath: [], font: "FixtureSidebar", size: 8 }), label(2, "Oil Store"),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.slice(3).map((p) => [p.headings, p.heading, p.sidebar])).toEqual([
      [["Lamps", "Oil"], undefined, undefined], [["Lamps", "Oil"], undefined, undefined], [["Lamps", "Oil"], undefined, undefined],
    ]);
  });
});

describe("buildPaths art captions", () => {
  const ol: OutlineNode[] = [{ title: "Bestiary", pdfPage: 2, children: [{ title: "Lamp Moths", pdfPage: 2, children: [] }] }];
  const statHead = (pdfPage: number, text: string): Unit => unit(pdfPage, "P", text, { font: "FixtureHeading", size: 24 });

  it("[EXTRACT-011] a styled line repeating a stat block's name on its page or the next is an art caption, not a path level", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"), unit(2, "P", BODY), statHead(2, "GLOW MOTH CREATURE 2"), unit(2, "P", BODY),
      statHead(2, "DIM MOTH CREATURE 3"), unit(2, "P", BODY), statHead(3, "GLOW MOTH"), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    const caption = placed.find((p) => p.pdfPage === 3 && p.text === "GLOW MOTH");
    expect(caption?.heading).toBeUndefined();
    expect(caption?.role).toBe("Caption");
    expect(placed.at(-1)?.headings).toEqual(["Lamp Moths"]);
  });

  it("[EXTRACT-011] a structural heading repeating a stat block's name stays a heading", () => {
    const us = [heading(2, "H1", "LAMP MOTHS"), heading(2, "H2", "GLOW MOTH"), statHead(2, "GLOW MOTH CREATURE 2"), unit(2, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "GLOW MOTH")?.heading).toBeDefined();
  });

  it("[EXTRACT-011] a styled line whose next heading is its own stat block is the block's title, not a caption", () => {
    const us = [heading(2, "H1", "LAMP MOTHS"), statHead(2, "GLOW MOTH"), unit(2, "P", BODY), statHead(2, "GLOW MOTH CREATURE 2"), unit(2, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    const title = placed.find((p) => p.text === "GLOW MOTH");
    expect(title?.heading).toBeDefined();
    expect(placed.find((p) => p.text === BODY)?.headings.at(-1)).toBe("Glow Moth");
  });

  it("[EXTRACT-011] a styled line repeating a feat's name is not taken for a caption", () => {
    const us = [heading(2, "H1", "LAMP MOTHS"), statHead(2, "WICK TRIMMING"), statHead(2, "WICK TRIMMING FEAT 1"), unit(2, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "WICK TRIMMING")?.heading).toBeDefined();
  });

  it("[EXTRACT-011] styled lines ending a page with no text after them, naming entries printed up to two pages before, are art captions", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"), statHead(2, "WICK TRIMMING FEAT 1"), unit(2, "P", BODY), statHead(2, "SNUFFING FEAT 1"), unit(2, "P", BODY),
      statHead(2, "GLASS CHIMNEY FEAT 2"), unit(2, "P", BODY), heading(4, "H2", "TALLOW"), unit(4, "P", BODY),
      statHead(4, "WICK TRIMMING"), statHead(4, "SNUFFING/GLASS CHIMNEY"), statHead(5, "BEESWAX FEAT 3"), unit(5, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    for (const text of ["WICK TRIMMING", "SNUFFING/GLASS CHIMNEY"]) expect(placed.find((p) => p.text === text)?.role).toBe("Caption");
    expect(placed.find((p) => p.text === "BEESWAX FEAT 3")?.headings).toEqual(["Lamp Moths", "Tallow"]);
  });

  it("[EXTRACT-011] a styled line naming an earlier entry stays a heading when text follows it on its page", () => {
    const us = [heading(2, "H1", "LAMP MOTHS"), statHead(2, "WICK TRIMMING FEAT 1"), unit(2, "P", BODY), statHead(3, "WICK TRIMMING"), unit(3, "P", "Invented body text under the repeated name.")];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "WICK TRIMMING")?.heading).toBeDefined();
  });

  it("[EXTRACT-011] a styled line ending a page is not a caption when the next entry is its own", () => {
    const us = [heading(2, "H1", "LAMP MOTHS"), statHead(2, "WICK TRIMMING FEAT 1"), unit(2, "P", BODY), statHead(3, "SNUFFING FEAT 1"), unit(3, "P", BODY), statHead(3, "WICK TRIMMING"), statHead(4, "WICK TRIMMING FEAT 2"), unit(4, "P", BODY)];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.find((p) => p.text === "WICK TRIMMING")?.role).not.toBe("Caption");
  });

  it("[EXTRACT-011] every line of a page-ending caption run is a caption when one of them names an entry printed within two pages after", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"), statHead(2, "WICK TRIMMING FEAT 1"), unit(2, "P", BODY),
      statHead(2, "CANDLE SNUFFER"), statHead(2, "BEESWAX"), statHead(3, "HONEYCOMB FEAT 3"), unit(3, "P", BODY), statHead(3, "BEESWAX FEAT 4"), unit(3, "P", BODY),
    ];
    const placed = buildPaths(us, ol, config, entry);
    for (const text of ["CANDLE SNUFFER", "BEESWAX"]) expect(placed.find((p) => p.text === text)?.role).toBe("Caption");
  });
  it("[EXTRACT-011] a non-heading line set larger than the body that repeats a stat block's name on a facing page is an art caption", () => {
    const us = [
      heading(2, "H1", "LAMP MOTHS"), statHead(2, "GLOW MOTH CREATURE 2"), unit(2, "P", BODY),
      unit(3, "P", BODY), unit(3, "P", "GLOW MOTH", { font: "FixtureCaption", size: 12 }), unit(3, "P", "DIM MOTH", { font: "FixtureCaption", size: 12 }),
      unit(3, "P", "GLOW MOTH"),
    ];
    const placed = buildPaths(us, ol, config, entry);
    expect(placed.filter((p) => p.text === "GLOW MOTH").map((p) => p.role)).toEqual(["Caption", "P"]);
    expect(placed.find((p) => p.text === "DIM MOTH")?.role).toBe("P");
  });
});
