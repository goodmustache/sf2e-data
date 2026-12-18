// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupFixtures,
  scenarioDoc,
  taggedBook,
  untaggedPuaBook,
  webErrata,
  writeFixture,
  writePdf,
  type FixtureDoc,
} from "../pdf-fixture.ts";

const PDFJS = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "node_modules",
  "pdfjs-dist",
);

afterEach(cleanupFixtures);

async function open(path: string) {
  const options = {
    data: new Uint8Array(readFileSync(path)),
    standardFontDataUrl: `${join(PDFJS, "standard_fonts")}/`,
    cMapUrl: `${join(PDFJS, "cmaps")}/`,
    cMapPacked: true,
    isEvalSupported: false,
    useSystemFonts: false,
    fontExtraProperties: true,
  };
  return getDocument(options).promise;
}

async function items(path: string, pageNo: number) {
  const pdf = await open(path);
  const page = await pdf.getPage(pageNo);
  const tc = await page.getTextContent({ disableNormalization: true });
  return tc.items.flatMap((i) => ("str" in i ? [i] : []));
}

interface StructJson {
  role?: string;
  id?: string;
  children?: (StructJson | { type: string; id: string })[];
}
function roles(node: StructJson | { type: string; id: string }): string[] {
  if (!("role" in node) || node.role === undefined) return [];
  return [node.role, ...(node.children ?? []).flatMap((c) => roles(c))];
}

function mcids(node: StructJson | { type: string; id: string }): string[] {
  if ("type" in node && node.type === "content") return [node.id];
  return "children" in node
    ? (node.children ?? []).flatMap((c) => mcids(c))
    : [];
}

describe("fixture PDF writer", () => {
  it("[EXTRACT-029] writes inside the temp dir only", () => {
    const path = writeFixture(taggedBook());
    expect(path.startsWith(tmpdir())).toBe(true);
    expect(existsSync(path)).toBe(true);
    cleanupFixtures();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(dirname(path))).toBe(false);
  });

  it("[EXTRACT-029] xref offsets point at their objects", () => {
    const text = Buffer.from(writePdf(taggedBook())).toString("latin1");
    const start = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    const table = text.slice(start).split("\n");
    expect(table[0]).toBe("xref");
    const count = Number(table[1]?.split(" ")[1]);
    expect(count).toBeGreaterThan(20);
    for (let n = 1; n < count; n += 1) {
      const offset = Number(table[2 + n]?.slice(0, 10));
      expect(text.slice(offset, offset + `${n} 0 obj`.length)).toBe(
        `${n} 0 obj`,
      );
    }
  });

  it("[EXTRACT-029] tagged book opens with 5 pages, a struct tree on page 3 and the outline titles", async () => {
    const pdf = await open(writeFixture(taggedBook()));
    expect(pdf.numPages).toBe(5);
    const page = await pdf.getPage(3);
    expect(page.view).toEqual([0, 0, 603, 783]);
    const tree = await page.getStructTree();
    expect(tree).not.toBeNull();
    const all = roles(tree);
    expect(all).toEqual(
      expect.arrayContaining(["H1", "P", "Table", "TR", "TD", "Span", "Sect"]),
    );
    const outline = await pdf.getOutline();
    const titles: string[] = [];
    const walk = (nodes: { title: string; items: unknown[] }[]): void => {
      for (const n of nodes) {
        titles.push(n.title);
        walk(n.items as { title: string; items: unknown[] }[]);
      }
    };
    walk(outline ?? []);
    expect(titles).toEqual(
      expect.arrayContaining([
        "Contents",
        "Chapter 2: Playing Along",
        "Hazzard Appendix",
        "List of Hazards",
        "Sidebar: Lamp Safety",
        "Lamp Tables",
      ]),
    );
  });

  it("[EXTRACT-029] page labels decode to printed = PDF - 1", async () => {
    const pdf = await open(writeFixture(taggedBook()));
    const labels = await pdf.getPageLabels();
    expect(labels?.[1]).toBe("1");
    expect(labels?.[4]).toBe("4");
    expect(labels?.[0]).toBe("");
  });

  it("[EXTRACT-029] icon glyphs decode to U+E100-U+E104", async () => {
    const got = (await items(writeFixture(taggedBook()), 3)).filter(
      (i) => i.str.trim() !== "",
    );
    const after = (head: string): string =>
      got[got.findIndex((i) => i.str === head) + 1]?.str ?? "";
    expect(after("GLOWMOTH SWARM")).toBe("\u{E101}");
    expect(after("QUICK TINKER")).toBe("\u{E100}");
    const doc: FixtureDoc = {
      tagged: false,
      pages: [
        {
          width: 200,
          height: 200,
          ops: [1, 2, 3, 4, 5].map((c) => ({
            kind: "text",
            text: String.fromCharCode(c),
            x: 10 + c * 20,
            y: 100,
            font: "Icon",
            size: 12,
          })),
        },
      ],
    };
    const str = (await items(writeFixture(doc), 1))
      .map((i) => i.str.trim())
      .join("");
    expect(
      Array.from({ length: str.length }, (_, i) => str.charCodeAt(i)),
    ).toEqual([0xe100, 0xe101, 0xe102, 0xe103, 0xe104]);
  });

  it('[EXTRACT-029] untagged PUA book has no struct tree and decodes to U+F0041 for "A"', async () => {
    const path = writeFixture(untaggedPuaBook());
    const pdf = await open(path);
    expect(pdf.numPages).toBe(2);
    const page = await pdf.getPage(1);
    expect(await page.getStructTree()).toBeNull();
    expect(page.view).toEqual([0, 0, 752, 970]);
    const str = (await items(path, 1)).map((i) => i.str).join("");
    expect(str).toContain("\u{F0041}");
    expect(str).toContain("");
    const icons = (await items(path, 2)).map((i) => i.str).join("");
    for (const c of ["Ȱ", "", "", "", ""]) expect(icons).toContain(c);
  });

  it("[EXTRACT-029] the Type3 icon procs draw only abstract shapes", () => {
    for (const doc of [taggedBook(), untaggedPuaBook()]) {
      const text = Buffer.from(writePdf(doc)).toString("latin1");
      const objs = new Map<number, string>();
      for (const chunk of text.split("endobj")) {
        const m = /(\d+) 0 obj\n([\s\S]*)/.exec(chunk);
        if (m) objs.set(Number(m[1]), m[2] ?? "");
      }
      const procs =
        [...text.matchAll(/\/CharProcs << ([^>]*)>>/g)][0]?.[1] ?? "";
      const ids = [...procs.matchAll(/\/g\d+ (\d+) 0 R/g)].map((m) =>
        Number(m[1]),
      );
      expect(ids.length).toBeGreaterThanOrEqual(5);
      for (const id of ids) {
        const body =
          /stream\n([\s\S]*)\nendstream/.exec(objs.get(id) ?? "")?.[1] ?? "";
        const ops = body
          .split(/\s+/)
          .filter((t) => t !== "" && Number.isNaN(Number(t)));
        expect(["d0", "d1"]).toContain(ops[0]);
        for (const op of ops)
          expect(["d0", "d1", "re", "m", "l", "h", "f"]).toContain(op);
      }
    }
  });

  it("[EXTRACT-029] tagged book page 3 has the entry headings, a mid-word split and hasEOL lines", async () => {
    const path = writeFixture(taggedBook());
    const got = await items(path, 3);
    const strs = got.map((i) => i.str);
    expect(strs).toContain("GLOWMOTH SWARM");
    expect(strs).toContain("QUICK TINKER");
    expect(strs).toContain("Once you tink");
    expect(strs.some((s) => s.startsWith("ered with it"))).toBe(true);
    expect(strs.join("")).toContain("(see page 3)");
    expect(got.find((i) => i.str.startsWith("ered with it"))?.hasEOL).toBe(
      true,
    );
    const pdf = await open(path);
    const tree = (await (await pdf.getPage(3)).getStructTree()) as StructJson;
    expect(mcids(tree).length).toBeGreaterThan(15);
  });

  it("[EXTRACT-029] page 3 content stream is in reading order", async () => {
    const strs = (await items(writeFixture(taggedBook()), 3)).map((i) => i.str);
    const order = [
      "LIST OF HAZARDS",
      "GLOWMOTH SWARM",
      "QUICK TINKER",
      "UNCOMMON",
      "LIGHT",
      "TOOL",
      "Once you tink",
      "LAMP SAFETY",
    ];
    const at = order.map((o) => strs.indexOf(o));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("[EXTRACT-029] web errata content stream is in reading order", async () => {
    const strs = (await items(writeFixture(webErrata()), 1)).map((i) => i.str);
    const at = [
      "Fixture Manual Errata",
      "•",
      "Lamp Tables: change",
      "Glowmoth Swarm: the",
      "Quick Tinker: add",
    ].map((o) => strs.findIndex((x) => x.startsWith(o)));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("[EXTRACT-029] the split table lists rows 1-3 on page 5 as ghosts", async () => {
    const pdf = await open(writeFixture(taggedBook()));
    const tree = (await (await pdf.getPage(5)).getStructTree()) as StructJson;
    expect(roles(tree).filter((r) => r === "TR").length).toBe(7);
    const p4 = await (await pdf.getPage(4)).getStructTree();
    expect(roles(p4 as StructJson).filter((r) => r === "TR").length).toBe(7);
  });

  it("[EXTRACT-029] web errata has a list and a FAQ page with no page labels", async () => {
    const path = writeFixture(webErrata());
    const pdf = await open(path);
    expect(await pdf.getPageLabels()).toBeNull();
    const tree = (await (await pdf.getPage(1)).getStructTree()) as StructJson;
    expect(roles(tree)).toEqual(
      expect.arrayContaining(["H1", "L", "LI", "Lbl", "P"]),
    );
    expect(roles(tree).filter((r) => r === "LI")).toHaveLength(3);
    const text = (await items(path, 1)).map((i) => i.str).join(" ");
    for (const n of ["page 4", "page 3"]) expect(text).toContain(n);
    const page2 = (await items(path, 2)).filter((i) => i.str !== "");
    expect(page2.map((i) => i.str)).toEqual([
      "Can a glowmoth swarm light a lamp?",
      "Yes, when it settles on the lamp for a full round.",
      "A swarm that is driven off cannot do so.",
    ]);
  });

  it("[EXTRACT-029] scenario doc has its headings and one page without text", async () => {
    const path = writeFixture(scenarioDoc());
    const pdf = await open(path);
    expect(pdf.numPages).toBe(4);
    const texts = [];
    for (let n = 1; n <= 4; n += 1)
      texts.push((await items(path, n)).map((i) => i.str).join(" "));
    expect(texts[0]).toMatch(/EVENT 1: /);
    expect(texts[0]).toMatch(/ OBSTACLE 2/);
    expect(texts[1]).toContain("CHRONICLE SHEET");
    expect(texts[2]).toContain("ORC Notice");
    expect(texts[3]).toBe("");
  });
});
