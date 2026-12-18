// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { normalizeOutline, skipPages } from "../../extract/outline.ts";
import type { OutlineNode } from "../../extract/types.ts";

const outline: OutlineNode[] = [
  { title: "Contents", pdfPage: 1, children: [] },
  {
    title: "Chapter 2: Playing Along",
    pdfPage: 2,
    children: [
      {
        title: "Appendix 1: Hazzard Appendix",
        pdfPage: 2,
        children: [{ title: "Sidebar: Lamp Safety", pdfPage: 3, children: [] }],
      },
      { title: "Map: Lamp Hall", pdfPage: 4, children: [] },
      { title: "Handout: Note", pdfPage: 5, children: [] },
      { title: "Chart: Fuel", pdfPage: 6, children: [] },
    ],
  },
  { title: "Index", pdfPage: 8, children: [] },
];

describe("outline", () => {
  it("[EXTRACT-010] prefixes stripped and marks recorded", () => {
    const n = normalizeOutline(outline);
    expect(n[1]?.title).toBe("Playing Along");
    const kids = n[1]?.children ?? [];
    expect(kids.map((k) => k.title)).toEqual([
      "Hazzard Appendix",
      "Lamp Hall",
      "Note",
      "Fuel",
    ]);
    expect(kids.map((k) => k.mark)).toEqual([
      undefined,
      "map",
      "handout",
      "chart",
    ]);
    expect(kids[0]?.children[0]).toMatchObject({
      title: "Lamp Safety",
      mark: "sidebar",
      pdfPage: 3,
    });
  });
  it("[EXTRACT-030] TOC and index pages are skipped", () => {
    expect([...skipPages(outline, 10)].sort((a, b) => a - b)).toEqual([
      1, 8, 9, 10,
    ]);
    expect([
      ...skipPages([
        { title: "Table of Contents", pdfPage: 1, children: [] },
        { title: "A", pdfPage: 3, children: [] },
      ]),
    ]).toEqual([1, 2]);
  });
});
