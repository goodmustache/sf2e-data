// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { RawDoc, StructNode, TextItem } from "../../extract/types.ts";
import {
  cleanupFixtures,
  scenarioDoc,
  taggedBook,
  untaggedPuaBook,
  webErrata,
  writeFixture,
} from "../pdf-fixture.ts";

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("pdfjs-dist/legacy/build/pdf.mjs")>();
  return { ...actual, getDocument: vi.fn(actual.getDocument) };
});

const { readPdf, clampWidth } = await import("../../extract/pdf/reader.ts");
const { kidsInOrder } = await import("../../extract/join.ts");

const PDFJS = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "node_modules",
  "pdfjs-dist",
);

afterEach(cleanupFixtures);

function page(doc: RawDoc, n: number) {
  const p = doc.pages.find((x) => x.pdfPage === n);
  if (!p) throw new Error(`no page ${n}`);
  return p;
}
function item(items: TextItem[], text: string): TextItem {
  const i = items.find((x) => x.str.includes(text));
  if (!i) throw new Error(`no item ${text}`);
  return i;
}
function roles(n: StructNode): string[] {
  return [n.role, ...n.children.flatMap(roles)];
}
function outlineTitles(nodes: RawDoc["outline"]): string[] {
  return nodes.flatMap((n) => [n.title, ...outlineTitles(n.children)]);
}

describe("pdfjs reader", () => {
  it("[EXTRACT-008] items carry the nearest ancestor MCID", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    const items = page(doc, 3).items;
    expect(item(items, "LIST OF HAZARDS").mcid).toBe(0);
    expect(item(items, "GLOWMOTH SWARM").mcid).toBe(1);
    const entry = items.filter((i) => i.mcid === 1);
    expect(entry.length).toBeGreaterThanOrEqual(2);
    expect(item(items, "QUICK TINKER").mcid).toBe(4);
    expect(item(items, "UNCOMMON").mcid).toBe(5);
    expect(item(items, "Once you tink").mcid).toBe(8);
    expect(item(items, "ered with it").mcid).toBe(9);
  });

  it("[EXTRACT-008] artifact items are flagged", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    const header = item(page(doc, 2).items, "FIXTURE MANUAL");
    expect(header.artifact).toBe(true);
    expect(header.mcid).toBeUndefined();
    const body = page(doc, 3).items.filter((i) => i.str.trim() !== "");
    expect(body.some((i) => i.artifact === true)).toBe(true);
    expect(
      item(page(doc, 3).items, "LIST OF HAZARDS").artifact,
    ).toBeUndefined();
  });

  it("[EXTRACT-008] font names are real BaseFonts after the operator list", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    const items = page(doc, 3).items;
    const heading = item(items, "LIST OF HAZARDS");
    expect(heading.font).toBe("FixtureHeading");
    expect(heading.size).toBeCloseTo(20, 1);
    expect(heading.x).toBeCloseTo(60, 1);
    const body = item(items, "Once you tink");
    expect(body.font).toMatch(/^Helvetica/);
    expect(body.font).not.toMatch(/\+/);
    expect(items.find((i) => i.str === "2")?.font).toMatch(/^Courier/);
    const icon = items.find((i) => i.str === "");
    expect(icon).toBeDefined();
    expect(icon?.font).not.toBe(body.font);
    expect(icon?.font).toBe("Type3");
  });

  it("[EXTRACT-008] struct tree maps roles and mcids", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    const shape = (n: StructNode): string =>
      `${n.role}[${n.mcids.join(",")}]${n.children.length > 0 ? `(${n.children.map(shape).join(" ")})` : ""}`;
    const struct = page(doc, 3).struct;
    expect(struct ? shape(struct) : undefined).toBe(
      "Root[](Document[](H1[0] P[1] P[2] P[3] P[4] P[](Table[](TR[](TD[5] TD[6])) Span[7]) P[8,9] P[10] P[11] P[12] Sect[](P[13] P[14] P[15]) P[16] P[17]))",
    );
    expect(roles(page(doc, 4).struct as StructNode)).toContain("Table");
  });

  it("[EXTRACT-008] a node's own mcids and child elements keep their /K order", async () => {
    const path = writeFixture({
      tagged: true,
      pages: [
        {
          width: 300,
          height: 300,
          ops: [
            {
              kind: "text",
              text: "see ",
              x: 20,
              y: 250,
              font: "Body",
              size: 12,
              mcid: 0,
            },
            {
              kind: "text",
              text: "page 4",
              x: 60,
              y: 250,
              font: "Body",
              size: 12,
              mcid: 1,
            },
            {
              kind: "text",
              text: " now",
              x: 110,
              y: 250,
              font: "Body",
              size: 12,
              mcid: 2,
            },
          ],
        },
      ],
      struct: [
        {
          role: "Document",
          children: [
            {
              role: "P",
              kids: [
                { page: 1, mcid: 0 },
                { role: "Link", mcids: [{ page: 1, mcid: 1 }] },
                { page: 1, mcid: 2 },
              ],
            },
          ],
        },
      ],
    });
    const p = (page(await readPdf(path), 1).struct as StructNode).children[0]
      ?.children[0] as StructNode;
    expect(
      kidsInOrder(p).map((k) => ("mcid" in k ? k.mcid : k.child.role)),
    ).toEqual([0, "Link", 2]);
  });

  it("[EXTRACT-008] an item outside any marked content has no mcid and is not an artifact", async () => {
    const path = writeFixture({
      tagged: true,
      pages: [
        {
          width: 300,
          height: 300,
          ops: [
            {
              kind: "text",
              text: "Inside",
              x: 20,
              y: 250,
              font: "Body",
              size: 12,
              mcid: 0,
            },
            {
              kind: "text",
              text: "Outside",
              x: 20,
              y: 200,
              font: "Body",
              size: 12,
            },
          ],
        },
      ],
      struct: [
        {
          role: "Document",
          children: [{ role: "P", mcids: [{ page: 1, mcid: 0 }] }],
        },
      ],
    });
    const items = page(await readPdf(path), 1).items;
    expect(item(items, "Inside").mcid).toBe(0);
    const outside = item(items, "Outside");
    expect(outside.mcid).toBeUndefined();
    expect(outside.artifact).toBeUndefined();
  });

  it("[EXTRACT-008] a truncated file rejects", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    try {
      const path = join(dir, "broken.pdf");
      writeFileSync(path, "%PDF-1.7\n1 0 obj\n<< /Type /Catalog");
      await expect(readPdf(path)).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("[EXTRACT-008] the untagged book has no struct and is read anyway", async () => {
    const doc = await readPdf(writeFixture(untaggedPuaBook()));
    expect(doc.pdfPages).toBe(2);
    for (const p of doc.pages) {
      expect(p.struct).toBeUndefined();
      expect(p.items.length).toBeGreaterThan(0);
      expect(p.items.every((i) => i.mcid === undefined)).toBe(true);
    }
    expect(page(doc, 1).width).toBe(752);
    expect(
      page(doc, 1).items.some(
        (i) => i.str.includes("\u{f0046}") || i.str.includes(""),
      ),
    ).toBe(true);
  });

  it("[EXTRACT-008] outline nodes resolve to pdf pages", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    expect(doc.outline.map((n) => [n.title, n.pdfPage])).toEqual([
      ["Contents", 1],
      ["Chapter 2: Playing Along", 2],
    ]);
    const hazards = doc.outline[1]?.children[0]?.children[0];
    expect(hazards?.title).toBe("List of Hazards");
    expect(hazards?.pdfPage).toBe(3);
    expect(hazards?.children[0]?.pdfPage).toBe(3);
    expect(outlineTitles(doc.outline)).toContain("Lamp Tables");
    expect((await readPdf(writeFixture(untaggedPuaBook()))).outline).toEqual(
      [],
    );
  });

  it("[EXTRACT-015] page labels are returned", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    expect(doc.pageLabels).toEqual(["", "1", "2", "3", "4"]);
    expect(
      (await readPdf(writeFixture(webErrata()))).pageLabels,
    ).toBeUndefined();
  });

  it("[EXTRACT-008] pages option reads only those pages", async () => {
    const doc = await readPdf(writeFixture(scenarioDoc()), { pages: [1] });
    expect(doc.pdfPages).toBe(4);
    expect(doc.pages.map((p) => p.pdfPage)).toEqual([1]);
    expect(doc.pages[0]?.width).toBe(612);
    expect(doc.pages[0]?.height).toBe(792);
    expect(doc.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("[EXTRACT-025] getDocument options use local paths", async () => {
    const getDocument = vi.mocked(pdfjs.getDocument);
    getDocument.mockClear();
    await readPdf(writeFixture(taggedBook()), { pages: [1] });
    expect(getDocument).toHaveBeenCalledTimes(1);
    const options = getDocument.mock.calls[0]?.[0] as unknown as Record<
      string,
      unknown
    >;
    expect(String(options["standardFontDataUrl"]).startsWith(PDFJS)).toBe(true);
    expect(String(options["cMapUrl"]).startsWith(PDFJS)).toBe(true);
    expect(options["isEvalSupported"]).toBe(false);
    expect(options["useSystemFonts"]).toBe(false);
    expect(options["fontExtraProperties"]).toBe(true);
  });

  it("[EXTRACT-009] text is not NFKC-normalised by pdfjs", async () => {
    const text = "a\u00a0b"; // the Helvetica glyph for 0xA0 decodes to a plain space, so only the option is asserted
    const path = writeFixture({
      tagged: false,
      pages: [
        {
          width: 300,
          height: 300,
          ops: [{ kind: "text", text, x: 20, y: 200, font: "Body", size: 12 }],
        },
      ],
    });
    const task = pdfjs.getDocument({
      data: new Uint8Array(readFileSync(path)),
    });
    const probe = await task.promise;
    const proto = Object.getPrototypeOf(await probe.getPage(1)) as {
      getTextContent: (o: object) => unknown;
    };
    const spy = vi.spyOn(proto, "getTextContent");
    const doc = await readPdf(path);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        disableNormalization: true,
        includeMarkedContent: true,
      }),
    );
    spy.mockRestore();
    await task.destroy();
    expect(doc.pages[0]?.items.map((i) => i.str).join("")).toMatch(/^a.b$/);
  });
});

describe("clampWidth", () => {
  it("[EXTRACT-008] item widths are clamped to 2.1 x size per character", () => {
    expect(clampWidth(1092, "x", 14.5)).toBeCloseTo(30.45);
    expect(clampWidth(436, "ab", 10)).toBeCloseTo(42);
    expect(clampWidth(40, "ab", 10)).toBe(40);
    expect(clampWidth(0, "", 10)).toBe(0);
    expect(clampWidth(500, "", 10)).toBeCloseTo(21);
    expect(clampWidth(40, "abcd", 10)).toBe(40);
  });
});
