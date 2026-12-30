// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { fillPlaceholders, locate, pageNames } from "../../aon-check/locate.ts";
import type {
  BookItem,
  Heading,
  PageModel,
  PageUrl,
  Segment,
} from "../../aon-check/types.ts";

vi.mock("../../aon-check/normalize.ts", () => ({
  normalizeLabel: (text: string): string =>
    text.replaceAll("’", "'").replaceAll(/\s+/g, " ").trim().toLowerCase(),
}));

const pageUrl = (key: string): PageUrl => ({
  href: `https://2e.aonsrd.com/${key}`,
  key,
});
const head = (
  name: string,
  depth: number,
  parts: Partial<Heading> = {},
): Segment => ({
  kind: "heading",
  text: name,
  heading: { name, actions: "", depth, ...parts },
});
const text = (words: string): Segment => ({ kind: "paragraph", text: words });
const slot = (key: string): Segment => ({
  kind: "placeholder",
  text: key,
  action: pageUrl(key),
});
const model = (
  segments: Segment[],
  key = "widgets/1-blue-widget",
): PageModel => ({ url: pageUrl(key), segments, clarifications: [] });
const item = (name: string, parts: Partial<BookItem> = {}): BookItem => ({
  id: "zed/blue",
  book: "zed",
  bookTitle: "Zed Tome",
  name,
  actions: "",
  blocks: [],
  children: [],
  byBlock: false,
  ...parts,
});
const textsOf = (segments: Segment[] | undefined): string[] | undefined =>
  segments?.map((segment) => segment.text);

describe("[AON-005] locate", () => {
  it("finds a name without regard to case and quotes", () => {
    const page = model([head("Zed’s Cup", 1), text("Tea.")]);
    const [part, ...more] = locate(page, item("ZED'S CUP"));
    expect(more).toEqual([]);
    expect(textsOf(part?.segments)).toEqual(["Zed’s Cup", "Tea."]);
    expect(part?.heading.name).toBe("Zed’s Cup");
    expect(part?.notes).toEqual([]);
  });

  it("returns nothing when no heading has the name", () => {
    const page = model([head("Red Cup", 1), text("Blue Cup")]);
    expect(locate(page, item("Blue Cup"))).toEqual([]);
    expect(locate(page, item("Red"))).toEqual([]);
    expect(locate(page, item("Red Cup"), "Blue Cup")).toEqual([]);
    expect(locate(model([text("Tea.")]), item("Tea."))).toEqual([]);
  });

  it("gives every heading that has the 'as' name the item's name, in copies", () => {
    const page = model([
      head("Red Cup", 1),
      text("Tea."),
      head("Red Cup", 2, { type: "Item", level: "3", rest: "(odd)" }),
      head("Red Cup (Elite)", 3),
      { ...head("RED CUP (Tactical)", 3), grade: "Tactical" },
      { ...head("Tea Cup (Tactical)", 3), grade: "Tactical" },
    ]);
    const before = structuredClone(page);
    const parts = locate(page, item("Blue Cup"), "red cup");
    expect(parts).toHaveLength(2);
    expect(parts[0]?.segments.map((segment) => segment.heading?.name)).toEqual([
      "Blue Cup",
      undefined,
      "Blue Cup",
      "Red Cup (Elite)",
      "Blue Cup (Tactical)",
      "Tea Cup (Tactical)",
    ]);
    expect(textsOf(parts[0]?.segments)?.[0]).toBe("Red Cup");
    expect(parts[1]?.heading).toEqual({
      name: "Blue Cup",
      actions: "",
      depth: 2,
      type: "Item",
      level: "3",
      rest: "(odd)",
    });
    expect(parts[1]?.segments[0]?.heading).toEqual(parts[1]?.heading);
    for (const { notes } of parts) {
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain("Blue Cup");
      expect(notes[0]).toContain("Red Cup");
    }
    expect(page).toEqual(before);
  });

  it.each([
    ["Red Cup", "Blue Cup"],
    ["Blue Cup", "Red Cup"],
  ])(
    "with 'as', also returns a part for a heading with the item's own name: %s, %s",
    (first, second) => {
      const page = model([
        head(first, 1),
        text(`${first}: tea.`),
        head(second, 1),
        text(`${second}: tea.`),
      ]);
      const parts = locate(page, item("Blue Cup"), "RED CUP");
      expect(parts.map(({ segments }) => textsOf(segments))).toEqual([
        [first, `${first}: tea.`],
        [second, `${second}: tea.`],
      ]);
      expect(parts.map(({ heading }) => heading.name)).toEqual([
        "Blue Cup",
        "Blue Cup",
      ]);
      const own = first === "Blue Cup" ? 0 : 1;
      expect(parts[own]?.notes).toEqual([
        '"Red Cup" on the page has the name given in `as`',
      ]);
      expect(parts[1 - own]?.notes).toEqual([
        'the page names "Blue Cup" "Red Cup"',
      ]);
    },
  );

  it("with 'as', returns nothing when only the item's own name is on the page", () => {
    const page = model([head("Blue Cup", 1), text("Tea.")]);
    expect(locate(page, item("Blue Cup"), "Red Cup")).toEqual([]);
    expect(locate(page, item("Blue Cup"), " ")).toEqual([]);
  });

  it("with 'as', takes no heading without a name for an item without one", () => {
    const page = model([head("Red Cup", 1), head("", 1)]);
    expect(locate(page, item(""), "Red Cup")).toHaveLength(1);
  });

  it("ignores 'Background' after a background's name, on either side only", () => {
    const page = (name: string, key = "backgrounds/1-napper"): PageModel =>
      model([head(name, 1)], key);
    expect(locate(page("Napper"), item("NAPPER BACKGROUND"))).toHaveLength(1);
    expect(locate(page("Napper Background"), item("Napper"))).toHaveLength(1);
    expect(
      locate(
        page("Napper Background", "rules/1-napper"),
        item("Napper", { entryType: "BACKGROUND" }),
      ),
    ).toHaveLength(1);
    expect(
      locate(page("Napper Background", "rules/1-napper"), item("Napper")),
    ).toEqual([]);
    expect(locate(page("Background"), item(""))).toEqual([]);
  });

  it("returns a part for each heading with the name, whatever its level, type or action", () => {
    const parts = locate(
      model([
        head("Zed", 1, { type: "Feat", level: "9", actions: "reaction" }),
        text("Lore."),
        head("Zed", 2, { type: "Creature", level: "2" }),
        text("Tea."),
      ]),
      item("Zed", { entryType: "SPELL", level: "1" }),
    );
    expect(parts.map(({ segments }) => segments.length)).toEqual([4, 2]);
    expect(parts.map(({ heading }) => heading.type)).toEqual([
      "Feat",
      "Creature",
    ]);
  });

  it("ends the part at a heading of the same or a higher level", () => {
    const page = model([
      head("Top", 1),
      head("Zed", 3),
      head("Sub", 4),
      text("Tea."),
      head("Next", 3),
      text("Red."),
    ]);
    expect(textsOf(locate(page, item("Zed"))[0]?.segments)).toEqual([
      "Zed",
      "Sub",
      "Tea.",
    ]);
    const higher = model([head("Zed", 3), head("Up", 2), text("Red.")]);
    expect(textsOf(locate(higher, item("Zed"))[0]?.segments)).toEqual(["Zed"]);
  });

  it.each(["zed/blue", "zed/blue@p4"])(
    "leaves the child entries out of the part of %s and notes each",
    (id) => {
      const page = model([
        head("Zed", 1),
        head("Own Part", 2),
        head("Kid One", 2),
        text("Tea."),
        head("KID TWO", 2),
        head("Next", 1),
        head("Kid Three", 2),
      ]);
      const children = ["Kid One", "Kid Two", "Kid Three"].map((name) => ({
        id: `zed/blue/${name}`,
        name,
      }));
      const [part] = locate(page, item("Zed", { id, children }));
      expect(textsOf(part?.segments)).toEqual(["Zed", "Own Part"]);
      expect(part?.notes).toHaveLength(2);
      expect(part?.notes[0]).toContain("Kid One");
      expect(part?.notes[1]).toContain("Kid Two");
    },
  );

  const kids = ["Kid One", "Kid Two"].map((name) => ({
    id: `zed/blue/${name}`,
    name,
  }));

  it.each([2, 3])(
    "ends a child entry of level 3 at the next heading of level %d",
    (depth) => {
      const page = model([
        head("Zed", 1),
        head("Kid One", 3),
        text("Tea."),
        head("Kid Part", 4),
        slot("actions/7-in"),
        head("After", depth),
        text("Red."),
        slot("actions/8-hum"),
        head("Kid Two", 3),
        text("Hum."),
        head("Last", 3),
        text("Blue."),
      ]);
      const [part] = locate(page, item("Zed", { children: kids }));
      expect(textsOf(part?.segments)).toEqual([
        "Zed",
        "After",
        "Red.",
        "actions/8-hum",
        "Last",
        "Blue.",
      ]);
      expect(part?.notes).toHaveLength(2);
    },
  );

  it("leaves out a child entry inside another one to the end of the outer one", () => {
    const page = model([
      head("Zed", 1),
      head("Kid One", 2),
      head("Kid Two", 3),
      text("Tea."),
      head("Kid Part", 3),
      text("Red."),
      head("After", 2),
    ]);
    const [part] = locate(page, item("Zed", { children: kids }));
    expect(textsOf(part?.segments)).toEqual(["Zed", "After"]);
    expect(part?.notes).toHaveLength(2);
  });
});

it("[AON-005] pageNames lists each name on the page once", () => {
  expect(
    pageNames(
      model([head("Zed", 1), text("Tea."), head("Zed", 2), head("Hum", 2)]),
    ),
  ).toEqual(["Zed", "Hum"]);
});

describe("[AON-005] fillPlaceholders", () => {
  const nap = model(
    [head("Red Nap", 1), text("You nap."), head("After", 2)],
    "actions/7-red-nap",
  );

  it("puts a page's segments in the place of its placeholder, below the heading there", () => {
    const segments = [head("Zed", 2), slot("actions/7-red-nap"), text("Tea.")];
    const filled = fillPlaceholders(segments, [nap], []);
    expect(textsOf(filled.segments)).toEqual([
      "Zed",
      "Red Nap",
      "You nap.",
      "After",
      "Tea.",
    ]);
    expect(filled.segments.map(({ heading }) => heading?.depth)).toEqual([
      2,
      3,
      undefined,
      4,
      undefined,
    ]);
    expect(filled.unused).toEqual([]);
    expect(filled.notes).toEqual([]);
    expect(nap.segments[0]?.heading?.depth).toBe(1);
  });

  it("lists a page that no placeholder names as unused, and keeps an unfilled placeholder", () => {
    const segments = [slot("actions/8-hum"), text("Tea.")];
    expect(fillPlaceholders(segments, [nap], [])).toEqual({
      segments,
      notes: [],
      unused: [nap.url],
    });
  });

  it("makes an action that is its own entry a note", () => {
    const children = [{ id: "zed/blue/nap", name: "RED NAP" }];
    for (const pages of [[], [nap]]) {
      const filled = fillPlaceholders(
        [slot("actions/7-red-nap"), slot("actions/8-red")],
        pages,
        children,
      );
      expect(textsOf(filled.segments)).toEqual(["actions/8-red"]);
      expect(filled.notes).toHaveLength(1);
      expect(filled.notes[0]).toContain("RED NAP");
      expect(filled.unused).toEqual([]);
    }
  });

  it("fills a placeholder on a filled page, but never a page inside itself", () => {
    const outer = model([slot("actions/7-in")], "actions/6-out");
    const inner = model([text("In."), slot("actions/6-out")], "actions/7-in");
    const filled = fillPlaceholders(
      [slot("actions/6-out")],
      [outer, inner],
      [],
    );
    expect(textsOf(filled.segments)).toEqual(["In.", "actions/6-out"]);
    expect(filled.unused).toEqual([]);
  });

  it("marks each page's segments, and a new stretch where a page's text begins or ends", () => {
    const outer = model(
      [head("Out", 1), slot("actions/7-in"), text("Out.")],
      "actions/6-out",
    );
    const inner = model([text("In.")], "actions/7-in");
    const { segments } = fillPlaceholders(
      [text("Tea."), slot("actions/6-out"), text("Red."), text("Blue.")],
      [outer, inner],
      [],
    );
    expect(
      segments.map((s) => [s.text, s.page?.url.key, s.page?.outer?.url.key]),
    ).toEqual([
      ["Tea.", undefined, undefined],
      ["Out", "actions/6-out", undefined],
      ["In.", "actions/7-in", "actions/6-out"],
      ["Out.", "actions/6-out", undefined],
      ["Red.", undefined, undefined],
      ["Blue.", undefined, undefined],
    ]);
    const [tea, out, within, after, red, blue] = segments.map((s) => s.stretch);
    expect(tea).toBeUndefined();
    expect(new Set([tea, out, within, after, red]).size).toBe(5);
    expect(blue).toBe(red);
  });
});
