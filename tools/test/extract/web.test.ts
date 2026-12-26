// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../extract/config.ts";
import { buildPaths } from "../../extract/paths.ts";
import { readPdf } from "../../extract/pdf/reader.ts";
import { webUnits } from "../../extract/profiles/web.ts";
import type {
  BookEntry,
  ProfileSettings,
  RawDoc,
  StructNode,
  TextItem,
} from "../../extract/types.ts";
import { cleanupFixtures, webErrata, writeFixture } from "../pdf-fixture.ts";

afterEach(cleanupFixtures);

const base: ProfileSettings = loadConfig().profiles.web;
const book = (kind: BookEntry["kind"]): BookEntry => ({
  sha256: "0".repeat(64),
  id: "b",
  title: "B",
  kind,
  profile: "web",
});

describe("web profile", () => {
  it('[EXTRACT-018] each L>LI>Lbl+P is one errata item with its "(page 12)" text', async () => {
    const doc = await readPdf(writeFixture(webErrata()));
    const units = webUnits(doc, book("errata"), base).filter(
      (u) => u.pdfPage === 1,
    );
    expect(units.map((u) => [u.role, u.text])).toEqual([
      ["H1", "Fixture Manual Errata"],
      [
        "ErrataItem",
        "Lamp Tables: change the cost of a candle to 2 cr (page 4).",
      ],
      [
        "ErrataItem",
        "Glowmoth Swarm: the swarm is a level 2 creature (page 3).",
      ],
      ["ErrataItem", "Quick Tinker: add the tool trait (page 3)."],
    ]);
  });

  it("[EXTRACT-018] an errata item keeps its /K order around inline children", () => {
    const struct: StructNode = {
      role: "Root",
      mcids: [],
      children: [
        {
          role: "LI",
          mcids: [],
          children: [
            { role: "Lbl", mcids: [0], children: [] },
            {
              role: "P",
              mcids: [1, 3],
              children: [{ role: "Link", mcids: [2], children: [] }],
              mcidAt: [0, 1],
            },
          ],
        },
      ],
    };
    const items: TextItem[] = [0, 1, 2, 3].map((m) => ({
      str: ["1.", "see ", "page 4", " now"][m] as string,
      x: 10 + m * 20,
      y: 700,
      w: 15,
      h: 10,
      font: "Body",
      size: 10,
      hasEOL: false,
      mcid: m,
    }));
    const doc: RawDoc = {
      file: "x",
      sha256: "0",
      pdfPages: 1,
      outline: [],
      pages: [{ pdfPage: 1, width: 600, height: 800, items, struct }],
    };
    expect(
      webUnits(doc, book("errata"), base).map((u) => [u.role, u.text]),
    ).toEqual([["ErrataItem", "see page 4 now"]]);
  });

  it("[EXTRACT-018] a FAQ question is a heading and its answers are one item", async () => {
    const doc = await readPdf(writeFixture(webErrata()));
    const settings: ProfileSettings = {
      ...base,
      styledHeadingFonts: ["Helvetica-Bold"],
    };
    const units = webUnits(doc, book("faq"), settings).filter(
      (u) => u.pdfPage === 2,
    );
    expect(units.map((u) => [u.role, u.text])).toEqual([
      ["H2", "Can a glowmoth swarm light a lamp?"],
      [
        "FaqItem",
        "Yes, when it settles on the lamp for a full round.\nA swarm that is driven off cannot do so.",
      ],
    ]);
  });

  it("[EXTRACT-018] each question font paragraph is its own heading, and without a question font nothing groups", async () => {
    const doc = await readPdf(writeFixture(webErrata()));
    const settings: ProfileSettings = {
      ...base,
      styledHeadingFonts: ["Helvetica"],
    };
    const units = webUnits(doc, book("faq"), settings).filter(
      (u) => u.pdfPage === 2,
    );
    expect(units.map((u) => u.text)).toContain(
      "Yes, when it settles on the lamp for a full round.",
    );
    expect(
      units
        .filter((u) => u.text.startsWith("Yes") || u.text.startsWith("A swarm"))
        .map((u) => u.role),
    ).toEqual(["H2", "H2"]);
    expect(
      webUnits(doc, book("faq"), base)
        .filter((u) => u.pdfPage === 2)
        .map((u) => u.role),
    ).toEqual(["P", "P", "P"]);
  });

  const faqSettings: ProfileSettings = { ...base, styledHeadingFonts: ["Q"] };
  const leaf = (role: string, mcid: number): StructNode => ({
    role,
    mcids: [mcid],
    children: [],
  });
  const text = (
    str: string,
    y: number,
    mcid: number,
    font = "A",
  ): TextItem => ({
    str,
    x: 60,
    y,
    w: 100,
    h: 10,
    font,
    size: 10,
    hasEOL: false,
    mcid,
  });
  const synthetic = (): RawDoc => ({
    file: "x.pdf",
    sha256: "0".repeat(64),
    pdfPages: 2,
    outline: [],
    pages: [
      {
        pdfPage: 1,
        width: 612,
        height: 792,
        items: [
          text("Question one?", 700, 0, "Q"),
          text("Answer start.", 680, 1),
        ],
        struct: {
          role: "Root",
          mcids: [],
          children: [
            {
              role: "Document",
              mcids: [],
              children: [leaf("P", 0), leaf("P", 1)],
            },
          ],
        },
      },
      {
        pdfPage: 2,
        width: 612,
        height: 792,
        items: [
          text("List entry", 700, 0),
          text("Answer end.", 680, 1),
          text("Next Section", 660, 2, "H"),
          text("Question two?", 640, 3, "Q"),
        ],
        struct: {
          role: "Root",
          mcids: [],
          children: [
            {
              role: "Document",
              mcids: [],
              children: [
                { role: "L", mcids: [], children: [leaf("LI", 0)] },
                leaf("P", 1),
                leaf("H2", 2),
                leaf("P", 3),
              ],
            },
          ],
        },
      },
    ],
  });

  it("[EXTRACT-018] a FAQ item spans a page break and absorbs lists; only a heading or question closes it", () => {
    const units = webUnits(synthetic(), book("faq"), faqSettings);
    expect(units.map((u) => [u.role, u.text])).toEqual([
      ["H3", "Question one?"],
      ["FaqItem", "Answer start.\nList entry\nAnswer end."],
      ["H2", "Next Section"],
      ["H3", "Question two?"],
    ]);
    expect(units[0]?.pageEnd).toBeUndefined();
    expect(units[1]).toMatchObject({ pdfPage: 1, pageEnd: 2 });
  });

  it("[EXTRACT-018] noMcid carries over from an absorbed unit", () => {
    const doc = synthetic();
    const loose = doc.pages[0]?.items[1];
    if (loose) loose.mcid = undefined;
    const units = webUnits(doc, book("faq"), faqSettings);
    expect(units[0]?.noMcid).toBeUndefined();
    expect(units[1]?.noMcid).toBe(true);
  });

  it("[EXTRACT-018] a table inside a FAQ answer stays its own unit after the item, and later answers stay in the item", () => {
    const doc = synthetic();
    const page2 = doc.pages[1];
    if (!page2?.struct) throw new Error("no struct");
    const document = page2.struct.children[0];
    if (!document) throw new Error("no document");
    document.children = [
      { role: "Table", mcids: [0], children: [] },
      leaf("P", 1),
      leaf("H2", 2),
      leaf("P", 3),
    ];
    const units = webUnits(doc, book("faq"), faqSettings);
    expect(units.map((u) => u.role)).toEqual([
      "H3",
      "FaqItem",
      "Table",
      "H2",
      "H3",
    ]);
    expect(units[1]?.text).toBe("Answer start.\nAnswer end.");
    expect(units[2]).toMatchObject({ role: "Table", pdfPage: 2 });
  });

  it("[EXTRACT-018] questions in a row have the same role, one level below the heading above", () => {
    const doc = synthetic();
    const document = doc.pages[1]?.struct?.children[0];
    if (!document) throw new Error("no document");
    document.children = [
      leaf("H4", 2),
      leaf("P", 3),
      leaf("P", 0),
      leaf("P", 1),
    ];
    const first = doc.pages[1]?.items[0];
    if (first) first.font = "Q";
    expect(
      webUnits(doc, book("faq"), faqSettings).map((u) => [u.role, u.text]),
    ).toEqual([
      ["H3", "Question one?"],
      ["FaqItem", "Answer start."],
      ["H4", "Next Section"],
      ["H5", "Question two?"],
      ["H5", "List entry"],
      ["FaqItem", "Answer end."],
    ]);
  });

  it("[EXTRACT-018] without an outline, the path of a question and its answer is the question alone", () => {
    const doc = synthetic();
    const document = doc.pages[1]?.struct?.children[0];
    if (!document) throw new Error("no document");
    document.children = [leaf("H2", 2), leaf("P", 3), leaf("P", 1)];
    const units = webUnits(doc, book("faq"), faqSettings);
    expect(
      buildPaths(units, doc.outline, loadConfig(), book("faq")).map((p) => [
        p.role,
        p.headings,
      ]),
    ).toEqual([
      ["H3", ["Question One?"]],
      ["FaqItem", ["Question One?"]],
      ["H2", ["Next Section"]],
      ["H3", ["Question Two?"]],
      ["FaqItem", ["Question Two?"]],
    ]);
  });

  it("[EXTRACT-018] an empty paragraph after a question doesn't open its item", () => {
    const doc = synthetic();
    const page1 = doc.pages[0];
    const document = page1?.struct?.children[0];
    if (!page1 || !document) throw new Error("no document");
    page1.items.push(text("", 690, 2));
    document.children = [leaf("P", 0), leaf("P", 2), leaf("P", 1)];
    const units = webUnits(doc, book("faq"), faqSettings);
    expect(units[1]).toMatchObject({
      role: "FaqItem",
      text: "Answer start.\nList entry\nAnswer end.",
    });
    document.children = [leaf("P", 0), leaf("P", 2)];
    page1.items = page1.items.filter((i) => i.mcid !== 1);
    doc.pages = [page1];
    expect(webUnits(doc, book("faq"), faqSettings).map((u) => u.role)).toEqual([
      "H3",
    ]);
  });
});
