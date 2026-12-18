// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../extract/config.ts";
import {
  absalomOutline,
  absalomUnits,
} from "../../extract/profiles/absalom.ts";
import { readPdf } from "../../extract/pdf/reader.ts";
import type {
  ProfileSettings,
  RawDoc,
  TextItem,
  Unit,
} from "../../extract/types.ts";
import {
  cleanupFixtures,
  untaggedPuaBook,
  writeFixture,
} from "../pdf-fixture.ts";

afterEach(cleanupFixtures);

const settings: ProfileSettings = loadConfig().profiles.absalom;

function item(
  str: string,
  x: number,
  y: number,
  size: number,
  o: Partial<TextItem> = {},
): TextItem {
  return {
    str,
    x,
    y,
    w: str.length * size * 0.5,
    h: size,
    font: "Body",
    size,
    hasEOL: true,
    ...o,
  };
}
function docOf(items: TextItem[]): RawDoc {
  return {
    file: "x.pdf",
    sha256: "0".repeat(64),
    pdfPages: 1,
    outline: [],
    pages: [{ pdfPage: 1, width: 752, height: 970, items }],
  };
}

describe("absalom profile", () => {
  it("[EXTRACT-016] the glyph map lives in books.yaml and gives the five tokens and fi", () => {
    expect(settings.glyphMap).toEqual({
      "U+0230": "one-action",
      "U+E002": "two-actions",
      "U+E001": "three-actions",
      "U+E003": "free-action",
      "U+E004": "reaction",
      "U+E000": "fi",
    });
  });

  it("[EXTRACT-016] PUA text maps to ASCII", async () => {
    const doc = await readPdf(writeFixture(untaggedPuaBook()));
    const units = absalomUnits(doc, settings);
    const texts = units.map((u) => u.text);
    expect(texts).toContain("FIXTURE ALMANAC");
    expect(texts).toContain(
      "Lanterns hang over the quiet harbor and sway in the wind. Each keeper trims a wick by hand before the evening tide.",
    );
    expect(units.every((u) => !/[\u{F0000}-\u{FFFFD}]/u.test(u.text))).toBe(
      true,
    );
  });

  it("[EXTRACT-016] glyph map gives the five tokens and fi", async () => {
    const doc = await readPdf(writeFixture(untaggedPuaBook()));
    const units = absalomUnits(doc, settings);
    expect(units.map((u) => u.text)).toContain(
      "The bonfire is lafit and bright.",
    );
    const actions = units.find(
      (u) => u.pdfPage === 2 && u.text.startsWith("Actions:"),
    );
    expect(actions?.text).toBe(
      "Actions: [one-action] [two-actions] [three-actions] [reaction] [free-action]",
    );
  });

  it("[EXTRACT-016] headings by size relative to the page's body mode, all needsReview", async () => {
    const doc = await readPdf(writeFixture(untaggedPuaBook()));
    const heads = absalomUnits(doc, settings).filter((u) =>
      u.role.startsWith("H"),
    );
    expect(heads).toHaveLength(1);
    expect(heads[0]).toMatchObject({
      role: "H1",
      text: "FIXTURE ALMANAC",
      pdfPage: 1,
      needsReview: ["absalom-heading"],
    });

    const ranked = absalomUnits(
      docOf([
        item("Big", 60, 900, 20),
        item("Medium", 60, 860, 15),
        item("Another medium", 60, 820, 15),
        ...[0, 1, 2].map((i) =>
          item(`body line number ${i} with some words`, 60, 780 - i * 12, 10),
        ),
        item("Slightly larger", 60, 700, 11),
      ]),
      settings,
    );
    expect(
      ranked.filter((u) => u.role.startsWith("H")).map((u) => [u.role, u.text]),
    ).toEqual([
      ["H1", "Big"],
      ["H2", "Medium"],
      ["H2", "Another medium"],
    ]);
    expect(
      ranked
        .filter((u) => u.role.startsWith("H"))
        .every((u) => u.needsReview?.[0] === "absalom-heading"),
    ).toBe(true);
    expect(ranked.find((u) => u.text.startsWith("body line"))?.role).toBe("P");
  });

  it("[EXTRACT-016] two columns stay separate paragraphs", async () => {
    const doc = await readPdf(writeFixture(untaggedPuaBook()));
    const body = absalomUnits(doc, settings).filter(
      (u) => u.role === "P" && u.pdfPage === 1,
    );
    expect(body.map((u) => u.text)).toEqual([
      "Lanterns hang over the quiet harbor and sway in the wind. Each keeper trims a wick by hand before the evening tide.",
      "The bonfire is lafit and bright.",
      "Travelers read the signal flags and plan a route past the reef. A careful pilot never rushes through the narrow channel.",
    ]);
    expect(body[1]?.bbox[2]).toBeLessThan(body[2]?.bbox[0] ?? 0);
  });

  it("[EXTRACT-016] a gap over 1.5 line heights starts a new paragraph", () => {
    const units = absalomUnits(
      docOf([
        item("one", 60, 800, 10),
        item("two", 60, 788, 10),
        item("three", 60, 740, 10),
      ]),
      settings,
    );
    expect(units.map((u) => u.text)).toEqual(["one two", "three"]);
  });

  it("[EXTRACT-016] AG date tokens are upper-cased", () => {
    const units = absalomUnits(
      docOf([
        item("In 4722 ag the station fell; 4723 Ag followed.", 60, 800, 10),
      ]),
      settings,
    );
    expect(units[0]?.text).toBe(
      "In 4722 AG the station fell; 4723 AG followed.",
    );
  });

  it("[EXTRACT-016] a multi-item left line stays in its column", () => {
    const rows = [0, 1, 2].flatMap((r) => [
      item(`Left ${r}`, 60, 800 - r * 12, 10, { w: 40, hasEOL: false }),
      item("bold", 103, 800 - r * 12, 10, { w: 20, hasEOL: false }),
      item(`Right ${r}`, 400, 800 - r * 12, 10),
    ]);
    const units = absalomUnits(docOf(rows), settings);
    expect(units.map((u) => u.text)).toEqual([
      "Left 0 bold Left 1 bold Left 2 bold",
      "Right 0 Right 1 Right 2",
    ]);
  });

  it("[EXTRACT-016] real geometry: a 29 pt gutter at 11.3 pt body, several items per line, same baselines", () => {
    const rows: TextItem[] = [];
    const word = (x: number, y: number, n: number): TextItem =>
      item("w".repeat(n), x, y, 11.3, { w: n * 5.6, hasEOL: false });
    for (let r = 0; r < 8; r++) {
      const y = 800 - r * 13.5;
      const span = 200 + (r % 4) * 24;
      for (const x0 of [82, 384]) {
        rows.push(word(x0, y, 10));
        rows.push(word(x0 + 10 * 5.6 + 3, y, 12));
        const x = x0 + 22 * 5.6 + 6;
        rows.push(word(x, y, Math.round((span - (x - x0)) / 5.6)));
      }
    }
    const units = absalomUnits(docOf(rows), settings);
    expect(units).toHaveLength(2);
    expect(units.every((u) => u.bbox[2] < 376 || u.bbox[0] > 376)).toBe(true);
    expect(units[0]?.bbox[0]).toBeLessThan(100);
    expect(units[1]?.bbox[0]).toBeGreaterThan(380);
  });

  it("[EXTRACT-016] indented lines inside the left column do not bridge the columns", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 6; r++) {
      const y = 800 - r * 13.5;
      const x = r % 2 === 0 ? 82 : 200;
      rows.push(
        item(`left ${r}`, x, y, 11.3, { w: 100 + (r % 3) * 20, hasEOL: false }),
      );
      rows.push(item(`cell ${r}`, 250, y, 11.3, { w: 90, hasEOL: false }));
      rows.push(item(`right ${r}`, 384, y, 11.3, { w: 240 }));
    }
    const units = absalomUnits(docOf(rows), settings);
    expect(units.every((u) => u.bbox[2] < 376 || u.bbox[0] > 376)).toBe(true);
    expect(units).toHaveLength(2);
  });

  it("[EXTRACT-016] a centred heading above a left-column body comes out before it", () => {
    const units = absalomUnits(
      docOf([
        item("Centred heading", 300, 900, 16),
        ...[0, 1, 2].map((i) =>
          item(`body line ${i} with words`, 60, 850 - i * 12, 10),
        ),
      ]),
      settings,
    );
    expect(units.map((u) => [u.role, u.text])).toEqual([
      ["H1", "Centred heading"],
      [
        "P",
        "body line 0 with words body line 1 with words body line 2 with words",
      ],
    ]);
  });

  it("[EXTRACT-016] a full-width line between two-column bands keeps y order", () => {
    const col = (x: number, y: number, t: string): TextItem =>
      item(t, x, y, 10);
    const band = (y: number, t: string): TextItem[] =>
      [0, 1, 2].flatMap((k) => [
        col(60, y - k * 12, `${t}L${k}`),
        col(400, y - k * 12, `${t}R${k}`),
      ]);
    const units = absalomUnits(
      docOf([
        ...band(800, "a"),
        item("Wide heading", 120, 740, 16, { w: 300 }),
        ...band(700, "b"),
      ]),
      settings,
    );
    expect(units.map((u) => u.text)).toEqual([
      "aL0 aL1 aL2",
      "aR0 aR1 aR2",
      "Wide heading",
      "bL0 bL1 bL2",
      "bR0 bR1 bR2",
    ]);
  });

  it("[EXTRACT-016] the column starts at its first line even when indented lines leave the gap before it free", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 8; r++) {
      const y = 800 - r * 13.5;
      rows.push(item(`left ${r}`, 82, y, 11.3, { w: 200 + (r % 3) * 20 }));
      rows.push(item(`right ${r}`, r < 5 ? 395 : 384, y, 11.3, { w: 200 }));
    }
    const units = absalomUnits(docOf(rows), settings);
    expect(units).toHaveLength(2);
    expect(units[1]?.bbox[0]).toBe(384);
    expect(units[1]?.text.startsWith("right 0")).toBe(true);
  });

  it("[EXTRACT-016] a right column that starts inside the gutter run, where text wraps an illustration, stays a column", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 12; r++) {
      const y = 800 - r * 13.5;
      rows.push(item(`left ${r}`, 82, y, 11.3, { w: 200 }));
      rows.push(
        item(`right ${r}`, r < 3 ? 300 : 360, y, 11.3, {
          w: r < 3 ? 260 : 200,
        }),
      );
    }
    const units = absalomUnits(docOf(rows), settings);
    expect(units).toHaveLength(2);
    expect(units[0]?.text.startsWith("left 0")).toBe(true);
    expect(units[0]?.text.includes("right")).toBe(false);
    expect(units[1]?.text.startsWith("right 0")).toBe(true);
  });

  it("[EXTRACT-016] a short label sitting across the gutter between two text runs does not break the columns", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 12; r++) {
      const y = 800 - r * 13.5;
      rows.push(item(`left ${r}`, 82, y, 11.3, { w: r === 5 ? 183 : 272 }));
      rows.push(
        item(`right ${r}`, r === 5 ? 450 : 372, y, 11.3, {
          w: r === 5 ? 120 : 273,
        }),
      );
    }
    rows.push(
      item("CAPTION", 342, 800 - 5 * 13.5 - 1, 12.5, { w: 43, font: "Label" }),
    );
    const texts = absalomUnits(docOf(rows), settings).map((u) => u.text);
    const left = texts.findIndex((t) => t.startsWith("left 0"));
    const right = texts.findIndex((t) => t.startsWith("right 0"));
    expect(texts[left]).toContain("left 11");
    expect(texts[right]).toContain("right 11");
    expect(texts[left]?.includes("CAPTION")).toBe(false);
    expect(texts).toContain("CAPTION");
    expect(left).toBeLessThan(right);
  });

  it("[EXTRACT-016] a heading whose pieces abut across the gutter stays one line; headings apart in each column do not join", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 12; r++) {
      const y = 800 - r * 13.5;
      rows.push(item(`left ${r}`, 82, y, 11.3, { w: 272 }));
      rows.push(item(`right ${r}`, 372, y, 11.3, { w: 273 }));
    }
    // Pieces tracked 1.2 x size per character, 4 pt apart across the gutter run (354 to 372).
    rows.push(
      item("HARB", 250, 900, 22, { w: 110, font: "Display", hasEOL: false }),
    );
    rows.push(
      item("OUR", 364, 900, 22, { w: 76, font: "Display", hasEOL: false }),
    );
    rows.push(
      item("WEST", 82, 830, 22, { w: 80, font: "Display", hasEOL: false }),
    );
    rows.push(
      item("EAST", 372, 830, 22, { w: 80, font: "Display", hasEOL: false }),
    );
    const texts = absalomUnits(docOf(rows), settings).map((u) => u.text);
    expect(texts).toContain("HARBOUR");
    expect(texts).toContain("WEST");
    expect(texts).toContain("EAST");
  });

  it("[EXTRACT-016] a heading joined across the gutter leaves the body text after it in the right column", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 12; r++) {
      const y = 800 - r * 13.5;
      rows.push(item(`left ${r}`, 82, y, 11.3, { w: 200 }));
      rows.push(item(`right ${r}`, 395, y, 11.3, { w: 200 }));
    }
    // The heading's last pieces start just right of the gutter run's midpoint, on the same baseline as a right-column line.
    const y = 800 - 12 * 13.5;
    rows.push(
      item("SONIC FLARE", 82, y, 14.5, { w: 250, font: "Head", hasEOL: false }),
    );
    rows.push(item(" ", 332, y, 14.5, { w: 4, font: "Head", hasEOL: false }));
    rows.push(
      item("ITEM", 339, y, 14.5, { w: 26, font: "Head", hasEOL: false }),
    );
    rows.push(item("0+", 372, y, 14.5, { w: 13, font: "Head", hasEOL: false }));
    rows.push(item("two rounds", 408, y, 11.3, { w: 60 }));
    const units = absalomUnits(docOf(rows), settings);
    const heading = units.find((u) => u.text.startsWith("SONIC FLARE"));
    expect(heading?.text).toBe("SONIC FLARE ITEM 0+");
    expect(
      units
        .find((u) => u.text.startsWith("right 0"))
        ?.text.endsWith("right 11 two rounds"),
    ).toBe(true);
  });

  it("[EXTRACT-016] a body-size word that crosses the gutter in a wrapped line stays in its sentence", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 12; r++) {
      const y = 800 - r * 13.5;
      rows.push(item(`left ${r}`, 82, y, 11.3, { w: r === 5 ? 183 : 272 }));
      rows.push(
        item(`right ${r}`, r === 5 ? 450 : 372, y, 11.3, {
          w: r === 5 ? 120 : 273,
        }),
      );
    }
    rows.push(item("lantern", 342, 800 - 5 * 13.5, 11.3, { w: 43 }));
    const texts = absalomUnits(docOf(rows), settings).map((u) => u.text);
    expect(texts).not.toContain("lantern");
    expect(texts.some((t) => t.includes("left 5 lantern right 5"))).toBe(true);
  });

  it("[EXTRACT-016] gaps inside one wrapped column are not gutters: its full lines stay in their column", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 12; r++) {
      const y = 800 - r * 13.5;
      rows.push(item(`left ${r}`, 82, y, 11.3, { w: 272 }));
      if (r % 3 === 2) rows.push(item(`right ${r}`, 372, y, 11.3, { w: 273 }));
      else {
        rows.push(item(`rightA ${r}`, 372, y, 11.3, { w: 40 }));
        rows.push(item(`rightB ${r}`, 420, y, 11.3, { w: 100 }));
      }
    }
    const texts = absalomUnits(docOf(rows), settings).map((u) => u.text);
    expect(texts).toHaveLength(2);
    expect(texts[0]?.startsWith("left 0")).toBe(true);
    expect(texts[0]).toContain("left 11");
    expect(texts[1]?.startsWith("rightA 0")).toBe(true);
    expect(texts[1]).toContain("right 11");
  });

  it("[EXTRACT-016] a gap inside the left column just before the real gutter does not hide the gutter", () => {
    const rows: TextItem[] = [];
    for (let r = 0; r < 12; r++) {
      const y = 800 - r * 13.5;
      if (r % 3 === 2) rows.push(item(`left ${r}`, 82, y, 11.3, { w: 272 }));
      else {
        rows.push(item(`leftA ${r}`, 82, y, 11.3, { w: 220 }));
        rows.push(item(`leftB ${r}`, 310, y, 11.3, { w: 44 }));
      }
      rows.push(item(`right ${r}`, 372, y, 11.3, { w: 273 }));
    }
    const texts = absalomUnits(docOf(rows), settings).map((u) => u.text);
    expect(texts).toHaveLength(2);
    expect(texts[0]?.startsWith("leftA 0")).toBe(true);
    expect(texts[0]).toContain("leftB 10");
    expect(texts[0]).not.toContain("right");
    expect(texts[1]?.startsWith("right 0")).toBe(true);
    expect(texts[1]).toContain("right 11");
  });

  it("[EXTRACT-016] a drop cap is read before the first line it sits beside, not with the second", () => {
    const units = absalomUnits(
      docOf([
        item("lpha beta gamma delta", 106, 800, 10, { w: 150 }),
        item("A", 82, 788, 22, { w: 24, h: 24, font: "Cap" }),
        item("epsilon zeta eta theta", 106, 788, 10, { w: 150 }),
        item("iota kappa lambda mu", 82, 776, 10, { w: 150 }),
        item("nu xi omicron pi", 82, 764, 10, { w: 150 }),
      ]),
      settings,
    );
    expect(units).toHaveLength(1);
    expect(units[0]?.text.startsWith("Alpha beta")).toBe(true);
    expect(units[0]?.size).toBe(10);
  });

  it("[EXTRACT-016] tracked text keeps its word gaps and no others", () => {
    const text = "UNCOMMON SMALL";
    const items: TextItem[] = [];
    let x = 82;
    for (const ch of text) {
      if (ch === " ") {
        x += 5;
        continue;
      }
      items.push(item(ch, x, 700, 9, { w: 6, hasEOL: false }));
      x += 6 + 2;
    }
    const units = absalomUnits(
      docOf([
        ...items,
        item("body text line for the page body size", 82, 600, 11.3, {
          w: 200,
        }),
      ]),
      settings,
    );
    expect(units.find((u) => u.text.includes("UNC"))?.text).toBe(
      "UNCOMMON SMALL",
    );
  });

  it("[EXTRACT-016] pdfjs tracked runs (3-character items with an inner space, overlapping) join into words", () => {
    const items: TextItem[] = [];
    let x = 82;
    const push = (str: string, w: number, gap: number): void => {
      items.push(item(str, x, 700, 9, { w, hasEOL: false }));
      x += w + gap;
    };
    for (const s of ["U N", "C O", "M M", "O N"]) push(s, 12, -0.8);
    push(" ", 16.8, -0.8);
    for (const s of ["S M", "A L"]) push(s, 12, -0.8);
    push("L", 6, 0);
    const units = absalomUnits(
      docOf([
        ...items,
        item("body text line for the page body size", 82, 600, 11.3, {
          w: 200,
        }),
      ]),
      settings,
    );
    expect(units.find((u) => u.size === 9)?.text).toBe("UNCOMMON SMALL");
  });

  it("[EXTRACT-016] a display heading tracked wide (1.1 x size or more per character) of whole-word pieces loses its non-break spaces", () => {
    // A line of pieces at 1.4 x size per character: a 0.16 x size gap is tracking, a 0.7 x size gap a word break.
    const tracked = [
      item("LANT", 82, 800, 24, { w: 134.4, hasEOL: false }),
      item(" ", 216, 800, 24, { w: 19, hasEOL: false }),
      item("ERN", 220.2, 800, 24, { w: 100.8, hasEOL: false }),
      item(" ", 320, 800, 24, { w: 40, hasEOL: false }),
      item("HARB", 337.8, 800, 24, { w: 134.4, hasEOL: false }),
      item("OR", 472.2, 800, 24, { w: 67.2, hasEOL: false }),
    ];
    // Whole words at 0.7 x size per character keep a 0.15 x size space.
    const plain = [
      item("REEF", 82, 760, 24, { w: 67.2, hasEOL: false }),
      item(" ", 149.2, 760, 24, { w: 3.6, hasEOL: false }),
      item("PASS", 152.8, 760, 24, { w: 67.2, hasEOL: false }),
    ];
    const body = [700, 685, 670].map((y) =>
      item("body text line for the page body size", 82, y, 10, { w: 200 }),
    );
    const units = absalomUnits(
      docOf([...tracked, ...plain, ...body]),
      settings,
    );
    expect(units.filter((u) => u.size === 24).map((u) => u.text)).toEqual([
      "LANTERN HARBOR",
      "REEF PASS",
    ]);
  });

  it("[EXTRACT-016] a lone item shaped like tracked text keeps its spaces", () => {
    const body = item("body text line for the page body size", 82, 600, 11.3, {
      w: 200,
    });
    const lone = absalomUnits(
      docOf([item("A B", 82, 700, 11.3, { w: 20 }), body]),
      settings,
    );
    expect(lone[0]?.text).toBe("A B");
    const prose = absalomUnits(
      docOf([
        item("then said", 82, 700, 11.3, { w: 50 }),
        item("a I", 135, 700, 11.3, { w: 15 }),
        item("think so", 153, 700, 11.3, { w: 45 }),
        body,
      ]),
      settings,
    );
    expect(prose[0]?.text).toBe("then said a I think so");
    const leader = absalomUnits(
      docOf([
        item(". .", 82, 700, 11.3, { w: 6 }),
        item(". .", 88, 700, 11.3, { w: 6 }),
        item("50", 97, 700, 11.3, { w: 12 }),
        body,
      ]),
      settings,
    );
    expect(leader[0]?.text).toBe(". .. . 50");
  });

  it("[EXTRACT-016] a letter-spaced display heading joins into words and keeps its word gap", () => {
    const body = item("body text line for the page body size", 82, 400, 11.3, {
      w: 200,
    });
    const piece = (str: string, x: number, w: number): TextItem =>
      item(str, x, 700, 20.6, { w, hasEOL: false });
    const gap = (x: number, w: number): TextItem => piece(" ", x, w);
    const title = [
      piece("L", 106, 42.7),
      gap(148, 13),
      piece("A", 151, 36),
      gap(187, 14),
      piece("NTERN", 189, 188),
      gap(377, 43.4),
      piece("H", 393, 31.2),
      gap(424, 14),
      piece("A", 426, 31.1),
      piece("RBOR", 454, 60),
    ];
    const lone = [item("F O U N D R I E S", 214, 520, 20.6, { w: 349 })];
    const units = absalomUnits(docOf([...title, ...lone, body]), settings);
    expect(
      units.filter((u) => u.role.startsWith("H")).map((u) => u.text),
    ).toEqual(["LANTERN HARBOR", "FOUNDRIES"]);
  });

  it("[EXTRACT-016] whole words in a condensed heading keep their word gaps even when the gap is under 0.3 of the size", () => {
    const body = item("body text line for the page body size", 82, 400, 11.3, {
      w: 200,
    });
    const piece = (str: string, x: number, w: number): TextItem =>
      item(str, x, 700, 14.5, { w, hasEOL: false });
    const title = [
      piece("LANTERN", 81.7, 56.6),
      piece(" ", 138.3, 11.8),
      piece("KEEPERS", 140.2, 52.2),
      piece(" ", 192.4, 11.8),
      piece("OFFICER", 194.4, 52.3),
      piece(" ", 246.7, 40),
      piece("FEAT", 291.3, 25.7),
      piece(" ", 317, 9.8),
      piece("6", 318.5, 8),
    ];
    const units = absalomUnits(docOf([...title, body]), settings);
    expect(
      units.filter((u) => u.role.startsWith("H")).map((u) => u.text),
    ).toEqual(["LANTERN KEEPERS OFFICER FEAT 6"]);
  });
});

describe("absalom entry headings", () => {
  const types = loadConfig().entryTypes;
  const body = (y: number): TextItem =>
    item("body text line for the page body size and more", 82, y, 11.3, {
      w: 260,
    });

  it("[EXTRACT-016] an entry-heading line a little over body size is its own heading, with its small uppercase trait line", () => {
    const units = absalomUnits(
      docOf([
        item("LANTERN KEEPER FEAT 4", 82, 800, 13.2, { w: 160 }),
        item("GENERAL SKILL", 82, 786, 7.9, { w: 60 }),
        body(770),
        body(757),
        body(744),
      ]),
      settings,
      types,
    );
    expect(units.map((u) => [u.role, u.text])).toEqual([
      ["H3", "LANTERN KEEPER FEAT 4"],
      ["TraitLine", "GENERAL SKILL"],
      ["P", expect.stringMatching(/^body text/) as unknown as string],
    ]);
    expect(units[0]?.needsReview).toEqual(["absalom-heading"]);
  });

  it("[EXTRACT-016] under a trait line, each line that starts with a label in another font at the left edge is a unit of its own", () => {
    const label = (
      str: string,
      y: number,
      rest: string,
      x = 82,
    ): TextItem[] => [
      item(str, x, y, 11.3, { w: str.length * 6, font: "Bold", hasEOL: false }),
      item(` ${rest}`, x + str.length * 6, y, 11.3, { w: rest.length * 6 }),
    ];
    const units = absalomUnits(
      docOf([
        item("LANTERN EEL CREATURE 3", 82, 800, 13.2, { w: 160 }),
        item("UNCOMMON SMALL ANIMAL", 82, 786, 7.9, { w: 90 }),
        ...label("Sense", 770, "+7; glow sight"),
        ...label("Swim", 755, "30 feet"),
        ...label("Glow Jab", 740, "the eel flashes and every creature within"),
        item("10 feet is dazzled for a round", 93, 725, 11.3, { w: 180 }),
        ...label("Ward", 710, "17"),
        item("plain lead words then the rest of a paragraph", 82, 695, 11.3, {
          w: 260,
        }),
        body(680),
        body(665),
        body(650),
      ]),
      settings,
      types,
    );
    expect(units.map((u) => u.text.split(" ")[0])).toEqual([
      "LANTERN",
      "UNCOMMON",
      "Sense",
      "Swim",
      "Glow",
      "Ward",
      "plain",
    ]);
  });

  it("[EXTRACT-016] a slightly larger line that is not an entry heading stays in its paragraph", () => {
    const units = absalomUnits(
      docOf([
        item("A LANTERN TALE", 82, 800, 13.2, { w: 160 }),
        body(786),
        body(773),
        body(760),
      ]),
      settings,
      types,
    );
    expect(units.map((u) => u.role)).toEqual(["P"]);
  });

  it("[EXTRACT-016] a large line with no letter is not a heading", () => {
    const units = absalomUnits(
      docOf([
        item("8", 400, 880, 16.1, { w: 10 }),
        body(800),
        body(787),
        body(774),
      ]),
      settings,
      types,
    );
    expect(units.filter((u) => u.role.startsWith("H"))).toEqual([]);
  });
});

describe("absalom contents outline", () => {
  const leader = ". . . . . . . . . . . . . . . . . . . .";
  const entry = (
    name: string,
    page: string,
    y: number,
    x = 372,
    lw = 150,
  ): TextItem[] => [
    item(name, x, y, 14, { w: name.length * 6 }),
    item(leader, x + name.length * 6 + 3, y, 14, { w: lw }),
    item(page, x + name.length * 6 + lw + 5, y, 14, { w: 12 }),
  ];
  const contents: TextItem[] = [
    item("FIXTURE PROLOGUE", 85, 700, 13, { w: 150 }),
    ...entry("Dawn Watch", "1", 680, 85, 200),
    ...entry("Dusk Watch", "1", 660, 85, 200),
    item("FIXTURE WELCOME", 372, 700, 13, { w: 150 }),
    item("Lantern", 372, 680, 14, { w: 40 }),
    item(" ", 412, 680, 14, { w: 13 }),
    item("Harbor", 414, 680, 14, { w: 42 }),
    item(leader, 459, 680, 14, { w: 150 }),
    item("2", 611, 680, 14, { w: 12 }),
    item("EDITOR", 85, 640, 10.2, { w: 40 }),
    ...entry("Reef Pass", "3", 660),
    item("FIXTURE", 372, 630, 13, { w: 80 }),
    item("ARCHIVE", 372, 612, 13, { w: 80 }),
    ...entry("Tide Keeper", "4", 590),
    item("FIXTURE", 372, 560, 13, { w: 80 }),
    ...entry("INDEX", "4", 542),
  ];
  const doc: RawDoc = {
    file: "x.pdf",
    sha256: "0".repeat(64),
    pdfPages: 5,
    outline: [],
    pages: [1, 2, 3, 4, 5].map((n) => ({
      pdfPage: n,
      width: 752,
      height: 970,
      items: n === 2 ? contents : [],
    })),
  };
  const heading = (text: string, pdfPage: number): Unit => ({
    pdfPage,
    role: "H1",
    structPath: [],
    text,
    font: "f",
    size: 20,
    bbox: [0, 0, 1, 1],
  });

  it("[EXTRACT-038] the contents pages give the outline: a Contents node first, groups hold their entries, printed pages map to PDF pages", () => {
    const outline = absalomOutline(
      doc,
      [heading("FIXTURE ARCHIVE", 4)],
      settings,
      [null, "1", "2", "3", "4"],
    );
    expect(outline).toEqual([
      { title: "Contents", pdfPage: 2, children: [] },
      {
        title: "FIXTURE PROLOGUE",
        pdfPage: 2,
        children: [
          { title: "Dawn Watch", pdfPage: 2, children: [] },
          { title: "Dusk Watch", pdfPage: 2, children: [] },
        ],
      },
      {
        title: "FIXTURE WELCOME",
        pdfPage: 3,
        children: [
          { title: "Lantern Harbor", pdfPage: 3, children: [] },
          { title: "Reef Pass", pdfPage: 4, children: [] },
        ],
      },
      {
        title: "FIXTURE ARCHIVE",
        pdfPage: 4,
        children: [{ title: "Tide Keeper", pdfPage: 5, children: [] }],
      },
      { title: "FIXTURE INDEX", pdfPage: 5, children: [] },
    ]);
  });

  it("[EXTRACT-038] a book without dot-leader contents lines has no outline", () => {
    expect(
      absalomOutline(
        { ...doc, pages: doc.pages.map((p) => ({ ...p, items: [] })) },
        [],
        settings,
        [],
      ),
    ).toEqual([]);
  });
});

describe("absalom minor headings", () => {
  const BODY_LINES = [
    "Trim the wick before you light the lamp again.",
    "Keep the oil topped up and the glass clean.",
    "A steady flame burns longer than a tall one.",
    "Store spare wicks somewhere cool and dry.",
  ];
  /** A minor-heading line at y 800 in its own font, then body lines from `gap` below it. */
  const page = (head: TextItem[], gap = 12, next: TextItem[] = []): Unit[] => {
    const below =
      next.length > 0
        ? next
        : BODY_LINES.map((t, k) => item(t, 60, 800 - gap - k * 12, 10));
    return absalomUnits(docOf([...head, ...below]), settings);
  };
  const minor = (str: string, o: Partial<TextItem> = {}): TextItem =>
    item(str, 60, 800, 10, { font: "Minor", ...o });
  const head = (units: Unit[]): Unit | undefined =>
    units.find((u) => u.role === "H3");

  it("[EXTRACT-016] a short all-capital line in one heading font at body size, with body text under it, is an H3 needing review", () => {
    const units = page([minor("LAMP CARE")]);
    expect(head(units)).toMatchObject({
      role: "H3",
      text: "LAMP CARE",
      minor: "sub",
      needsReview: ["absalom-heading"],
    });
    expect(units.filter((u) => u.role === "P").map((u) => u.text)).toEqual([
      BODY_LINES.join(" "),
    ]);
  });

  it("[EXTRACT-016] its size runs from 0.5 pt under the body size to under 1.1 x body", () => {
    expect(head(page([minor("LAMP CARE", { size: 9.5 })]))?.text).toBe(
      "LAMP CARE",
    );
    expect(head(page([minor("LAMP CARE", { size: 9.4 })]))).toBeUndefined();
    expect(head(page([minor("LAMP CARE", { size: 10.9 })]))?.text).toBe(
      "LAMP CARE",
    );
    expect(head(page([minor("LAMP CARE", { size: 11 })]))).toBeUndefined();
  });

  it("[EXTRACT-016] it has four or more letters, all capitals", () => {
    expect(head(page([minor("LAMP")]))?.text).toBe("LAMP");
    expect(head(page([minor("LMP")]))).toBeUndefined();
    expect(head(page([minor("Lamp Care")]))).toBeUndefined();
  });

  it("[EXTRACT-016] it is one run in one font other than the body font", () => {
    expect(head(page([minor("LAMP CARE", { font: "Body" })]))).toBeUndefined();
    const mixed = [
      minor("LAMP", { w: 20 }),
      item("CARE", 85, 800, 10, { font: "Other" }),
    ];
    expect(head(page(mixed))).toBeUndefined();
    const oneFont = [minor("LAMP", { w: 20 }), minor("CARE", { x: 85 })];
    expect(head(page(oneFont))?.text).toBe("LAMP CARE");
  });

  it("[EXTRACT-016] body text follows it within 2.5 x size", () => {
    expect(head(page([minor("LAMP CARE")], 25))?.text).toBe("LAMP CARE");
    expect(head(page([minor("LAMP CARE")], 26))).toBeUndefined();
    const offBody = [
      item("Bold lead line in another font.", 60, 788, 10, { font: "Bold" }),
      ...BODY_LINES.map((t, k) => item(t, 60, 776 - k * 12, 10)),
    ];
    expect(head(page([minor("LAMP CARE")], 12, offBody))).toBeUndefined();
  });

  it("[EXTRACT-016] or a line of 1.1 x body or more follows it within 4 x size", () => {
    const entryAt = (gap: number): TextItem[] => [
      item("GLOW BRIGHTLY FEAT 1", 60, 800 - gap, 11.5, { font: "Entry" }),
      ...BODY_LINES.map((t, k) => item(t, 60, 800 - gap - 14 - k * 12, 10)),
    ];
    expect(head(page([minor("LAMP FEATS")], 0, entryAt(40)))?.text).toBe(
      "LAMP FEATS",
    );
    expect(head(page([minor("LAMP FEATS")], 0, entryAt(41)))).toBeUndefined();
  });

  it("[EXTRACT-016] the line after it starts within 2 x size of its left edge (a label on art has text beside it)", () => {
    const shifted = (dx: number): TextItem[] =>
      BODY_LINES.map((t, k) => item(t, 60 + dx, 788 - k * 12, 10));
    expect(head(page([minor("LAMP CARE")], 12, shifted(20)))?.text).toBe(
      "LAMP CARE",
    );
    expect(head(page([minor("LAMP CARE")], 12, shifted(21)))).toBeUndefined();
  });

  it("[EXTRACT-016] a letter-spaced minor heading (1.3 x size or more per character) is a section, a plain one a sub", () => {
    expect(head(page([minor("LAMP CARE", { w: 9 * 1.31 * 10 })]))?.minor).toBe(
      "section",
    );
    expect(head(page([minor("LAMP CARE", { w: 9 * 1.29 * 10 })]))?.minor).toBe(
      "sub",
    );
  });

  it("[EXTRACT-016] a heading set in mixed sizes records its largest item size", () => {
    const units = absalomUnits(
      docOf([
        item("WICK", 60, 860, 27, { font: "Title", w: 60 }),
        item("(UNCOMMON)", 125, 860, 15, { font: "Title" }),
        item("SECTION", 60, 830, 20, { font: "Title" }),
        ...BODY_LINES.map((t, k) => item(t, 60, 800 - k * 12, 10)),
      ]),
      settings,
    );
    expect(units.find((u) => u.text === "WICK (UNCOMMON)")).toMatchObject({
      size: 15,
      peakSize: 27,
    });
    expect(units.find((u) => u.text === "SECTION")?.peakSize).toBeUndefined();
  });

  it("[EXTRACT-016] the size bound is measured from the unrounded body size", () => {
    const at = (size: number): Unit[] =>
      absalomUnits(
        docOf([
          minor("LAMP CARE", { size }),
          ...BODY_LINES.map((t, k) => item(t, 60, 786 - k * 13, 11.32)),
        ]),
        settings,
      );
    expect(head(at(10.99))?.text).toBe("LAMP CARE");
    expect(head(at(10.8))).toBeUndefined();
  });

  it("[EXTRACT-016] an ancestry stat box runs from its SIZE: line until body text resumes left of it", () => {
    const units = absalomUnits(
      docOf([
        ...BODY_LINES.map((t, k) => item(t, 60, 900 - k * 12, 10)),
        item("SIZE: SMALL", 110, 840, 8, { font: "Box" }),
        item("ATTRIBUTE BOOSTS", 75, 820, 11, { font: "Box" }),
        item("Pick any two of the listed choices here.", 75, 808, 10),
        item("A bullet line in the box text.", 75, 796, 10),
        item("Section text resumes under the box here.", 60, 770, 10),
        item("And it keeps going for a second line.", 60, 758, 10),
      ]),
      settings,
    );
    const boxed = units.filter((u) => u.statBox === true).map((u) => u.text);
    expect(boxed[0]).toBe("SIZE: SMALL");
    expect(boxed.at(-1)).toMatch(/A bullet line in the box text\.$/);
    expect(
      units.find((u) => u.text.startsWith("Section text resumes"))?.statBox,
    ).toBeUndefined();
    expect(
      units.find((u) => u.text.startsWith("Trim the wick"))?.statBox,
    ).toBeUndefined();
  });

  it("[EXTRACT-016] lines of one minor heading in one font within 2 x size join into one heading", () => {
    const wrapped = (gap: number, font = "Minor"): Unit[] =>
      page(
        [minor("LAMP CARE AND"), minor("FEEDING", { y: 800 - gap, font })],
        gap + 12,
      );
    expect(
      wrapped(20)
        .filter((u) => u.role === "H3")
        .map((u) => u.text),
    ).toEqual(["LAMP CARE AND FEEDING"]);
    expect(
      wrapped(21)
        .filter((u) => u.role === "H3")
        .map((u) => u.text),
    ).toEqual(["FEEDING"]);
    expect(
      wrapped(14, "Other")
        .filter((u) => u.role === "H3")
        .map((u) => u.text),
    ).toEqual(["FEEDING"]);
  });

  it("[EXTRACT-016] a tracked minor heading whose pieces overlap reads as words", () => {
    const pieces = [
      minor("WICK TR", { w: 7 * 1.4 * 10 }),
      minor(" ", { x: 150, w: 7 }),
      minor("IMMING", { x: 152, w: 6 * 1.4 * 10 }),
    ];
    expect(head(page(pieces))).toMatchObject({
      text: "WICK TRIMMING",
      minor: "section",
    });
  });
});
