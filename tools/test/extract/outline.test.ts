// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  correctOutline,
  normalizeOutline,
  skipPages,
} from "../../extract/outline.ts";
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

describe("outline corrections", () => {
  const n = (
    title: string,
    pdfPage: number,
    children: OutlineNode[] = [],
  ): OutlineNode => ({ title, pdfPage, children });
  const lamps = (): OutlineNode[] => [
    n("Lamp Quarter", 2, [
      n("Landmarks", 3, [
        n("Wick Hall", 3),
        n("Oil Pier", 4),
        n("Ash Gate", 6),
      ]),
      n("Tallow & Sons", 4, [n("Back Room", 5)]),
      n("Snuffer Inn", 7),
    ]),
    n("Glass Quarter", 8, [n("Landmarks", 9)]),
  ];
  const landmarks = { title: "Landmarks", pdfPage: 3 };
  const titles = (nodes: OutlineNode[]): unknown[] =>
    nodes.map((x) =>
      x.children.length === 0 ? x.title : [x.title, ...titles(x.children)],
    );

  it("[EXTRACT-010] a correction renames a node, found by title and page", () => {
    const out = correctOutline(lamps(), [
      { title: "landmarks", pdfPage: 9, as: "Glass Landmarks" },
    ]);
    expect(titles(out)).toEqual([
      [
        "Lamp Quarter",
        ["Landmarks", "Wick Hall", "Oil Pier", "Ash Gate"],
        ["Tallow & Sons", "Back Room"],
        "Snuffer Inn",
      ],
      ["Glass Quarter", "Glass Landmarks"],
    ]);
  });
  it("[EXTRACT-010] a moved node takes its children along and stands by page, last on its page", () => {
    const out = correctOutline(lamps(), [
      { title: "Tallow and Sons", pdfPage: 4, under: landmarks },
      { title: "Snuffer Inn", pdfPage: 7, under: landmarks },
    ]);
    expect(titles(out)).toEqual([
      [
        "Lamp Quarter",
        [
          "Landmarks",
          "Wick Hall",
          "Oil Pier",
          ["Tallow & Sons", "Back Room"],
          "Ash Gate",
          "Snuffer Inn",
        ],
      ],
      ["Glass Quarter", "Landmarks"],
    ]);
  });
  it("[EXTRACT-010] corrections name nodes as the PDF does, whatever their order", () => {
    const out = correctOutline(lamps(), [
      { title: "Landmarks", pdfPage: 3, as: "Sights" },
      { title: "Snuffer Inn", pdfPage: 7, as: "Inn", under: landmarks },
    ]);
    expect(titles(out)[0]).toEqual([
      "Lamp Quarter",
      ["Sights", "Wick Hall", "Oil Pier", "Ash Gate", "Inn"],
      ["Tallow & Sons", "Back Room"],
    ]);
  });
  it("[EXTRACT-010] a node may move under a child of its own that another correction moves out, in either order", () => {
    const moves = [
      {
        title: "Lamp Quarter",
        pdfPage: 2,
        under: { title: "Snuffer Inn", pdfPage: 7 },
      },
      {
        title: "Snuffer Inn",
        pdfPage: 7,
        under: { title: "Glass Quarter", pdfPage: 8 },
      },
    ];
    for (const list of [moves, moves.toReversed()])
      expect(titles(correctOutline(lamps(), list))).toEqual([
        [
          "Glass Quarter",
          [
            "Snuffer Inn",
            [
              "Lamp Quarter",
              ["Landmarks", "Wick Hall", "Oil Pier", "Ash Gate"],
              ["Tallow & Sons", "Back Room"],
            ],
          ],
          "Landmarks",
        ],
      ]);
  });
  it("[EXTRACT-010] a correction names its node with the prefix that the outline gives it", () => {
    const boxed = [n("Sidebar: Wick Rules", 2)];
    expect(
      titles(
        correctOutline(boxed, [
          { title: "Sidebar: Wick Rules", pdfPage: 2, as: "Wick Laws" },
        ]),
      ),
    ).toEqual(["Wick Laws"]);
    expect(() =>
      correctOutline(boxed, [{ title: "Wick Rules", pdfPage: 2, as: "X" }]),
    ).toThrow("matches 0 nodes");
  });
  it("[EXTRACT-010] the outline given stays as it was", () => {
    const given = lamps();
    correctOutline(given, [
      { title: "Snuffer Inn", pdfPage: 7, as: "Inn", under: landmarks },
    ]);
    expect(given).toEqual(lamps());
  });
  it("[EXTRACT-010] a node or parent that matches none or several fails with its title", () => {
    const twice = [...lamps(), n("Snuffer Inn", 7)];
    const inn = { title: "Snuffer Inn", pdfPage: 7 };
    expect(() =>
      correctOutline(lamps(), [{ title: "Snuffer Inn", pdfPage: 6, as: "X" }]),
    ).toThrow(/"Snuffer Inn".*page 6.*matches 0/);
    expect(() => correctOutline(twice, [{ ...inn, as: "X" }])).toThrow(
      /"Snuffer Inn".*page 7.*matches 2/,
    );
    expect(() =>
      correctOutline(lamps(), [
        { ...inn, under: { title: "Candle Row", pdfPage: 3 } },
      ]),
    ).toThrow(/"Candle Row".*page 3.*matches 0/);
    expect(() => correctOutline(twice, [{ ...landmarks, under: inn }])).toThrow(
      /"Snuffer Inn".*page 7.*matches 2/,
    );
  });
  it("[EXTRACT-010] a parent inside the moved node, or the node itself, fails with its title", () => {
    const quarter = { title: "Lamp Quarter", pdfPage: 2 };
    expect(() =>
      correctOutline(lamps(), [
        { ...quarter, under: { title: "Oil Pier", pdfPage: 4 } },
      ]),
    ).toThrow(/"Oil Pier".*inside "Lamp Quarter"/);
    expect(() =>
      correctOutline(lamps(), [{ ...quarter, under: quarter }]),
    ).toThrow(/"Lamp Quarter".*inside "Lamp Quarter"/);
    expect(() =>
      correctOutline(lamps(), [
        { title: "Back Room", pdfPage: 5, under: landmarks },
        { ...landmarks, under: { title: "Snuffer Inn", pdfPage: 7 } },
        { title: "Snuffer Inn", pdfPage: 7, under: landmarks },
      ]),
    ).toThrow(/"Snuffer Inn".*inside "Landmarks"/);
  });
});
