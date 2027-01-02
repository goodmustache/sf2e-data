// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { glyphTokens } from "../../extract/glyphs.ts";
import { joinItems, joinPage, mergeDropCaps } from "../../extract/join.ts";
import { readPdf } from "../../extract/pdf/reader.ts";
import type {
  ProfileSettings,
  RawPage,
  StructNode,
  TextItem,
  Unit,
} from "../../extract/types.ts";
import { cleanupFixtures, taggedBook, writeFixture } from "../pdf-fixture.ts";

afterEach(cleanupFixtures);

const settings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.9, chapterTabY: 0.9, footerY: 0.05 },
};

function it_(str: string, o: Partial<TextItem> = {}): TextItem {
  return {
    str,
    x: 0,
    y: 100,
    w: 10,
    h: 10,
    font: "Body",
    size: 10,
    hasEOL: false,
    ...o,
  };
}
function unit(text: string, role = "P"): Unit {
  return {
    pdfPage: 1,
    role,
    structPath: [],
    text,
    font: "Body",
    size: 10,
    bbox: [0, 0, 1, 1],
  };
}

describe("joinItems", () => {
  it("[EXTRACT-009] mid-word splits join without a space", () => {
    expect(joinItems([it_("tink"), it_("ered")], settings)).toBe("tinkered");
  });
  it("[EXTRACT-009] hasEOL adds a space", () => {
    expect(
      joinItems([it_("lamp", { hasEOL: true }), it_("glows")], settings),
    ).toBe("lamp glows");
  });
  it("[EXTRACT-009] no space after a line-end hyphen and no dehyphenation", () => {
    expect(
      joinItems([it_("well-", { hasEOL: true }), it_("lit")], settings),
    ).toBe("well-lit");
    expect(joinItems([it_("a–", { hasEOL: true }), it_("b")], settings)).toBe(
      "a–b",
    );
  });
  describe("two items on different lines with no space or hasEOL between them", () => {
    const pair = (a: Partial<TextItem>, b: Partial<TextItem>): string =>
      joinItems(
        [it_("lamp", { x: 50, w: 20, ...a }), it_("glows", { x: 300, ...b })],
        settings,
      );
    it("[EXTRACT-009] are separated when they are over 2 pt apart in height and more than 0.5 x the size apart across", () => {
      expect(pair({ y: 100 }, { y: 700 })).toBe("lamp glows");
      expect(pair({ y: 100 }, { y: 97.9 })).toBe("lamp glows");
      expect(pair({ y: 100 }, { y: 98 })).toBe("lampglows");
      expect(pair({ y: 100 }, { y: 90, x: 75.1 })).toBe("lamp glows");
      expect(pair({ y: 100 }, { y: 90, x: 75 })).toBe("lampglows");
      expect(pair({ y: 100, x: 300 }, { y: 90, x: 50 })).toBe("lamp glows");
    });
    it("[EXTRACT-009] join when their sizes differ (a raised mark)", () => {
      expect(pair({ y: 100 }, { y: 104, size: 6 })).toBe("lampglows");
    });
    it("[EXTRACT-009] join after a hyphen, and get one space where there is one already", () => {
      const far = { x: 300, y: 700 };
      const text = (...items: TextItem[]): string => joinItems(items, settings);
      expect(text(it_("well-"), it_("lit", far))).toBe("well-lit");
      expect(text(it_("(see"), it_(" page 4)", far))).toBe("(see page 4)");
      expect(text(it_("lamp"), it_(" "), it_("glows", far))).toBe("lamp glows");
    });
    it("[EXTRACT-009] are measured from the last visible item, not from a blank one", () => {
      expect(
        joinItems(
          [
            it_("lamp", { x: 50, w: 20 }),
            it_("", { x: 300, y: 700, w: 0 }),
            it_("\u0007", { x: 300, y: 700, w: 0 }),
            it_("glows", { x: 300, y: 700 }),
          ],
          settings,
        ),
      ).toBe("lamp glows");
    });
  });
  it("[EXTRACT-009] a suspended hyphen before 'and' or 'or' gets a space", () => {
    const text = (a: string, b: string): string =>
      joinItems([it_(a, { hasEOL: true }), it_(b)], settings);
    expect(text("oil-", "and gas-fed lamps")).toBe("oil- and gas-fed lamps");
    expect(text("oil-", "or gas-fed lamps")).toBe("oil- or gas-fed lamps");
    expect(text("trim-", "and-light drill")).toBe("trim-and-light drill");
    expect(text("oil-", "orange lamp")).toBe("oil-orange lamp");
    expect(text("2-", "and 3-wick lamps")).toBe("2-and 3-wick lamps");
  });
  it("[EXTRACT-009] a kerning space inside brackets or before a comma is dropped", () => {
    const text = (str: string): string => joinItems([it_(str)], settings);
    expect(text("lamp ( jade) and ( 2 wicks)")).toBe(
      "lamp (jade) and (2 wicks)",
    );
    expect(text("lamp (jade ) , wick , oil 2 , end")).toBe(
      "lamp (jade) , wick, oil 2, end",
    );
    expect(text("( [one-action] ) ( +1 )")).toBe("( [one-action] ) ( +1)");
  });
  it("[EXTRACT-009] an item of control characters only is a space when at least 0.2 x its size wide", () => {
    const text = (str: string, w: number): string =>
      joinItems([it_("lamp"), it_(str, { w }), it_("grade")], settings);
    expect(text("\u0001", 2)).toBe("lamp grade");
    expect(text("\u0001\u0001", 3.3)).toBe("lamp grade");
    expect(text("\u0001", 1.9)).toBe("lampgrade");
    expect(text("\u0001s", 9)).toBe("lampsgrade");
  });
  it("[EXTRACT-009] control chars are stripped and only ligatures get NFKC", () => {
    expect(joinItems([it_("ﬁre\u0007")], settings)).toBe("fire");
    expect(joinItems([it_("①")], settings)).toBe("①");
  });
  it("[EXTRACT-009] glyphTokens lists tokens in order", () => {
    expect(
      glyphTokens("A [one-action] b [reaction] [bogus] [three-actions]"),
    ).toEqual(["one-action", "reaction", "three-actions"]);
  });
});

describe("joinItems icon font residue", () => {
  const gs: ProfileSettings = { ...settings, glyphFont: "Icons" };
  const icon = (str: string, w = 9): TextItem =>
    it_(str, { font: "Icons", hasEOL: false, w });
  const residue = "[one-action"
    .split("")
    .flatMap((c) => [icon(c, 0), icon(" ", 0.1)]);
  it("[EXTRACT-009] zero-width glyph-font residue is dropped, not joined into a token", () => {
    const items = [
      it_("NAME", { hasEOL: false }),
      it_(" ", { hasEOL: false }),
      ...residue,
      icon("[two-actions]"),
      icon(" ", 0.6),
      it_("SPELL 1", { hasEOL: false }),
    ];
    expect(joinItems(items, gs)).toBe("NAME [two-actions] SPELL 1");
    expect(glyphTokens(joinItems(items, gs))).toEqual(["two-actions"]);
  });
  it("[EXTRACT-009] a glyph-font item keeps its whole tokens and loses a trailing partial one", () => {
    expect(
      joinItems(
        [
          it_("Aid ", { hasEOL: false }),
          icon("[reaction][free-actio", 3.1),
          it_("(basic)", { hasEOL: false }),
        ],
        gs,
      ),
    ).toBe("Aid [reaction](basic)");
  });
  it("[EXTRACT-009] a glyph-font item 0.2 wide is no residue, a narrower one is", () => {
    const text = (w: number): string =>
      joinItems([icon("[reaction]", w), it_(" Lamp")], gs);
    expect(text(0.2)).toBe("[reaction] Lamp");
    expect(text(0.19)).toBe("Lamp");
  });
  it("[EXTRACT-009] a glyph-font item of only spaces is kept at any width", () => {
    for (const w of [0, 0.1]) {
      expect(
        joinItems(
          [icon("[one-action]"), icon(" ", w), it_("Light the lamp")],
          gs,
        ),
      ).toBe("[one-action] Light the lamp");
    }
  });
  it("[EXTRACT-009] U+0008 in the glyph font is read as a space, and stripped elsewhere", () => {
    expect(
      joinItems(
        [icon("[one-action]"), icon("\u0008", 0), it_("Light the lamp")],
        gs,
      ),
    ).toBe("[one-action] Light the lamp");
    expect(
      joinItems([it_("Lamp"), it_("\u0008", { w: 0 }), it_("light")], gs),
    ).toBe("Lamplight");
  });
  it("[EXTRACT-009] a wide glyph-font item keeps only its whole tokens and spaces", () => {
    expect(
      joinItems(
        [
          icon("[two-actions]"),
          icon(" ", 0.6),
          icon("two-action", 3),
          it_("Lamp"),
        ],
        gs,
      ),
    ).toBe("[two-actions] Lamp");
    expect(
      joinItems(
        [icon("[one-action] on [REACTION]e-action", 3), it_(" Lamp")],
        gs,
      ),
    ).toBe("[one-action] [reaction] Lamp");
  });
  it("[EXTRACT-009] a whole-token icon, and text with no glyph font set, are left alone", () => {
    const items = [
      it_("Strike", { hasEOL: false }),
      it_(" ", { hasEOL: false }),
      icon("[one-action]"),
      icon(" ", 0.6),
      it_("Melee", { hasEOL: false }),
    ];
    expect(joinItems(items, gs)).toBe("Strike [one-action] Melee");
    expect(joinItems([...residue, it_("x")], settings)).toBe(
      "[ o n e - a c t i o n x",
    );
  });
});

describe("joinItems space before a glyph token", () => {
  it("[EXTRACT-009] a glyph token directly after a letter or digit gets a space before it", () => {
    expect(
      joinItems(
        [it_("SURGE", { hasEOL: false }), it_("[reaction]", { hasEOL: false })],
        settings,
      ),
    ).toBe("SURGE [reaction]");
    expect(
      joinItems(
        [
          it_("Strike ", { hasEOL: false }),
          it_("[one-action]", { hasEOL: false }),
        ],
        settings,
      ),
    ).toBe("Strike [one-action]");
    expect(
      joinItems(
        [
          it_("[one-action]", { hasEOL: false }),
          it_("[two-actions]", { hasEOL: false }),
        ],
        settings,
      ),
    ).toBe("[one-action][two-actions]");
  });
  it("[EXTRACT-009] a glyph token set in capitals is the canonical lowercase token", () => {
    expect(
      joinItems(
        [
          it_("SURGE[REACTION] ", { hasEOL: false }),
          it_("[Free-Action]", { hasEOL: false }),
        ],
        settings,
      ),
    ).toBe("SURGE [reaction] [free-action]");
  });
});

describe("mergeDropCaps", () => {
  it("[EXTRACT-009] drop cap merges", () => {
    const out = mergeDropCaps([unit("T"), unit("he lamp glows")]);
    expect(out.map((u) => u.text)).toEqual(["The lamp glows"]);
  });
  it("[EXTRACT-009] a lone capital before a capital-start P does not merge", () => {
    expect(mergeDropCaps([unit("A"), unit("Lamp")]).map((u) => u.text)).toEqual(
      ["A", "Lamp"],
    );
  });
});

function node(
  role: string,
  mcids: number[],
  children: StructNode[] = [],
  mcidAt?: number[],
): StructNode {
  return mcidAt ? { role, mcids, children, mcidAt } : { role, mcids, children };
}

describe("joinPage", () => {
  it("[EXTRACT-009] a leaf's own MCIDs and inline children join in /K order", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node(
        "Root",
        [],
        [node("P", [0, 2], [node("Link", [1])], [0, 1])],
      ),
    };
    const kept = [
      it_("see ", { mcid: 0 }),
      it_("page 4", { mcid: 1 }),
      it_(" now", { mcid: 2 }),
    ];
    expect(joinPage(page, kept, settings).map((u) => u.text)).toEqual([
      "see page 4 now",
    ]);
  });
  it("[EXTRACT-009] a leaf's block children before its first own text are read before it, the others after it", () => {
    const cell = (mcid: number): StructNode =>
      node("Table", [], [node("TR", [], [node("TD", [mcid])])]);
    const order = (p: StructNode, own: TextItem[]): string[] =>
      joinPage(
        {
          pdfPage: 1,
          width: 600,
          height: 800,
          items: [],
          struct: node("Root", [], [p]),
        },
        [it_("CELL", { mcid: 9 }), ...own],
        settings,
      ).map((u) => u.text || u.role);
    const lamp = it_("The lamp glows.", { mcid: 1 });
    const span = node("Span", [1]);
    expect(order(node("P", [], [cell(9), span]), [lamp])).toEqual([
      "Table",
      "The lamp glows.",
    ]);
    expect(order(node("P", [1], [cell(9)], [1]), [lamp])).toEqual([
      "Table",
      "The lamp glows.",
    ]);
    expect(order(node("P", [], [span, cell(9)]), [lamp])).toEqual([
      "The lamp glows.",
      "Table",
    ]);
    // A blank run before the table is no text; a second table after the text stays after it.
    expect(
      order(node("P", [0], [cell(9), span, node("Div", [2])], [0]), [
        it_(" ", { mcid: 0 }),
        lamp,
        it_("Oil it daily.", { mcid: 2 }),
      ]),
    ).toEqual(["Table", "The lamp glows.", "Oil it daily."]);
    // A table inside a Span is the leaf's own text.
    expect(
      order(node("P", [], [node("Span", [], [cell(1)]), cell(9)]), [lamp]),
    ).toEqual(["The lamp glows.", "Table"]);
  });
  it("[EXTRACT-009] a non-leaf node's own MCIDs and inline children join in /K order around a block child", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node(
        "Root",
        [],
        [node("Sect", [0, 3], [node("Link", [1]), node("H1", [2])], [0, 2])],
      ),
    };
    const kept = [
      it_("a ", { mcid: 0 }),
      it_("b ", { mcid: 1 }),
      it_("Head", { mcid: 2 }),
      it_("c", { mcid: 3 }),
    ];
    expect(joinPage(page, kept, settings).map((u) => [u.role, u.text])).toEqual(
      [
        ["Sect", "a b"],
        ["H1", "Head"],
        ["Sect", "c"],
      ],
    );
  });
  it("[EXTRACT-018] a NonStruct wrapper under a P is part of the P's text, not a unit of its own role", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node(
        "Root",
        [],
        [
          node("P", [], [node("NonStruct", [0])]),
          node(
            "P",
            [],
            [
              node("NonStruct", [1]),
              node("Link", [], [node("NonStruct", [2])]),
            ],
          ),
        ],
      ),
    };
    const kept = [
      it_("Question", { mcid: 0 }),
      it_("Answer ", { mcid: 1 }),
      it_("here", { mcid: 2 }),
    ];
    expect(joinPage(page, kept, settings).map((u) => [u.role, u.text])).toEqual(
      [
        ["P", "Question"],
        ["P", "Answer here"],
      ],
    );
  });
  it("[EXTRACT-018] a NonStruct wrapper around block children stays a container", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node(
        "Root",
        [],
        [
          node(
            "NonStruct",
            [0],
            [node("H1", [1]), node("P", [], [node("NonStruct", [2])])],
          ),
        ],
      ),
    };
    const kept = [
      it_("", { mcid: 0 }),
      it_("Title", { mcid: 1 }),
      it_("Body", { mcid: 2 }),
    ];
    expect(joinPage(page, kept, settings).map((u) => [u.role, u.text])).toEqual(
      [
        ["H1", "Title"],
        ["P", "Body"],
      ],
    );
  });
  it("[EXTRACT-032] units carry the ordinal of their enclosing Sect, per page", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node(
        "Root",
        [],
        [
          node("P", [0]),
          node("Sect", [], [node("P", [1]), node("Table", [])]),
          node("Sect", [], [node("P", [2], [node("Span", [3])])]),
          node(
            "Sect",
            [],
            [node("P", [4], [node("Table", []), node("Table", [])], [1])],
          ),
        ],
      ),
    };
    const kept = [
      it_("a", { mcid: 0 }),
      it_("b", { mcid: 1 }),
      it_("c", { mcid: 2 }),
      it_("d", { mcid: 3 }),
      it_("e", { mcid: 4 }),
    ];
    expect(joinPage(page, kept, settings).map((u) => [u.text, u.sect])).toEqual(
      [
        ["a", undefined],
        ["b", 1],
        ["", 1],
        ["cd", 2],
        ["", 3],
        ["e", 3],
        ["", 3],
      ],
    );
  });
  it("[EXTRACT-009] inline Span children join without padding", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node("Root", [], [node("P", [0], [node("Span", [1])])]),
    };
    const kept = [it_("Trait ", { mcid: 0 }), it_("TOOL", { mcid: 1, x: 40 })];
    const units = joinPage(page, kept, settings);
    expect(units.map((u) => [u.role, u.text])).toEqual([["P", "Trait TOOL"]]);
    expect(units[0]?.structPath).toEqual(["Root"]);
    expect(units[0]?.bbox).toEqual([0, 100, 50, 110]);
  });
  it("[EXTRACT-009] a word-boundary MCID split keeps the leading space item", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node("Root", [], [node("P", [0, 1])]),
    };
    const kept = [
      it_("of", { mcid: 0, x: 0, w: 10 }),
      it_(" ", { mcid: 1, x: 12, w: 2 }),
      it_("Hit", { mcid: 1, x: 14, w: 10 }),
    ];
    expect(joinPage(page, kept, settings)[0]?.text).toBe("of Hit");
  });
  it("[EXTRACT-008] a leading space item stays only when the gap it stands in is wide enough", () => {
    const mk = (gap: number) => {
      const page: RawPage = {
        pdfPage: 1,
        width: 600,
        height: 800,
        items: [],
        struct: node("Root", [], [node("P", [0, 1])]),
      };
      const kept = [
        it_("a", { mcid: 0, x: 0, w: 10 }),
        it_(" ", { mcid: 1, x: 10, w: 0 }),
        it_("b", { mcid: 1, x: 10 + gap, w: 10 }),
      ];
      return joinPage(page, kept, settings)[0]?.text;
    };
    expect(mk(0)).toBe("ab");
    expect(mk(2)).toBe("a b");
  });
  describe("a space printed at the start of an MCID, between two fonts of size 10", () => {
    const joined = (gap: number, space: boolean, y = 100) => {
      const page: RawPage = {
        pdfPage: 1,
        width: 600,
        height: 800,
        items: [],
        struct: node("Root", [], [node("P", [0, 1])]),
      };
      const next = { mcid: 1, font: "Lamp-Italic" };
      const kept = [
        it_("wick", { mcid: 0, x: 0, w: 20, font: "Lamp-Bold" }),
        ...(space ? [it_(" ", { ...next, x: 20, y, w: 0 })] : []),
        it_("trim", { ...next, x: 20 + gap, y, w: 20 }),
      ];
      return joinPage(page, kept, settings)[0]?.text;
    };
    it("[EXTRACT-008] stays at a gap of 0.1 x the size", () => {
      expect(joined(1, true)).toBe("wick trim");
    });
    it("[EXTRACT-008] is dropped at a gap of 0.05 x the size", () => {
      expect(joined(0.5, true)).toBe("wicktrim");
    });
    it("[EXTRACT-008] stays at a gap of 0.05 x the size when the next word is on another line", () => {
      expect(joined(0.5, true, 88)).toBe("wick trim");
    });
    it("[EXTRACT-008] none is added inside a word whose letters change font", () => {
      expect(joined(1, false)).toBe("wicktrim");
    });
  });
  it("[EXTRACT-009] a leading space item after a hasEOL or a trailing space is dropped", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node("Root", [], [node("P", [0, 1])]),
    };
    const kept = [
      it_("end", { mcid: 0, hasEOL: true }),
      it_(" ", { mcid: 1, y: 88 }),
      it_("next", { mcid: 1, y: 88 }),
    ];
    expect(joinPage(page, kept, settings)[0]?.text).toBe("end next");
  });
  it("[EXTRACT-008] no-MCID items become units by position", () => {
    const page: RawPage = { pdfPage: 2, width: 600, height: 800, items: [] };
    const kept = [
      it_("right", { x: 400, y: 700 }),
      it_("left low", { x: 50, y: 500 }),
      it_("left top B", { x: 120, y: 700.5 }),
      it_("left top A", { x: 50, y: 700 }),
    ];
    const units = joinPage(page, kept, settings);
    expect(units.map((u) => u.text)).toEqual([
      "left top A left top B",
      "left low",
      "right",
    ]);
    expect(units.every((u) => u.noMcid === true)).toBe(true);
  });
  it("[EXTRACT-008] Table subtrees are placeholders in order", () => {
    const page: RawPage = {
      pdfPage: 1,
      width: 600,
      height: 800,
      items: [],
      struct: node(
        "Root",
        [],
        [
          node("P", [0]),
          node("Table", [], [node("TR", [], [node("TD", [1])])]),
          node("P", [2]),
        ],
      ),
    };
    const kept = [
      it_("a", { mcid: 0 }),
      it_("cell", { mcid: 1 }),
      it_("b", { mcid: 2 }),
    ];
    expect(joinPage(page, kept, settings).map((u) => [u.role, u.text])).toEqual(
      [
        ["P", "a"],
        ["Table", ""],
        ["P", "b"],
      ],
    );
  });

  it("[EXTRACT-009] fixture page 3 joins MCID runs and drop caps", async () => {
    const doc = await readPdf(writeFixture(taggedBook()));
    const page = doc.pages.find((p) => p.pdfPage === 3) as RawPage;
    const kept = page.items.filter((i) => i.artifact !== true);
    const units = mergeDropCaps(joinPage(page, kept, settings));
    const texts = units.map((u) => u.text);
    expect(texts).toContain("QUICK TINKER [one-action] FEAT 2");
    expect(texts.some((t) => t.includes("tinkered"))).toBe(true);
    const trait = units.findIndex((u) => u.role === "P" && u.text === "TOOL");
    expect(trait).toBeGreaterThanOrEqual(0);
    expect(units[trait - 1]).toMatchObject({ role: "Table", text: "" });
    expect(texts.some((t) => t.includes("well-made"))).toBe(true);
    expect(texts.some((t) => t.includes("lamp glows"))).toBe(true);
    expect(texts.some((t) => t.startsWith("The lamp"))).toBe(true);
    expect(texts.some((t) => t.includes("tink ered"))).toBe(false);
    expect(units.some((u) => u.role === "Table" && u.text === "")).toBe(true);
    expect(units.some((u) => u.noMcid === true)).toBe(false);
    const col1 = texts.findIndex((t) => t.includes("lamp glows"));
    const col2 = texts.findIndex((t) => t.includes("(see page 3)"));
    expect(col1).toBeGreaterThanOrEqual(0);
    expect(col2).toBeGreaterThan(col1);
  });
});

describe("joinPage rank lines in one paragraph", () => {
  const BOLD = "ABCDEF+Body-Bold";
  /** The units of one leaf whose items each have an MCID of their own; children sit after the MCIDs. */
  const read = (
    items: TextItem[],
    role = "P",
    children: StructNode[] = [],
    mcidAt?: number[],
  ): Unit[] =>
    joinPage(
      {
        pdfPage: 1,
        width: 600,
        height: 800,
        items: [],
        struct: node(
          "Sect",
          [],
          [
            node(
              role,
              items.map((_, m) => m),
              children,
              mcidAt ?? items.map(() => 0),
            ),
          ],
        ),
      },
      [
        ...items.map((i, mcid) => ({ ...i, mcid })),
        ...children.flatMap((c) =>
          c.mcids.map((mcid) => it_(`Note ${mcid}.`, { mcid })),
        ),
      ],
      settings,
    );
  const texts = (...items: TextItem[]): string[] =>
    read(items).map((u) => u.text);
  /** A line that opens in bold, as pdfjs gives it: an empty line end at its start, the bold word, a space and the text. */
  const line = (
    word: string,
    text: string,
    y: number,
    font = BOLD,
  ): TextItem[] => [
    it_("", { y, w: 0, h: 0, font, hasEOL: true }),
    it_(word, { y, w: 30, font }),
    it_(" ", { x: 30, y, w: 2, font }),
    it_(text, { x: 32, y, w: 100 }),
  ];

  it("[EXTRACT-049] each rank's line is a unit with its own box and the paragraph's role, path and section", () => {
    const units = read([
      ...line("Trained", "wind a clock", 100),
      ...line("Expert", "tune a kiln by ear", 88),
      it_("and by smell", { y: 76, w: 60 }),
      ...line("Master", "calm a storm glass", 64),
    ]);
    expect(
      units.map((u) => [u.text, u.bbox, u.role, u.structPath, u.sect, u.font]),
    ).toEqual(
      [
        ["Trained wind a clock", [0, 100, 132, 110]],
        ["Expert tune a kiln by ear and by smell", [0, 76, 132, 98]],
        ["Master calm a storm glass", [0, 64, 132, 74]],
      ].map((u) => [...u, "P", ["Sect"], 1, BOLD]),
    );
  });
  it("[EXTRACT-049] all five rank words start a unit, with spaces around the word allowed", () => {
    expect(
      texts(
        ...line("Untrained", "a bun", 100),
        ...line("Trained", "a loaf", 88),
        ...line("Expert ", "a cake", 76),
        ...line(" Master", "a tower", 64),
        ...line("Legendary", "a castle", 52),
      ),
    ).toEqual([
      "Untrained a bun",
      "Trained a loaf",
      "Expert a cake",
      "Master a tower",
      "Legendary a castle",
    ]);
  });
  it("[EXTRACT-049] a line starts more than 2 pt below or above the last visible item, at any x", () => {
    const at = (y: number, x = 200): string[] =>
      texts(
        ...line("Expert", "a cake", 100),
        it_(" ", { y, w: 2 }),
        it_("Master", { x, y, font: BOLD }),
        it_(" a tower", { x: x + 10, y }),
      );
    expect(at(98)).toEqual(["Expert a cake Master a tower"]);
    expect(at(97.9)).toEqual(["Expert a cake", "Master a tower"]);
    expect(at(700)).toEqual(["Expert a cake", "Master a tower"]);
    expect(at(88, 0)).toEqual(["Expert a cake", "Master a tower"]);
  });
  it("[EXTRACT-049] a bold rank word in the middle of a wrapped line starts no unit", () => {
    expect(
      texts(
        ...line("Expert", "a cake", 100),
        it_("as good as a ", { y: 88, w: 60 }),
        it_("Master", { x: 60, y: 88, font: BOLD }),
        it_(" would bake", { x: 70, y: 88 }),
      ),
    ).toEqual(["Expert a cake as good as a Master would bake"]);
  });
  it("[EXTRACT-049] a rank word that is not bold starts no unit", () => {
    expect(
      texts(
        ...line("Expert", "a cake", 100),
        ...line("Master", "a tower", 88, "ABCDEF+Body"),
      ),
    ).toEqual(["Expert a cake Master a tower"]);
  });
  it("[EXTRACT-049] a paragraph that does not open with a bold rank word is not split", () => {
    const master = line("Master", "a tower", 88);
    expect(texts(...line("Samples", "a cake", 100), ...master)).toEqual([
      "Samples a cake Master a tower",
    ]);
    expect(
      texts(...line("Expert", "a cake", 100, "ABCDEF+Body"), ...master),
    ).toEqual(["Expert a cake Master a tower"]);
  });
  it("[EXTRACT-049] a bold line start that is not exactly a rank word starts no unit", () => {
    for (const word of ["Special", "Mastery", "Grand Master", "master"])
      expect(
        texts(...line("Expert", "a cake", 100), ...line(word, "a tower", 88)),
      ).toEqual([`Expert a cake ${word} a tower`]);
  });
  it("[EXTRACT-049] a leaf of another role is not split", () => {
    expect(
      read(
        [...line("Expert", "a cake", 100), ...line("Master", "a tower", 88)],
        "LI",
      ).map((u) => u.text),
    ).toEqual(["Expert a cake Master a tower"]);
  });
  it("[EXTRACT-049] leading blocks are read before all the units, other nested blocks after them", () => {
    const items = [
      ...line("Expert", "a cake", 100),
      ...line("Master", "a tower", 88),
    ];
    // The first block comes before the paragraph's text, the second between its two lines.
    expect(
      read(
        items,
        "P",
        [node("Div", [98]), node("Div", [99])],
        [1, 1, 1, 1, 2, 2, 2, 2],
      ).map((u) => u.text),
    ).toEqual(["Note 98.", "Expert a cake", "Master a tower", "Note 99."]);
  });
});

describe("joinPage loose lines", () => {
  const loose = (...lines: Array<[string, Partial<TextItem>]>): TextItem[] =>
    lines.map(([str, o]) => it_(str, { hasEOL: true, ...o }));
  const page: RawPage = { pdfPage: 1, width: 600, height: 800, items: [] };
  const texts = (kept: TextItem[], joinLoose: boolean): string[] =>
    joinPage(page, kept, settings, { joinLoose }).map((u) => u.text);

  it("[EXTRACT-008] untitled lines of one column, font and size at a tight pitch join into one paragraph", () => {
    const kept = loose(
      ["a lamp", { y: 100 }],
      ["glows on", { y: 88 }],
      ["a shelf", { y: 76 }],
    );
    expect(texts(kept, true)).toEqual(["a lamp glows on a shelf"]);
  });
  it("[EXTRACT-008] a line-end hyphen joins with no space", () => {
    expect(
      texts(loose(["well-", { y: 100 }], ["lit", { y: 88 }]), true),
    ).toEqual(["well-lit"]);
  });
  it("[EXTRACT-008] a font change splits the paragraph", () => {
    expect(
      texts(
        loose(["Glow", { y: 100, font: "Bold" }], ["text", { y: 88 }]),
        true,
      ),
    ).toEqual(["Glow", "text"]);
  });
  describe("a style variant of the paragraph's face", () => {
    const body = { font: "LampSerif" };
    const two = (
      first: Partial<TextItem>,
      text1: string,
      second: Partial<TextItem>,
      text2 = "Lamp Manual",
    ): string[] =>
      texts(
        loose([text1, { y: 100, ...first }], [text2, { y: 88, ...second }]),
        true,
      );

    it("[EXTRACT-008] an italic variant continues the paragraph unless the line before ends a sentence", () => {
      expect(
        two(
          body,
          "A lamp is listed in",
          { font: "ABCDEF+LampSerif-Italic" },
          "Lamp Manual.",
        ),
      ).toEqual(["A lamp is listed in Lamp Manual."]);
    });
    it("[EXTRACT-008] a variant line between two lines of the body face joins both", () => {
      const lines = loose(
        ["Read the", { y: 100, ...body }],
        ["Lamp Manual", { y: 88, font: "ABCDEF+LampSerif-Italic" }],
        ["for more.", { y: 76, ...body }],
      );
      expect(texts(lines, true)).toEqual(["Read the Lamp Manual for more."]);
    });
    it.each(["Bold", "Italic", "Oblique", "BoldItalic", "BoldOblique"])(
      "[EXTRACT-008] a %s variant joins",
      (style) => {
        expect(
          two(body, "A lamp glows in", { font: `LampSerif-${style}` }),
        ).toEqual(["A lamp glows in Lamp Manual"]);
      },
    );
    it("[EXTRACT-008] a comma before the style joins as a hyphen does", () => {
      expect(
        two(body, "A lamp glows in", { font: "LampSerif,Italic" }),
      ).toEqual(["A lamp glows in Lamp Manual"]);
    });
    it("[EXTRACT-008] the style suffix is matched case-insensitively", () => {
      expect(
        two(body, "A lamp glows in", { font: "LampSerif-ITALIC" }),
      ).toEqual(["A lamp glows in Lamp Manual"]);
      expect(
        two(body, "A lamp glows in", { font: "LampSerif-boldoblique" }),
      ).toEqual(["A lamp glows in Lamp Manual"]);
    });
    it("[EXTRACT-008] a subset prefix of six capitals on either line is ignored", () => {
      expect(
        two({ font: "ABCDEF+LampSerif" }, "A lamp glows in", {
          font: "LampSerif-Bold",
        }),
      ).toEqual(["A lamp glows in Lamp Manual"]);
      expect(
        two({ font: "ABCDEF+LampSerif" }, "A lamp glows in", {
          font: "UVWXYZ+LampSerif-Bold",
        }),
      ).toEqual(["A lamp glows in Lamp Manual"]);
    });
    it("[EXTRACT-008] a prefix of other than six capitals is part of the family name", () => {
      expect(
        two(body, "A lamp glows in", { font: "ABCDE+LampSerif-Italic" }),
      ).toEqual(["A lamp glows in", "Lamp Manual"]);
      expect(
        two(body, "A lamp glows in", { font: "abcdef+LampSerif-Italic" }),
      ).toEqual(["A lamp glows in", "Lamp Manual"]);
    });
    it("[EXTRACT-008] a variant of another family does not join", () => {
      expect(two(body, "A lamp glows in", { font: "LampSans-Italic" })).toEqual(
        ["A lamp glows in", "Lamp Manual"],
      );
    });
    it.each(["Semibold", "SemiboldItalic", "SemiboldIt", "It", "BoldIt"])(
      "[EXTRACT-008] a %s variant joins",
      (style) => {
        expect(
          two(body, "A lamp glows in", { font: `LampSerif-${style}` }),
        ).toEqual(["A lamp glows in Lamp Manual"]);
      },
    );
    it.each(["Regular", "Roman"])(
      "[EXTRACT-008] a body face named %s joins its variants",
      (plain) => {
        expect(
          two({ font: `LampSerif-${plain}` }, "A lamp glows in", {
            font: "LampSerif-It",
          }),
        ).toEqual(["A lamp glows in Lamp Manual"]);
        expect(
          two({ font: `ABCDEF+LampSerif-${plain}` }, "A lamp glows in", {
            font: "LampSerif",
          }),
        ).toEqual(["A lamp glows in Lamp Manual"]);
      },
    );
    it("[EXTRACT-008] a style that is not in the list does not join", () => {
      expect(
        two(body, "A lamp glows in", { font: "LampSerif-Condensed" }),
      ).toEqual(["A lamp glows in", "Lamp Manual"]);
      expect(two(body, "A lamp glows in", { font: "LampSerifIt" })).toEqual([
        "A lamp glows in",
        "Lamp Manual",
      ]);
    });
    it.each(["Bold", "Semibold", "BoldIt"])(
      "[EXTRACT-008] a paragraph's first line set wholly in a %s variant stays apart from a line of another style",
      (style) => {
        expect(
          two(
            { font: `LampSerif-${style}` },
            "Lamp Care",
            body,
            "A lamp glows in",
          ),
        ).toEqual(["Lamp Care", "A lamp glows in"]);
      },
    );
    it("[EXTRACT-008] a heading wrapped over two bold lines stays apart from a line of another style", () => {
      const lines = loose(
        ["Lamp Care and", { y: 100, font: "LampSerif-Bold" }],
        ["Upkeep", { y: 88, font: "LampSerif-Bold" }],
        ["A lamp glows in", { y: 76, ...body }],
      );
      expect(texts(lines, true)).toEqual([
        "Lamp Care and Upkeep",
        "A lamp glows in",
      ]);
    });
    it("[EXTRACT-008] a comma before a bold style and a SemiboldOblique style are variants", () => {
      expect(two(body, "A lamp glows in", { font: "LampSerif,Bold" })).toEqual([
        "A lamp glows in Lamp Manual",
      ]);
      expect(
        two(body, "A lamp glows in", { font: "LampSerif-SemiboldOblique" }),
      ).toEqual(["A lamp glows in Lamp Manual"]);
    });
    it("[EXTRACT-008] a bold line joins a bold line, and a bold line inside a paragraph joins the line after it", () => {
      expect(
        two(
          { font: "LampSerif-Bold" },
          "Lamp Care and",
          { font: "LampSerif-Bold" },
          "Upkeep",
        ),
      ).toEqual(["Lamp Care and Upkeep"]);
      const lines = loose(
        ["Read the", { y: 100, ...body }],
        ["Lamp Manual", { y: 88, font: "LampSerif-Bold" }],
        ["for more.", { y: 76, ...body }],
      );
      expect(texts(lines, true)).toEqual(["Read the Lamp Manual for more."]);
    });
    it("[EXTRACT-008] a first line that only starts bold joins the line after it", () => {
      const lines = loose(
        ["Lamp Care", { y: 100, x: 10, hasEOL: false, font: "LampSerif-Bold" }],
        [" A lamp glows in", { y: 100, x: 80, ...body }],
        ["the dark.", { y: 88, ...body }],
      );
      expect(texts(lines, true)).toEqual([
        "Lamp Care A lamp glows in the dark.",
      ]);
    });
    it("[EXTRACT-008] a variant in another size does not join", () => {
      expect(
        two(body, "A lamp glows in", {
          y: 86,
          size: 12,
          font: "ABCDEF+LampSerif-Italic",
        }),
      ).toEqual(["A lamp glows in", "Lamp Manual"]);
    });
    it.each([".", "!", "?", ":", ".\u201d", ".)", '!"', ".]", ".\u2019", ".'"])(
      "[EXTRACT-008] a line ending %j ends a sentence, so a variant starts a paragraph",
      (end) => {
        expect(
          two(body, `A lamp glows${end}`, { font: "LampSerif-Italic" }),
        ).toEqual([`A lamp glows${end}`, "Lamp Manual"]);
      },
    );
    it.each([",", ";", ")", "\u201d"])(
      "[EXTRACT-008] a line ending %j alone does not end a sentence",
      (end) => {
        expect(
          two(body, `A lamp glows${end}`, { font: "LampSerif-Italic" }),
        ).toEqual([`A lamp glows${end} Lamp Manual`]);
      },
    );
    it("[EXTRACT-008] trailing space after the stop does not hide the sentence end", () => {
      expect(
        two(body, "A lamp glows. ", { font: "LampSerif-Italic" }),
      ).toHaveLength(2);
    });
  });
  it("[EXTRACT-008] a size change splits the paragraph", () => {
    expect(
      texts(loose(["Glow", { y: 100, size: 12 }], ["text", { y: 86 }]), true),
    ).toEqual(["Glow", "text"]);
  });
  it("[EXTRACT-008] a pitch over 1.5 x the size splits the paragraph", () => {
    expect(texts(loose(["one", { y: 100 }], ["two", { y: 85 }]), true)).toEqual(
      ["one two"],
    );
    expect(
      texts(loose(["one", { y: 100 }], ["two", { y: 84.9 }]), true),
    ).toEqual(["one", "two"]);
  });
  it("[EXTRACT-008] a column change splits the paragraph", () => {
    const kept = loose(
      ["left", { y: 100, x: 0 }],
      ["right", { y: 88, x: 400 }],
    );
    expect(texts(kept, true).sort()).toEqual(["left", "right"]);
  });
  it("[EXTRACT-008] with the option off every line is its own unit", () => {
    expect(texts(loose(["a", { y: 100 }], ["b", { y: 88 }]), false)).toEqual([
      "a",
      "b",
    ]);
  });
  it("[EXTRACT-008] the option defaults to off", () => {
    expect(
      joinPage(page, loose(["a", { y: 100 }], ["b", { y: 88 }]), settings).map(
        (u) => u.text,
      ),
    ).toEqual(["a", "b"]);
  });
  it("[EXTRACT-008] a joined paragraph's box is the union of its lines", () => {
    const u = joinPage(
      page,
      loose(["a", { y: 100, x: 0, w: 10 }], ["b", { y: 88, x: 5, w: 30 }]),
      settings,
      { joinLoose: true },
    )[0];
    expect(u?.bbox[0]).toBe(0);
    expect(u?.bbox[2]).toBe(35);
  });
});
