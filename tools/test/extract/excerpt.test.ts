// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractBook } from "../../extract/book.ts";
import { loadConfig, settingsFor } from "../../extract/config.ts";
import { isCopyOf } from "../../extract/profiles/excerpt.ts";
import type {
  BookEntry,
  BookResult,
  BooksConfig,
  ExcerptEntry,
} from "../../extract/types.ts";
import { writeBook } from "../../extract/write/index.ts";
import {
  cleanupFixtures,
  excerptBook,
  writeFixture,
  type FixtureDoc,
  type FixtureStruct,
} from "../pdf-fixture.ts";
import { EXCERPT, pinsOf } from "./helpers-corpus.ts";

const base = loadConfig();
const config: BooksConfig = {
  ...base,
  profiles: {
    ...base.profiles,
    excerpt: {
      bands: { sideTabX: 0.9, headerY: 0.96, chapterTabY: 0.95, footerY: 0.05 },
      footerFont: "Courier",
      styledHeadingFonts: ["FixtureHeading"],
      glyphFont: "Type3",
    },
  },
};
const bookOf = (entries: ExcerptEntry[]): BookEntry => ({
  sha256: "0".repeat(64),
  id: "hymnal",
  title: "Fixture Hymnal",
  kind: "supplement",
  profile: "excerpt",
  entries,
});
const [MITE, HYMN] = EXCERPT as [ExcerptEntry, ExcerptEntry];

const tmps: string[] = [];
afterEach(() => {
  cleanupFixtures();
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function read(
  entries: ExcerptEntry[] = EXCERPT,
  change?: (text: string) => string,
  edit: (doc: FixtureDoc) => void = () => undefined,
): Promise<{ result: BookResult; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  tmps.push(dir);
  const entry = bookOf(entries);
  const doc = excerptBook(change);
  edit(doc);
  const result = await extractBook({
    config,
    entry,
    settings: settingsFor(config, entry),
    pdfPath: writeFixture(doc),
    bookDir: dir,
    overrides: [],
    run: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
    tessdata: "/tess",
  });
  await writeBook(dir, result, entry);
  return { result, dir };
}

describe("excerpt profile", () => {
  it("[EXTRACT-045] only the listed entries become blocks, under their stated path", async () => {
    const { result } = await read();
    expect(
      result.blocks
        .filter((b) => b.kind === "heading")
        .map((b) => [b.headings, b.entryType, b.level, b.page]),
    ).toEqual([
      [["Hymns", "Hymns", "Glow Mite"], "SPELL", "1", "10"],
      [["Hymns", "Hymns", "Lamp Hymn"], "SPELL", "3", "11"],
    ]);
    expect(
      result.blocks
        .filter((b) => b.headings.at(-1) === "Glow Mite")
        .map((b) => b.text),
    ).toEqual([
      "GLOW MITE SPELL 1",
      "LIGHT",
      "A mite of light circles the target until dawn.",
    ]);
  });

  it("[EXTRACT-045] a trait table after the heading is the entry's trait line, and the entry runs on over the page", async () => {
    const { result } = await read();
    const hymn = result.blocks.filter((b) => b.headings.at(-1) === "Lamp Hymn");
    expect(hymn.map((b) => b.kind)).toEqual([
      "heading",
      "trait-line",
      "rules",
      "rules",
      "outcome",
    ]);
    expect(hymn.every((b) => b.traits?.join() === "LIGHT,SONIC,UNCOMMON")).toBe(
      true,
    );
    expect(hymn[1]?.text).toBe("LIGHT SONIC UNCOMMON");
    expect(hymn[3]?.text).toBe(
      "You hum a tune that every lamp in the area repeats until the lamps burn out.",
    );
    expect(hymn[3]?.pageEnd).toBe(4);
  });

  it("[EXTRACT-045] nothing else of the book reaches the output", async () => {
    const { result, dir } = await read([MITE]);
    expect(result.pageMap.printed).toEqual([null, "10", null, null]);
    expect(result.images).toEqual([]);
    expect(result.report.unknownTypes).toEqual([]);
    expect(result.report.warnings).toEqual([]);
    const files = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), "utf8"))
      .join("\n");
    expect(files).toContain("Glow Mite");
    for (const other of [
      /ash veil/i,
      /moon jar/i,
      /lamp hymn/i,
      /night moth/i,
      /opening page/i,
    ])
      expect(files).not.toMatch(other);
  });

  it("[EXTRACT-045] entries of one page come in printed order, whatever the list's order", async () => {
    const veil = {
      ...MITE,
      heading: "Ash Veil",
      level: "2",
      ...pinsOf([
        ["heading", "ASH VEIL SPELL 2"],
        ["rules", "A veil of ash hides the target from every lamp."],
      ]),
    };
    const { result } = await read([veil, MITE]);
    expect(
      result.blocks
        .filter((b) => b.kind === "heading")
        .map((b) => b.headings.at(-1)),
    ).toEqual(["Glow Mite", "Ash Veil"]);
  });

  it("[EXTRACT-045] a missing, repeated or different entry fails the book", async () => {
    await expect(read([{ ...MITE, pdfPages: [3] }])).rejects.toThrow(
      /Glow Mite: no heading on PDF page 3/,
    );
    await expect(read([{ ...MITE, heading: "Glow Mole" }])).rejects.toThrow(
      /Glow Mole: no heading/,
    );
    await expect(
      read([MITE], (t) => t.replace("ASH VEIL SPELL 2", "GLOW MITE SPELL 1")),
    ).rejects.toThrow(/Glow Mite: 2 headings/);
    await expect(read([{ ...MITE, level: "2" }])).rejects.toThrow(
      /Glow Mite: listed as SPELL 2, printed as SPELL 1/,
    );
    await expect(read([{ ...MITE, type: "FEAT" }])).rejects.toThrow(
      /Glow Mite: listed as FEAT 1, printed as SPELL 1/,
    );
  });

  it("[EXTRACT-045] an entry whose end is not on its listed pages fails the book", async () => {
    await expect(read([{ ...HYMN, pdfPages: [3] }])).rejects.toThrow(
      /Lamp Hymn: no end on PDF page 3/,
    );
  });

  it("[EXTRACT-045] an entry ends at the next text printed as large as its heading, entry or not", async () => {
    const { result } = await read([MITE], (t) =>
      t.replace("ASH VEIL SPELL 2", "SONGS OF ASH"),
    );
    expect(result.blocks).toHaveLength(3);
  });

  it("[EXTRACT-045] only the listed pages are read", async () => {
    const { result } = await read([MITE], undefined, (doc) => {
      for (const p of doc.pages)
        p.ops.push({
          kind: "text",
          text: "99",
          x: 300,
          y: 20,
          font: "Footer",
          size: 9,
        });
    });
    expect(result.report.warnings).toEqual([
      "printed page differs from the footer on PDF pages 2",
    ]);
  });
});

describe("text beside a listed entry", () => {
  /** Prints `texts` in a second column of PDF page `page`, tagged as the paragraphs it returns. */
  const paragraphs = (
    doc: FixtureDoc,
    page: number,
    texts: [string, number][],
    x = 330,
  ): FixtureStruct[] =>
    texts.map(([text, size], i) => {
      const mcid = 50 + i;
      doc.pages[page - 1]?.ops.push({
        kind: "text",
        text,
        x,
        y: 700 - 20 * i,
        font: i === 0 ? "Heading" : "Body",
        size,
        mcid,
      });
      return { role: "P", mcids: [{ page, mcid }] };
    });
  /** Places `nodes` in the tag tree directly after the paragraph that holds `mcid` of `page`. */
  const after = (
    doc: FixtureDoc,
    page: number,
    mcid: number,
    ...nodes: FixtureStruct[]
  ): void => {
    const struct = doc.struct ?? [];
    const at = struct.findIndex((s) =>
      s.mcids?.some((m) => m.page === page && m.mcid === mcid),
    );
    if (at < 0) throw new Error(`no paragraph ${mcid} on page ${page}`);
    struct.splice(at + 1, 0, ...nodes);
  };
  const BOX: [string, number][] = [
    ["BOX TITLE", 10],
    ["Box body from beside the entry.", 9],
  ];

  it.each([10, 14])(
    "[EXTRACT-045] a box between an entry's paragraphs fails the book, its title set in %i points",
    async (size) => {
      await expect(
        read([MITE], undefined, (doc) => {
          const children = paragraphs(doc, 2, [["BOX TITLE", size], BOX[1]!]);
          after(doc, 2, 1, { role: "Sect", children });
        }),
      ).rejects.toThrow(/^Glow Mite: text of another section on PDF page 2/);
    },
  );

  it("[EXTRACT-045] a box on the page an entry runs on to fails the book", async () => {
    await expect(
      read([HYMN], undefined, (doc) => {
        const children = paragraphs(doc, 4, BOX);
        after(doc, 4, 0, { role: "Sect", children });
      }),
    ).rejects.toThrow(/^Lamp Hymn: text of another section on PDF page 4/);
  });

  it("[EXTRACT-045] a box in a section beside the entry's own fails the book", async () => {
    await expect(
      read([MITE], undefined, (doc) => {
        const children = paragraphs(doc, 2, BOX);
        const [first, last] = [
          (doc.struct ?? []).slice(0, 5),
          (doc.struct ?? []).slice(5),
        ];
        doc.struct = [first, children, last].map((nodes) => ({
          role: "Sect",
          children: nodes,
        }));
      }),
    ).rejects.toThrow(/^Glow Mite: text of another section on PDF page 2/);
  });

  it("[EXTRACT-045] an entry's text in another section than its heading fails the book", async () => {
    await expect(
      read([MITE], undefined, (doc) => {
        const struct = doc.struct ?? [];
        const text = struct.findIndex((s) =>
          s.mcids?.some((m) => m.page === 2 && m.mcid === 2),
        );
        expect(text).toBeGreaterThan(0);
        doc.struct = [struct.slice(0, text), struct.slice(text)].map(
          (children) => ({ role: "Sect", children }),
        );
      }),
    ).rejects.toThrow(/^Glow Mite: text of another section on PDF page 2/);
  });

  it("[EXTRACT-045] text in another size fails the book", async () => {
    await expect(
      read([MITE], undefined, (doc) => {
        after(doc, 2, 2, ...paragraphs(doc, 2, [["A smaller note.", 8]]));
      }),
    ).rejects.toThrow(/^Glow Mite: text in another size on PDF page 2/);
  });

  it.each(["Caption", "LI", "TraitLine"])(
    "[EXTRACT-045] a %s between an entry's paragraphs fails the book",
    async (role) => {
      await expect(
        read([MITE], undefined, (doc) => {
          const [node] = paragraphs(doc, 2, [["A note on the art.", 9]]);
          after(doc, 2, 1, { ...node, role });
        }),
      ).rejects.toThrow(`Glow Mite: a ${role} on PDF page 2`);
    },
  );

  it("[EXTRACT-045] a table that isn't the trait line fails the book", async () => {
    await expect(
      read([HYMN], undefined, (doc) => {
        for (const p of doc.pages)
          for (const op of p.ops)
            if (op.kind === "text" && op.text === "SONIC") op.text = "Sonic";
      }),
    ).rejects.toThrow(/^Lamp Hymn: a table on PDF page 3/);
  });

  it.each([
    ["beside", 270, 0],
    ["far below", 0, -60],
    ["above", 0, 60],
  ])(
    "[EXTRACT-045] a table in capitals %s the heading isn't the trait line",
    async (_, dx, dy) => {
      await expect(
        read([HYMN], undefined, (doc) => {
          for (const p of doc.pages)
            for (const op of p.ops)
              if (
                op.kind === "text" &&
                ["LIGHT", "SONIC", "UNCOMMON"].includes(op.text) &&
                op.y < 300
              ) {
                op.x += dx;
                op.y += dy;
              }
        }),
      ).rejects.toThrow(/^Lamp Hymn: a table on PDF page 3/);
    },
  );

  it.each([
    [2, 640],
    [3, 600],
  ])(
    "[EXTRACT-045] untagged text on page %i of an entry fails the book",
    async (page, y) => {
      await expect(
        read(EXCERPT, undefined, (doc) => {
          doc.pages[page - 1]?.ops.push({
            kind: "text",
            text: "An untagged line of another entry.",
            x: 60,
            y,
            font: "Body",
            size: 9,
          });
        }),
      ).rejects.toThrow(`: untagged text on PDF page ${page}`);
    },
  );

  it("[EXTRACT-045] a PDF artifact beside an entry is dropped", async () => {
    const { result } = await read([MITE], undefined, (doc) => {
      doc.pages[1]?.ops.push({
        kind: "artifact",
        text: "An artifact.",
        x: 60,
        y: 640,
        font: "Body",
        size: 9,
      });
    });
    expect(result.blocks).toHaveLength(3);
  });

  it("[EXTRACT-045] an entry whose blocks differ from the listed count and hash fails the book, naming no text", async () => {
    const error = await read([MITE], undefined, (doc) => {
      after(doc, 2, 2, ...paragraphs(doc, 2, [["A line of a flat box.", 9]]));
    }).catch((e: unknown) => e);
    expect(String(error)).toMatch(
      /Glow Mite: 4 blocks with the hash [0-9a-f]{64}, listed as 3 with [0-9a-f]{64}$/,
    );
  });
});

describe("copies of an excerpt book", () => {
  const book = { ...bookOf(EXCERPT), title: "Fixture Hymnal" };

  it.each([
    "Fixture Hymnal.pdf",
    "sub/fixture 2e - Hymnal.pdf",
    "Fixture_Hymnal (1st printing) 2023.pdf",
  ])("[EXTRACT-046] %s is recognised by its name", (file) => {
    expect(isCopyOf(book, file, "")).toBe(true);
  });

  it.each([
    "Fixture Hymnal 2.pdf",
    "Hymnal Fixture.pdf",
    "Fixture Atlas.pdf",
    "Fixture Hymnal Errata 2024-01-01.pdf",
    "Fixture Hymnal FAQ.pdf",
    "Fixture Hymnal Blog.pdf",
    "Fixture Hymnal/Atlas.pdf",
  ])("[EXTRACT-046] %s is not taken for a copy", (file) => {
    expect(isCopyOf(book, file, "Some other text")).toBe(false);
  });

  it("[EXTRACT-046] the book's own copyright notice marks a copy, an attribution doesn't", () => {
    const notice = "x Fixture Hym\nnal © 2023, Paizo  Inc. All rights reserved";
    expect(isCopyOf(book, "scan-001.pdf", notice)).toBe(true);
    expect(
      isCopyOf(
        book,
        "scan-001.pdf",
        "Fixture Hymnal © 2023 Paizo Inc., Authors",
      ),
    ).toBe(false);
    expect(
      isCopyOf(book, "scan-001.pdf", "Fixture Hymnal 2 © 2024, Paizo Inc."),
    ).toBe(false);
  });
});
