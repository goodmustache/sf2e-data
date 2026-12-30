// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractBook } from "../../extract/book.ts";
import { bookFor, loadConfig, settingsFor } from "../../extract/config.ts";
import type {
  Block,
  BookEntry,
  BooksConfig,
  BuildContext,
  Override,
  ProfileSettings,
  RunFn,
} from "../../extract/types.ts";
import {
  cleanupFixtures,
  scenarioDoc,
  taggedBook,
  webErrata,
  writeFixture,
} from "../pdf-fixture.ts";
import type { FixtureDoc } from "../pdf-fixture.ts";

const tmps: string[] = [];
afterEach(() => {
  cleanupFixtures();
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const fixtureSettings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.96, chapterTabY: 0.95, footerY: 0.05 },
  footerFont: "Courier",
  styledHeadingFonts: ["FixtureHeading"],
  glyphFont: "Type3",
};
const base = loadConfig();
const config: BooksConfig = {
  ...base,
  profiles: {
    ...base.profiles,
    tagged: fixtureSettings,
    scenario: fixtureSettings,
    web: { ...base.profiles.web, bands: fixtureSettings.bands },
  },
};

const stubRun =
  (calls: string[][] = []): RunFn =>
  async (cmd, argv) => {
    calls.push([cmd, ...argv]);
    if (cmd === "pdftoppm") {
      writeFileSync(`${argv.at(-1) ?? "x"}.png`, "png");
      return { code: 0, stdout: "", stderr: "" };
    }
    return {
      code: 0,
      stdout: "Recognised first paragraph.\n\nRecognised second paragraph.",
      stderr: "",
    };
  };

function ctxFor(
  doc: FixtureDoc,
  over: Partial<BookEntry>,
  overrides: Override[] = [],
  run: RunFn = stubRun(),
): BuildContext {
  const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  tmps.push(dir);
  const entry: BookEntry = {
    sha256: "0".repeat(64),
    id: "fixture-manual",
    title: "Fixture Manual",
    kind: "core",
    profile: "tagged",
    ...over,
  };
  return {
    config,
    entry,
    settings: settingsFor(config, entry),
    pdfPath: writeFixture(doc),
    bookDir: join(dir, "book"),
    overrides,
    run,
    tessdata: "/tess",
  };
}

const GLOW = ["Hazard Appendix", "List of Hazards", "Glowmoth Swarm"];
const byKind = (blocks: Block[], kind: string): Block[] =>
  blocks.filter((b) => b.kind === kind);

describe("extractBook tagged fixture", () => {
  it("[EXTRACT-010] the fixture book end to end", async () => {
    const { blocks, pageMap, report } = await extractBook(
      ctxFor(taggedBook(), {}),
    );
    const glow = blocks.find(
      (b) => b.kind === "heading" && b.headings.join("/") === GLOW.join("/"),
    );
    expect(glow).toMatchObject({
      actions: ["two-actions"],
      page: "2",
      pdfPage: 3,
      entryType: "CREATURE",
      level: "3",
    });
    expect(glow?.id).toBe(
      "fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2#heading-1",
    );
    expect(
      blocks.filter((b) => b.entry === glow?.entry && b.kind === "stat-block")
        .length,
    ).toBeGreaterThan(0);
    const sidebar = blocks.find((b) => b.kind === "sidebar");
    expect(sidebar?.headings).toEqual([
      "Hazard Appendix",
      "List of Hazards",
      "Lamp Safety",
    ]);
    expect(pageMap.printed).toEqual([null, "1", "2", "3", "4"]);
    expect(report.unknownTypes).toEqual([]);
    const feat = blocks.filter((b) => b.entryType === "FEAT");
    expect(feat.find((b) => b.kind === "trait-line")?.traits).toEqual([
      "UNCOMMON",
      "LIGHT",
      "TOOL",
    ]);
    expect(feat.every((b) => b.traits?.join() === "UNCOMMON,LIGHT,TOOL")).toBe(
      true,
    );
    expect(feat[0]?.actions).toEqual(["one-action"]);
  });

  it("[EXTRACT-020] a reserved prefix that matches no block is a warning", async () => {
    const { report } = await extractBook(
      ctxFor(taggedBook(), {
        reserved: [["Hazard Appendix"], ["Nowhere Chapter"]],
      }),
    );
    expect(report.warnings.filter((w) => w.includes("reserved"))).toEqual([
      'reserved path "Nowhere Chapter" matches no block',
    ]);
  });

  it("[EXTRACT-020] a notReserved path that matches no block is a warning", async () => {
    const { report } = await extractBook(
      ctxFor(taggedBook(), {
        notReserved: [["Hazard Appendix"], ["Nowhere Chapter"]],
      }),
    );
    expect(report.warnings.filter((w) => w.includes("eserved"))).toEqual([
      `notReserved path "Nowhere Chapter" matches no block`,
    ]);
  });

  it("[EXTRACT-014] a split table is one block with pageEnd 5", async () => {
    const { blocks } = await extractBook(ctxFor(taggedBook(), {}));
    const tables = byKind(blocks, "table");
    const lamp = tables.find((t) => t.cells?.some((r) => r.includes("Beacon")));
    expect(lamp).toMatchObject({ pdfPage: 4, pageEnd: 5, class: "orc" });
    expect(lamp?.cells?.some((r) => r.includes("Glow rod"))).toBe(true);
    expect(
      tables.filter((t) => t.cells?.some((r) => r.includes("Candle"))),
    ).toHaveLength(1);
  });

  it("[EXTRACT-013] no block text contains the side-tab or header strings", async () => {
    const { blocks } = await extractBook(ctxFor(taggedBook(), {}));
    const body = blocks.filter((x) => x.kind !== "heading");
    expect(body.length).toBeGreaterThan(0);
    for (const b of body) {
      const all = [b.text ?? "", ...(b.cells ?? []).flat()].join(" ");
      expect(all).not.toContain("HAZARDS");
      expect(all).not.toContain("FIXTURE MANUAL");
    }
  });

  it("[EXTRACT-007] refs resolve the page cross-reference to the Lamp Tables section id", async () => {
    const { blocks } = await extractBook(ctxFor(taggedBook(), {}));
    const withRef = blocks.filter((b) => b.text?.includes("(see page 3)"));
    expect(withRef).toHaveLength(1);
    expect(withRef[0]?.refs).toEqual([
      "fixture-manual/hazard-appendix/lamp-tables",
    ]);
  });

  it("[EXTRACT-007] every block.entry and id from the fixture matches the id grammar", async () => {
    const { blocks } = await extractBook(ctxFor(taggedBook(), {}));
    expect(blocks.length).toBeGreaterThan(5);
    for (const b of blocks) {
      expect(b.entry).toMatch(/^[a-z0-9][a-z0-9/@.-]*$/);
      expect(b.id.startsWith(`${b.entry}#${b.kind}-`)).toBe(true);
    }
    expect(new Set(blocks.map((b) => b.id)).size).toBe(blocks.length);
  });

  it("[EXTRACT-020] blocks are classified and carry stage, textSha and the book title", async () => {
    const { blocks } = await extractBook(ctxFor(taggedBook(), {}));
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      expect(b.basis).not.toBe("");
      expect(b.stage).toMatch(/^[0-9a-f]{8}$/);
      expect(b.textSha).toMatch(/^[0-9a-f]{64}$/);
      expect(b.book).toBe("Fixture Manual");
    }
    expect(blocks.find((b) => b.kind === "stat-block")?.class).toBe("orc");
  });

  it("[EXTRACT-021] overrides apply and stale ones are reported", async () => {
    const first = await extractBook(ctxFor(taggedBook(), {}));
    const target = first.blocks.find((b) => b.kind === "sidebar");
    if (target === undefined) throw new Error("no sidebar");
    const overrides: Override[] = [
      {
        entry: target.entry,
        textSha: target.textSha.slice(0, 12),
        set: { class: "reserved" },
      },
      {
        entry: "fixture-manual/nowhere",
        textSha: "abcdef012345",
        set: { kind: "rules" },
      },
    ];
    const { blocks, report } = await extractBook(
      ctxFor(taggedBook(), {}, overrides),
    );
    expect(blocks.find((b) => b.id === target.id)?.class).toBe("reserved");
    expect(report.staleOverrides).toEqual([
      "fixture-manual/nowhere abcdef012345",
    ]);
  });

  it("[EXTRACT-031] OCR pages produce only OCR units, and every image is listed", async () => {
    const calls: string[][] = [];
    const { blocks, images } = await extractBook(
      ctxFor(taggedBook(), { ocrPages: [3] }, [], stubRun(calls)),
    );
    const p3 = blocks.filter((b) => b.pdfPage === 3);
    expect(p3.length).toBeGreaterThan(0);
    expect(p3.every((b) => b.ocr === true)).toBe(true);
    expect(p3.map((b) => b.text)).toEqual([
      "Recognised first paragraph.",
      "Recognised second paragraph.",
    ]);
    expect(
      blocks.some(
        (b) => b.text?.includes("Glowmoth") || b.entryType === "CREATURE",
      ),
    ).toBe(false);
    expect(images).toEqual(["img/p3.png"]);
  });

  it("[EXTRACT-031] a page with no text is OCR'd only once the book lists an ocrPages page", async () => {
    const withBlank = (): FixtureDoc => {
      const doc = taggedBook();
      const last = doc.pages.at(-1) as FixtureDoc["pages"][number];
      return {
        ...doc,
        pages: [
          ...doc.pages,
          { width: last.width, height: last.height, ops: [] },
        ],
      };
    };
    const unlisted: string[][] = [];
    const plain = await extractBook(
      ctxFor(withBlank(), {}, [], stubRun(unlisted)),
    );
    expect(unlisted.filter((c) => c[0] === "tesseract")).toEqual([]);
    expect(plain.blocks.some((b) => b.pdfPage === 6)).toBe(false);
    const listed: string[][] = [];
    const ocr = await extractBook(
      ctxFor(withBlank(), { ocrPages: [3] }, [], stubRun(listed)),
    );
    expect(listed.filter((c) => c[0] === "tesseract")).toHaveLength(2);
    const p6 = ocr.blocks.filter((b) => b.pdfPage === 6);
    expect(p6.length).toBeGreaterThan(0);
    expect(p6.every((b) => b.ocr === true)).toBe(true);
  });

  it("[EXTRACT-019] a map page with tagged text reads as any other page and also gets its image", async () => {
    const plain = await extractBook(ctxFor(taggedBook(), {}));
    const { blocks, images } = await extractBook(
      ctxFor(taggedBook(), { mapPages: [4], ocrPages: [4] }),
    );
    expect(blocks).toEqual(plain.blocks);
    expect(images).toEqual(["img/p4.png"]);
  });

  it("[EXTRACT-019] a sheet page of a tagged book produces only map labels and an image", async () => {
    const { blocks, images } = await extractBook(
      ctxFor(taggedBook(), { sheetPages: [4] }),
    );
    const p4 = blocks.filter((b) => b.pdfPage === 4 || b.pageEnd === 4);
    expect(p4.length).toBeGreaterThan(0);
    expect(
      p4.every((b) => b.kind === "map-label" || b.kind === "heading"),
    ).toBe(true);
    expect(p4.filter((b) => b.kind === "map-label").length).toBeGreaterThan(5);
    expect(byKind(blocks, "table").some((t) => t.pdfPage === 4)).toBe(false);
    const labels = p4.map((b) => `${b.text}@${JSON.stringify(b.bbox)}`);
    expect(new Set(labels).size).toBe(labels.length);
    expect(images).toEqual(["img/p4.png"]);
  });

  it("[EXTRACT-026] a map page with tagged text whose image can't be rendered keeps its text, flagged", async () => {
    const noImage: RunFn = async () => ({ code: 127, stdout: "", stderr: "" });
    const plain = await extractBook(ctxFor(taggedBook(), {}));
    const { blocks, images } = await extractBook(
      ctxFor(taggedBook(), { mapPages: [4] }, [], noImage),
    );
    expect(images).toEqual([]);
    expect(blocks.map((b) => [b.id, b.text])).toEqual(
      plain.blocks.map((b) => [b.id, b.text]),
    );
    const flagged = blocks.filter((b) =>
      b.needsReview?.includes("image-unavailable"),
    );
    expect(flagged.length).toBeGreaterThan(0);
    expect(flagged).toEqual(blocks.filter((b) => b.pdfPage === 4));
  });

  it("[EXTRACT-010] the book's outline corrections reach the paths and the page images", async () => {
    const list = (blocks: Block[]) =>
      blocks.find(
        (b) => b.kind === "heading" && b.headings.at(-1) === "List of Hazards",
      )?.entry;
    const plain = await extractBook(ctxFor(taggedBook(), {}));
    expect(list(plain.blocks)).toMatch(/list-of-hazards$/);
    expect(plain.images).toEqual([]);
    const { blocks, images } = await extractBook(
      ctxFor(taggedBook(), {
        outline: [
          { title: "List of Hazards", pdfPage: 3, as: "Quiet Shores" },
          { title: "Lamp Tables", pdfPage: 4, as: "Map: Lamp Tables" },
        ],
      }),
    );
    expect(list(blocks)).toMatch(/list-of-hazards@p2$/);
    expect(images).toEqual(["img/p4.png"]);
  });

  it("[EXTRACT-019] sheet books get one page-labelled path per page and no path building", async () => {
    const { blocks, images } = await extractBook(
      ctxFor(taggedBook(), { profile: "sheet" }),
    );
    expect(images).toEqual([1, 2, 3, 4, 5].map((n) => `img/p${n}.png`));
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.every((b) => b.kind === "map-label")).toBe(true);
    const p3 = blocks.find((b) => b.pdfPage === 3);
    expect(p3?.headings).toEqual(["2"]);
    const p1 = blocks.find((b) => b.pdfPage === 1);
    expect(p1?.headings).toEqual(["Page 1"]);
  });
});

describe("extractBook overprints", () => {
  it("[EXTRACT-013] a chapter title set twice on one spot opens its chapter once", async () => {
    const doc = taggedBook();
    const ops = doc.pages[1]?.ops ?? [];
    const at = ops.findIndex(
      (o) => "text" in o && o.text === "HAZARD APPENDIX",
    );
    const title = ops[at];
    expect(title).toBeDefined();
    if (title !== undefined) ops.splice(at, 0, structuredClone(title));
    const { blocks } = await extractBook(ctxFor(doc, {}));
    const chapter = byKind(blocks, "heading").filter((b) => b.pdfPage === 2);
    expect(chapter.map((b) => [b.text, b.headings])).toEqual([
      ["HAZARD APPENDIX", ["Hazard Appendix"]],
    ]);
  });
});

describe("extractBook other profiles", () => {
  it("[EXTRACT-018] errata pages become errata-item blocks with no printed page", async () => {
    const { blocks, pageMap } = await extractBook(
      ctxFor(webErrata(), { profile: "web", kind: "errata" }),
    );
    expect(pageMap.source).toBe("none");
    const items = byKind(blocks, "errata-item");
    expect(items).toHaveLength(3);
    expect(
      items.every(
        (b) => b.page === null && b.class === "mixed" && b.refs === undefined,
      ),
    ).toBe(true);
    for (const b of blocks) expect(b.id).toMatch(/@pdf\d+#|#heading-/);
  });

  it("[EXTRACT-017] a scenario keeps only its Chronicle Code page; no other page is joined, OCR'd or rendered", async () => {
    const calls: string[][] = [];
    const { blocks, images, report } = await extractBook(
      ctxFor(
        scenarioDoc(),
        { profile: "scenario", kind: "scenario", ocrPages: [1] },
        [],
        stubRun(calls),
      ),
    );
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.every((b) => b.pdfPage === 2 && b.kind === "form")).toBe(
      true,
    );
    expect(blocks.some((b) => b.text?.includes("Record items gained"))).toBe(
      true,
    );
    expect(calls).toEqual([]);
    expect(images).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it("[EXTRACT-017] an unregistered scenario extracts only its Chronicle page", async () => {
    const entry = bookFor(
      config,
      "b".repeat(64),
      "Starfinder Society/Starfinder Society Quest #1.pdf",
      { pages: 4, width: 612, height: 792 },
    );
    const { blocks, images } = await extractBook(ctxFor(scenarioDoc(), entry));
    expect(entry.unregistered).toBe(true);
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.every((b) => b.pdfPage === 2 && b.kind === "form")).toBe(
      true,
    );
    expect(images).toEqual([]);
  });

  it("[EXTRACT-017] [EXTRACT-007] a kept Chronicle page keeps its page number and gets a Chronicle Sheet path", async () => {
    const { blocks } = await extractBook(
      ctxFor(scenarioDoc(), { profile: "scenario", kind: "scenario" }),
    );
    expect(blocks.length).toBeGreaterThan(0);
    expect(
      blocks.every(
        (b) => b.page === "2" && b.headings.join("/") === "Chronicle Sheet",
      ),
    ).toBe(true);
    expect(blocks.map((b) => b.id)).toEqual(
      blocks.map((_, i) => `fixture-manual/chronicle-sheet@p2#form-${i + 1}`),
    );
  });

  // Lines of one paragraph with no marked content: the profile alone decides whether they are joined.
  const looseDoc = (): FixtureDoc => ({
    tagged: true,
    pages: [
      {
        width: 612,
        height: 792,
        ops: [
          {
            kind: "text",
            text: "Chronicle Code: LX-01",
            x: 60,
            y: 700,
            font: "Body",
            size: 10,
          },
          {
            kind: "text",
            text: "A lamp hangs over",
            x: 60,
            y: 680,
            font: "Body",
            size: 10,
          },
          {
            kind: "text",
            text: "the quiet door.",
            x: 60,
            y: 668,
            font: "Body",
            size: 10,
          },
        ],
      },
    ],
    struct: [{ role: "Document", children: [] }],
  });

  it("[EXTRACT-008] [EXTRACT-017] loose lines are joined in the tagged profile only: a scenario keeps one unit per line", async () => {
    const texts = async (
      profile: BookEntry["profile"],
      kind: BookEntry["kind"],
    ): Promise<string[]> =>
      (await extractBook(ctxFor(looseDoc(), { profile, kind }))).blocks.map(
        (b) => b.text ?? "",
      );
    expect(await texts("tagged", "core")).toEqual([
      "Chronicle Code: LX-01",
      "A lamp hangs over the quiet door.",
    ]);
    expect(await texts("scenario", "scenario")).toEqual([
      "Chronicle Code: LX-01",
      "A lamp hangs over",
      "the quiet door.",
    ]);
  });

  it("[EXTRACT-017] a scenario with no Chronicle Code page yields no blocks and a warning naming the book", async () => {
    const calls: string[][] = [];
    const { blocks, report } = await extractBook(
      ctxFor(
        scenarioDoc({ chronicle: false }),
        { profile: "scenario", kind: "scenario" },
        [],
        stubRun(calls),
      ),
    );
    expect(blocks).toEqual([]);
    expect(calls).toEqual([]);
    expect(report.warnings).toEqual([
      expect.stringContaining("Fixture Manual"),
    ]);
  });
});
