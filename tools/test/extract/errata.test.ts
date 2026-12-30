// SPDX-License-Identifier: Apache-2.0
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HEADER_COMMENT } from "../../extract/config.ts";
import {
  linkErrata,
  linkItems,
  pageRefs,
  readErrataLinks,
} from "../../extract/errata.ts";
import type {
  Block,
  BookEntry,
  ErrataLink,
  ErrataLinkEntry,
  Manifest,
  ManifestSource,
  PageMap,
} from "../../extract/types.ts";
import { block } from "./helpers-corpus.ts";

const BOOK: BookEntry = {
  sha256: "0".repeat(64),
  id: "tb",
  title: "Test Book",
  kind: "core",
  profile: "tagged",
};
const MAP: PageMap = {
  printed: [null, null, "1", "2", "3"],
  source: "labels",
  mismatches: [],
};

function head(name: string, pdfPage: number, over: Partial<Block> = {}): Block {
  return block({
    id: `tb/${name.toLowerCase().split(" ").join("-")}#heading-1`,
    entry: `tb/${name.toLowerCase().split(" ").join("-")}`,
    kind: "heading",
    headings: ["Chapter", name],
    pdfPage,
    ...over,
  });
}
function item(
  text: string,
  id = "er/x#errata-item-1",
  kind: Block["kind"] = "errata-item",
): Block {
  return block({
    id,
    entry: "er/x",
    kind,
    book: "Errata",
    headings: ["Errata"],
    text,
    pdfPage: 1,
  });
}
function targets(
  blocks: Block[],
  map: PageMap = MAP,
): Map<string, { entry: BookEntry; blocks: Block[]; pageMap: PageMap }> {
  return new Map([["tb", { entry: BOOK, blocks, pageMap: map }]]);
}

describe("pageRefs", () => {
  it("[EXTRACT-023] every page reference, in order, ranges with either dash", () => {
    expect(
      pageRefs("Change (page 12) text on pages 14-16, see page 40"),
    ).toEqual([
      { from: 12, to: 12 },
      { from: 14, to: 16 },
      { from: 40, to: 40 },
    ]);
    expect(pageRefs("Replace on pages 12–14 the line")).toEqual([
      { from: 12, to: 14 },
    ]);
    expect(pageRefs("no reference")).toEqual([]);
  });
});

describe("linkItems", () => {
  it("[EXTRACT-023] links to an entry on the converted PDF page", () => {
    const entry = block({
      id: "tb/glowmoth#creature-1",
      entry: "tb/glowmoth",
      kind: "rules",
      headings: ["Bestiary", "Glowmoth"],
      pdfPage: 4,
    });
    const other = block({
      id: "tb/lampfly#creature-1",
      entry: "tb/lampfly",
      kind: "rules",
      headings: ["Bestiary", "Lampfly"],
      pdfPage: 5,
    });
    const r = linkItems(
      [item("(page 2) The Glowmoth and Lampfly gain a bonus.")],
      targets([entry, other]),
      ["tb"],
    );
    expect(r.links).toEqual([
      {
        errata: "er/x#errata-item-1",
        target: "tb/glowmoth#creature-1",
        primary: true,
        fuzzy: false,
      },
    ]);
    expect(r.unlinked).toEqual([]);
  });

  it("[EXTRACT-023] links to a section heading and to a class feature with its level stripped", () => {
    const section = head("Lantern Rules", 3);
    const feature = block({
      id: "tb/silver-tongue#heading-1",
      entry: "tb/silver-tongue",
      kind: "heading",
      headings: ["Class", "Silver Tongue 19th"],
      pdfPage: 3,
    });
    const a = linkItems(
      [item("(page 1) Lantern Rules now apply.")],
      targets([section, feature]),
      ["tb"],
    );
    expect(a.links.map((l) => l.target)).toEqual([section.id]);
    const b = linkItems(
      [item("(page 1) The silver tongue feature changes.")],
      targets([section, feature]),
      ["tb"],
    );
    expect(b.links.map((l) => l.target)).toEqual([feature.id]);
  });

  it("[EXTRACT-023] earliest-named match is primary", () => {
    const a = head("Glowmoth", 3);
    const b = head("Lampfly", 3);
    const r = linkItems(
      [item("(page 1) Lampfly is fixed; Glowmoth too.")],
      targets([a, b]),
      ["tb"],
    );
    expect(r.links).toEqual([
      {
        errata: "er/x#errata-item-1",
        target: b.id,
        primary: true,
        fuzzy: false,
      },
      {
        errata: "er/x#errata-item-1",
        target: a.id,
        primary: false,
        fuzzy: false,
      },
    ]);
  });

  it("[EXTRACT-023] fuzzy one-edit match on a 6+ letter name is flagged", () => {
    const r = linkItems(
      [item("(page 1) The Glowmoht is wrong.")],
      targets([head("Glowmoth", 3)]),
      ["tb"],
    );
    expect(r.links).toEqual([
      {
        errata: "er/x#errata-item-1",
        target: "tb/glowmoth#heading-1",
        primary: true,
        fuzzy: true,
      },
    ]);
  });

  it("[EXTRACT-023] 5-letter names never fuzzy-match", () => {
    const r = linkItems(
      [item("(page 1) The Glwom is wrong.")],
      targets([head("Glowm", 3)]),
      ["tb"],
    );
    expect(r.links).toEqual([]);
    expect(r.unlinked).toEqual(["er/x#errata-item-1"]);
  });

  it("[EXTRACT-023] no match goes to unlinked", () => {
    const r = linkItems(
      [
        item("(page 1) Nothing here."),
        item("(page 9) Glowmoth on a missing page.", "er/x#errata-item-2"),
      ],
      targets([head("Glowmoth", 3)]),
      ["tb"],
    );
    expect(r.links).toEqual([]);
    expect(r.unlinked).toEqual(["er/x#errata-item-1", "er/x#errata-item-2"]);
  });

  it("[EXTRACT-023] normalises case, curly quotes and whitespace", () => {
    const b = head("Wick’s Lamp", 3);
    const r = linkItems(
      [item("(page 1) the   WICK's   lamp is fine")],
      targets([b]),
      ["tb"],
    );
    expect(r.links.map((l) => l.target)).toEqual([b.id]);
  });

  it("[EXTRACT-023] FAQ links by name across books", () => {
    const far = head("Glowmoth", 4, { entryType: "CREATURE" });
    const r = linkItems(
      [
        item(
          "Does the Glowmoth count as a lamp? See page 99.",
          "faq/q#faq-item-1",
          "faq-item",
        ),
      ],
      targets([far]),
      ["tb"],
    );
    expect(r.links.map((l) => l.target)).toEqual([far.id]);
    const short = linkItems(
      [item("Does the Ant bite?", "faq/q#faq-item-2", "faq-item")],
      targets([head("Ant", 4, { entryType: "CREATURE" })]),
      ["tb"],
    );
    expect(short.unlinked).toEqual(["faq/q#faq-item-2"]);
    const fuzzy = linkItems(
      [item("Does the Glowmoht bite?", "faq/q#faq-item-3", "faq-item")],
      targets([far]),
      ["tb"],
    );
    expect(fuzzy.unlinked).toEqual(["faq/q#faq-item-3"]);
  });

  it("[EXTRACT-023] a FAQ item is read with the question that heads it, and with no heading above that", () => {
    const moth = head("Glowmoth", 4, { entryType: "CREATURE" });
    const lamp = head("Lantern Golem", 4, { entryType: "CREATURE" });
    const faq = {
      ...item("Yes, it does.", "faq/q#faq-item-1", "faq-item"),
      headings: ["Lantern Golem", "Does the Glowmoth count as a lamp?"],
    };
    const r = linkItems([faq], targets([moth, lamp]), ["tb"]);
    expect(r.links.map((l) => [l.target, l.primary])).toEqual([
      [moth.id, true],
    ]);
    const erratum = {
      ...item("Yes, it does."),
      headings: ["Glowmoth"],
    };
    expect(
      linkItems([erratum], targets([moth]), ["tb"], true).unlinked,
    ).toEqual([erratum.id]);
  });

  it("[EXTRACT-023] name-only mode links entries, not section headings", () => {
    const section = head("Lantern Rules", 4);
    const entry = head("Glowmoth", 4, { entryType: "CREATURE" });
    const r = linkItems(
      [
        item(
          "Do Lantern Rules cover the Glowmoth?",
          "faq/q#faq-item-1",
          "faq-item",
        ),
      ],
      targets([section, entry]),
      ["tb"],
    );
    expect(r.links.map((l) => l.target)).toEqual([entry.id]);
  });

  it("[EXTRACT-023] fuzzy match needs the name's words consecutive", () => {
    const b = head("Silver Lantern", 3);
    expect(
      linkItems(
        [item("(page 1) The silver is near a lantern.")],
        targets([b]),
        ["tb"],
      ).unlinked,
    ).toEqual(["er/x#errata-item-1"]);
    const r = linkItems(
      [item("(page 1) The sliver lantern gleams.")],
      targets([b]),
      ["tb"],
    );
    expect(r.links).toEqual([
      {
        errata: "er/x#errata-item-1",
        target: b.id,
        primary: true,
        fuzzy: true,
      },
    ]);
  });

  it("[EXTRACT-023] an unregistered errata source links by name only, ignoring its page refs", () => {
    const far = head("Glowmoth", 4, { entryType: "CREATURE" });
    const r = linkItems(
      [item("(page 1) Glowmoth fix.")],
      targets([far]),
      ["tb"],
      true,
    );
    expect(r.links.map((l) => l.target)).toEqual([far.id]);
  });

  /** The links of one errata item, as `target`, `target F` or `target row`. */
  function linksOf(text: string, blocks: Block[]): string[] {
    return linkItems([item(text)], targets(blocks), ["tb"]).links.map((l) =>
      [l.target, ...(l.fuzzy ? ["F"] : []), l.row ?? ""].join(" ").trim(),
    );
  }
  function table(pdfPage: number, cells: string[][], over = {}): Block {
    return block({
      id: `tb/gear#table-${pdfPage}`,
      entry: "tb/gear",
      kind: "table",
      headings: ["Chapter", "Gear"],
      cells,
      pdfPage,
      ...over,
    });
  }
  function paragraph(text: string, n: number, pdfPage = 3): Block {
    return block({
      id: `tb/lamp-traits#rules-${n}`,
      entry: "tb/lamp-traits",
      kind: "rules",
      headings: ["Chapter", "Lamp Traits"],
      text,
      pdfPage,
    });
  }

  it("[EXTRACT-023] an entry counts on every page it covers, and the link goes to its heading", () => {
    const moth = head("Glowmoth", 3);
    const later = block({
      id: "tb/glowmoth#rules-1",
      entry: "tb/glowmoth",
      kind: "rules",
      headings: ["Chapter", "Glowmoth"],
      text: "It glows.",
      pdfPage: 4,
    });
    expect(linksOf("(page 2) Glowmoth fix.", [moth, later])).toEqual([moth.id]);
    expect(
      linksOf("(page 2) Glowmoth fix.", [moth, { ...later, pdfPage: 5 }]),
    ).toEqual([]);
    const long = { ...later, pdfPage: 3, pageEnd: 5 };
    expect(linksOf("(page 2) Glowmoth fix.", [moth, long])).toEqual([moth.id]);
  });

  it("[EXTRACT-023] a name found only inside a longer matched name is ignored", () => {
    const short = head("Lantern", 3);
    const long = head("Lantern Golem", 3);
    const golem = head("Golem", 3);
    const all = [short, golem, long];
    expect(linksOf("(page 1) The Lantern Golem fix.", all)).toEqual([long.id]);
    expect(linksOf("(page 1) The Lantern Golem holds a lantern.", all)).toEqual(
      [long.id, short.id],
    );
    const { links } = linkItems(
      [item("Is a Lantern Golem lit?", "faq/q#faq-item-1", "faq-item")],
      targets(all.map((b) => ({ ...b, entryType: "CREATURE" }))),
      ["tb"],
    );
    expect(links.map((l) => l.target)).toEqual([long.id]);
  });

  it("[EXTRACT-023] a fuzzy name found only inside a longer matched name is ignored", () => {
    const short = head("Glowmoth", 3);
    const long = head("Glowmoth Lantern", 3);
    const all = [short, long];
    expect(linksOf("(page 1) The Glowmoht Lantern fix.", all)).toEqual([
      `${long.id} F`,
    ]);
    expect(
      linksOf("(page 1) The Glowmoht Lantern and the glowmoht fix.", all),
    ).toEqual([`${long.id} F`, `${short.id} F`]);
    expect(
      linksOf("(page 1) The Glowmoht near a Glowmoht Lantern.", all),
    ).toEqual([`${short.id} F`, `${long.id} F`]);
    const tail = head("Lantern", 3);
    expect(linksOf("(page 1) The Glowmoht Lantren fix.", [tail, long])).toEqual(
      [`${long.id} F`],
    );
  });

  it("[EXTRACT-023] a fuzzy name needs all its words, also at the end of the item", () => {
    const lamp = head("Lantern X", 3);
    expect(linksOf("(page 1) The Lantren", [lamp])).toEqual([]);
    expect(linksOf("(page 1) The Lantren X", [lamp])).toEqual([`${lamp.id} F`]);
  });

  it("[EXTRACT-023] of two fuzzy names for the same words the longer one is primary", () => {
    const one = head("Glowmoth", 3);
    const many = head("Glowmoths", 3);
    expect(linksOf("(page 1) The Glowmothz fix.", [one, many])).toEqual([
      `${many.id} F`,
      `${one.id} F`,
    ]);
  });

  it("[EXTRACT-023] 6 letters are enough for a fuzzy match, 4 for a name-only entry, a row and a lead-in", () => {
    const wicker = head("Wicker", 3);
    expect(linksOf("(page 1) The Wickre fix.", [wicker])).toEqual([
      `${wicker.id} F`,
    ]);
    const wick = head("Wick", 4, { entryType: "CREATURE" });
    expect(
      linkItems(
        [item("Does the Wick bite?", "faq/q#faq-item-1", "faq-item")],
        targets([wick]),
        ["tb"],
      ).links.map((l) => l.target),
    ).toEqual([wick.id]);
    const t = table(3, [["Lamp"], ["Glow"]]);
    expect(linksOf("(page 1) The glow fix.", [t])).toEqual([`${t.id} Glow`]);
    const lead = paragraph("Glow: The lamp glows.", 1);
    expect(linksOf("(page 1) The glow fix.", [lead])).toEqual([lead.id]);
  });

  it("[EXTRACT-023] a level heading is never a target", () => {
    const level = head("12th Level", 3);
    const moth = head("Glowmoth", 3);
    expect(
      linksOf("(page 1) The Glowmoth is a 12th level lamp.", [level, moth]),
    ).toEqual([moth.id]);
    expect(linksOf("(page 1) A 12th level lamp.", [level])).toEqual([]);
  });

  it("[EXTRACT-023] later page references are read only when the earlier ones match nothing", () => {
    const near = head("Lampfly", 3);
    const far = head("Glowmoth", 4);
    const furthest = head("Glowmoth", 5, { id: "tb/other#heading-1" });
    const all = [near, far, furthest];
    const text = "The line on page 1 belongs to the Glowmoth";
    expect(linksOf(`${text} (page 2), not page 3.`, all)).toEqual([far.id]);
    expect(linksOf(`${text} and the Lampfly (page 2).`, all)).toEqual([
      near.id,
    ]);
    expect(
      linksOf("The line on page 1 belongs to the Glowmoht (page 2).", all),
    ).toEqual([`${far.id} F`]);
  });

  it("[EXTRACT-023] the first cell of a table row links the table with the row as printed", () => {
    const t = table(3, [
      ["Lamp", "Price"],
      ["Wick rifle", "3"],
      ["Glow-saw", "4"],
      ["Awl", "5"],
    ]);
    expect(
      linksOf("(page 1) The glow saw and the wick's rifle cost 9.", [t]),
    ).toEqual([`${t.id} Glow-saw`, `${t.id} Wick rifle`]);
    expect(linksOf("(page 1) The awl costs 9.", [t])).toEqual([]);
    expect(linksOf("(page 2) The glow-saw costs 9.", [t])).toEqual([]);
    expect(
      linksOf("(page 2) The glow-saw costs 9.", [{ ...t, pageEnd: 4 }]),
    ).toEqual([`${t.id} Glow-saw`]);
    const moth = head("Glowmoth", 3);
    expect(
      linksOf("(page 1) The Glowmoth carries a glow-saw.", [t, moth]),
    ).toEqual([moth.id]);
  });

  it("[EXTRACT-023] a table's title and header rows are no rows to link", () => {
    const t = table(3, [
      ["Small Lamps"],
      ["Item", "Price"],
      ["Glow-saw", "4"],
      ["Large Lamps", ""],
      ["Item", "Price"],
      ["Wick rifle", "3"],
    ]);
    for (const name of ["item", "small lamps", "large lamps"])
      expect(linksOf(`(page 1) The ${name} fix.`, [t])).toEqual([]);
    expect(linksOf("(page 1) The wick rifle item.", [t])).toEqual([
      `${t.id} Wick rifle`,
    ]);
    const list = table(3, [["Lamps"], ["Glow-saw"]]);
    expect(linksOf("(page 1) The lamps.", [list])).toEqual([]);
    expect(linksOf("(page 1) The glow-saw.", [list])).toEqual([
      `${list.id} Glow-saw`,
    ]);
  });

  it("[EXTRACT-023] an entry named after one of the entries inside it is no target", () => {
    const parent = head("Lantern", 3);
    const child = head("Glowmoth", 3, {
      id: "tb/lantern/wings/glowmoth@p1#heading-1",
      entry: "tb/lantern/wings/glowmoth@p1",
    });
    const other = head("Lanterns", 3);
    const all = [parent, child, other];
    expect(linksOf("(page 1) Glowmoth in the lantern.", all)).toEqual([
      child.id,
    ]);
    expect(linksOf("(page 1) The lantern has a Glowmoth.", all)).toEqual([
      parent.id,
      child.id,
    ]);
    expect(linksOf("(page 1) Glowmoth of the lanterns.", all)).toEqual([
      child.id,
      other.id,
    ]);
  });

  it("[EXTRACT-023] a paragraph's lead-in matches when no heading and no table row does", () => {
    const flare = paragraph("Flare: The lamp flares.", 1);
    const dim = paragraph("Dimming: The lamp dims.", 2);
    const plain = paragraph("The lamp can flare up at night.", 3);
    const all = [plain, dim, flare];
    expect(linksOf("Replace the Flare trait (page 1).", all)).toEqual([
      flare.id,
    ]);
    expect(linksOf("Replace the Flare trait (page 2).", all)).toEqual([]);
    const t = table(3, [["Lamp"], ["Flare"]]);
    expect(linksOf("Replace the Flare trait (page 1).", [...all, t])).toEqual([
      `${t.id} Flare`,
    ]);
  });

  it("[EXTRACT-023] name-only items use no table row and no lead-in", () => {
    const blocks = [
      table(3, [["Lamp"], ["Flare"]]),
      paragraph("Flare: The lamp flares.", 1),
    ];
    const faq = item(
      "Does Flare (page 1) stack?",
      "f/q#faq-item-1",
      "faq-item",
    );
    expect(linkItems([faq], targets(blocks), ["tb"]).unlinked).toEqual([
      faq.id,
    ]);
  });
});

describe("readErrataLinks", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  function read(body: string, first = HEADER_COMMENT): ErrataLinkEntry[] {
    dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    const file = join(dir, "links.yaml");
    writeFileSync(file, `${first}\n${body}`);
    return readErrataLinks(file);
  }
  const ENTRY = `- item: er/e#errata-item-1
  textSha: abcd12
`;
  const TARGETS = "  targets: [{ target: tb/a#heading-1 }]\n";

  it("[EXTRACT-023] an entry holds an item, a hash prefix and its targets", () => {
    expect(
      read(`${ENTRY}  targets:
    - target: tb/gear@p1#table-1
      row: Glow-saw
      textSha: beef
    - target: tb/glowmoth#heading-1
- item: er/e#errata-item-2
  textSha: "0123"
  targets: [{ target: tb/glowmoth#heading-1 }]
`),
    ).toEqual([
      {
        item: "er/e#errata-item-1",
        textSha: "abcd12",
        targets: [
          { target: "tb/gear@p1#table-1", row: "Glow-saw", textSha: "beef" },
          { target: "tb/glowmoth#heading-1" },
        ],
      },
      {
        item: "er/e#errata-item-2",
        textSha: "0123",
        targets: [{ target: "tb/glowmoth#heading-1" }],
      },
    ]);
    expect(read("")).toEqual([]);
  });

  it.each([
    ["another first line", ENTRY + TARGETS, /header comment/, "# x"],
    ["no list", "item: x\n", /expected a list/],
    ["an entry that is no mapping", "- x\n", /item 1: expected a mapping/],
    ["an unknown key", `${ENTRY}  note: x\n`, /note is not allowed/],
    ["no targets", ENTRY, /targets must be a list/],
    ["an empty list", `${ENTRY}  targets: []\n`, /targets must be a list/],
    [
      "an entry id as target",
      `${ENTRY}  targets: [{ target: tb/glowmoth }]\n`,
      /target must match/,
    ],
    [
      "an empty row",
      `${ENTRY}  targets: [{ target: tb/a#table-1, row: "", textSha: beef }]\n`,
      /row must match/,
    ],
    [
      "a target by position without a hash",
      `${ENTRY}  targets: [{ target: tb/a#rules-1 }]\n`,
      /tb\/a#rules-1 needs a textSha/,
    ],
    [
      "a target's hash that is no hex prefix",
      `${ENTRY}  targets: [{ target: tb/a#rules-1, textSha: xyz1 }]\n`,
      /textSha must match/,
    ],
    [
      "a hash that is no hex prefix",
      "- { item: er/e#rules-1, textSha: xyz1, targets: [{ target: tb/a#rules-1 }] }\n",
      /textSha must match/,
    ],
    [
      "an item listed twice",
      (ENTRY + TARGETS).repeat(2),
      /item 2: .* listed twice/,
    ],
  ])("[EXTRACT-023] %s is an error", (_, body, message, first?: string) => {
    expect(() => read(body, first)).toThrow(message);
  });

  it("[EXTRACT-023] the committed file has this shape", () => {
    expect(readErrataLinks().length).toBeGreaterThan(0);
  });
});

describe("linkErrata", () => {
  let dir = "";
  afterEach(() => {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function source(
    id: string,
    kind: BookEntry["kind"],
    over: Partial<ManifestSource> = {},
  ): ManifestSource {
    return {
      id,
      title: id,
      kind,
      profile: "tagged",
      file: `${id}.pdf`,
      sha256: "0".repeat(64),
      pdfPages: 5,
      pageMap: MAP,
      buildKey: "k",
      stages: {},
      counts: {},
      needsReview: 0,
      unknownTypes: [],
      staleOverrides: [],
      ...over,
    };
  }
  function put(id: string, blocks: Block[]): void {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(
      join(dir, id, "blocks.jsonl"),
      blocks.map((b) => JSON.stringify(b)).join("\n") + "\n",
    );
  }

  it("[EXTRACT-023] links are written to errata.jsonl, not blocks.jsonl", async () => {
    dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    const target = head("Glowmoth", 3, { entryType: "CREATURE" });
    put("tb", [target]);
    const it1 = item("(page 1) Glowmoth fix.", "er/e#errata-item-1");
    const it2 = item("Nothing relevant.", "er/e#errata-item-2");
    const faq = item("Is the Glowmoth lit?", "fq/f#faq-item-1", "faq-item");
    put("er", [it1, it2]);
    put("fq", [faq]);
    const before = readFileSync(join(dir, "tb", "blocks.jsonl"), "utf8");
    const manifest: Manifest = {
      generated: "",
      duplicates: [],
      unlinked: [],
      errors: [],
      sources: [
        source("tb", "core"),
        source("er", "errata", { errataFor: ["tb"] }),
        source("fq", "faq", { errataFor: ["tb"] }),
      ],
    };
    const r = await linkErrata(dir, manifest, []);
    expect(r.unlinked).toEqual(["er/e#errata-item-2"]);
    const lines = readFileSync(join(dir, "errata.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as unknown);
    expect(lines).toEqual([
      {
        errata: "er/e#errata-item-1",
        target: target.id,
        primary: true,
        fuzzy: false,
      },
      {
        errata: "fq/f#faq-item-1",
        target: target.id,
        primary: true,
        fuzzy: false,
      },
    ]);
    expect(readFileSync(join(dir, "tb", "blocks.jsonl"), "utf8")).toBe(before);
    expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  it("[EXTRACT-023] blog items are the non-heading, non-boilerplate, non-caption blocks, linked by name", async () => {
    dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    const target = head("Glowmoth", 3, { entryType: "CREATURE" });
    put("tb", [target]);
    const post = item("Glowmoth news.", "bl/b#rules-1", "rules");
    put("bl", [
      item("Glowmoth title", "bl/b#heading-1", "heading"),
      item("Glowmoth footer", "bl/b#boilerplate-1", "boilerplate"),
      item("Glowmoth", "bl/b#caption-1", "caption"),
      post,
    ]);
    const manifest: Manifest = {
      generated: "",
      duplicates: [],
      unlinked: [],
      errors: [],
      sources: [
        source("tb", "core"),
        source("bl", "blog", { errataFor: ["tb"] }),
      ],
    };
    const r = await linkErrata(dir, manifest, []);
    expect(r.unlinked).toEqual([]);
    expect(
      readFileSync(join(dir, "errata.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as unknown),
    ).toEqual([
      { errata: post.id, target: target.id, primary: true, fuzzy: false },
    ]);
  });

  it("[EXTRACT-023] an unregistered errata source is linked by name, ignoring page refs", async () => {
    dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    const target = head("Glowmoth", 4, { entryType: "CREATURE" });
    put("tb", [target]);
    const it1 = item("(page 1) Glowmoth fix.", "er/e#errata-item-1");
    put("er", [it1]);
    const manifest: Manifest = {
      generated: "",
      duplicates: [],
      unlinked: [],
      errors: [],
      sources: [
        source("tb", "core"),
        source("er", "errata", { errataFor: ["tb"], unregistered: true }),
      ],
    };
    await linkErrata(dir, manifest, []);
    expect(readFileSync(join(dir, "errata.jsonl"), "utf8")).toBe(
      `${JSON.stringify({ errata: it1.id, target: target.id, primary: true, fuzzy: false })}\n`,
    );
  });

  describe("hand-kept links", () => {
    const moth = head("Glowmoth", 3);
    const fly = head("Lampfly", 3);
    const gear = block({
      id: "tb/gear#table-1",
      entry: "tb/gear",
      kind: "table",
      headings: ["Gear"],
      cells: [
        ["Lamp", "3"],
        ["Glow-saw", "4"],
      ],
      pdfPage: 3,
      textSha: "beef5678",
    });
    const first = {
      ...item("(page 1) Glowmoth fix.", "er/e#errata-item-1"),
      textSha: "abcd1234",
    };
    const second = item("(page 1) Lampfly fix.", "er/e#errata-item-2");

    async function link(...kept: ErrataLinkEntry[]): Promise<{
      links: ErrataLink[];
      unlinked: string[];
      stale: string[];
    }> {
      dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
      put("tb", [moth, fly, gear]);
      put("er", [first, second]);
      const manifest: Manifest = {
        generated: "",
        duplicates: [],
        unlinked: [],
        errors: [],
        sources: [
          source("tb", "core"),
          source("er", "errata", { errataFor: ["tb"] }),
        ],
      };
      const r = await linkErrata(dir, manifest, kept);
      const links = readFileSync(join(dir, "errata.jsonl"), "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as ErrataLink);
      return { links, ...r };
    }
    const computed = (b: Block, target: Block): ErrataLink => ({
      errata: b.id,
      target: target.id,
      primary: true,
      fuzzy: false,
    });

    it("[EXTRACT-023] an entry's targets replace the computed links, in item order, the first one primary", async () => {
      const r = await link({
        item: first.id,
        textSha: "abcd",
        targets: [
          { target: gear.id, row: "Glow-saw", textSha: "beef" },
          { target: fly.id },
        ],
      });
      expect(r).toEqual({
        links: [
          {
            errata: first.id,
            target: gear.id,
            primary: true,
            fuzzy: false,
            row: "Glow-saw",
          },
          { ...computed(first, fly), primary: false },
          computed(second, fly),
        ],
        unlinked: [],
        stale: [],
      });
    });

    it.each<[string, Partial<ErrataLinkEntry>]>([
      ["the item is gone", { item: "er/e#errata-item-9" }],
      ["the item's text changed", { textSha: "abce" }],
      [
        "one target is gone",
        { targets: [{ target: fly.id }, { target: "tb/gone#heading-1" }] },
      ],
      [
        "a target's text changed",
        { targets: [{ target: gear.id, textSha: "beee" }] },
      ],
      ["the row is gone", { targets: [{ target: gear.id, row: "glow-saw" }] }],
      [
        "the target has no rows",
        { targets: [{ target: fly.id, row: "Lamp" }] },
      ],
    ])(
      "[EXTRACT-023] an entry is stale and not applied when %s",
      async (_, over) => {
        const entry = {
          item: first.id,
          textSha: "abcd",
          targets: [{ target: fly.id }],
          ...over,
        };
        expect(await link(entry)).toEqual({
          links: [computed(first, moth), computed(second, fly)],
          unlinked: [],
          stale: [`${entry.item} ${entry.textSha}`],
        });
      },
    );

    it.each<[string, Partial<ErrataLinkEntry>]>([
      ["its errata document", { item: "other/e#errata-item-1" }],
      [
        "the book of a target",
        { targets: [{ target: fly.id }, { target: "other/a#heading-1" }] },
      ],
    ])(
      "[EXTRACT-023] an entry is not applied and not stale when the corpus lacks %s",
      async (_, over) => {
        const entry = {
          item: first.id,
          textSha: "abcd",
          targets: [{ target: fly.id }],
          ...over,
        };
        expect(await link(entry)).toEqual({
          links: [computed(first, moth), computed(second, fly)],
          unlinked: [],
          stale: [],
        });
      },
    );

    it.each<[string, Partial<ErrataLinkEntry>]>([
      ["the item's text changed", { textSha: "abce" }],
      ["a target in a built book is gone", {}],
    ])(
      "[EXTRACT-023] an entry with a target in a book that is not built is stale when %s",
      async (_, over) => {
        const entry = {
          item: first.id,
          textSha: "abcd",
          targets: [
            { target: "other/a#heading-1" },
            {
              target: over.textSha === undefined ? "tb/gone#heading-1" : fly.id,
            },
          ],
          ...over,
        };
        expect((await link(entry)).stale).toEqual([
          `${entry.item} ${entry.textSha}`,
        ]);
      },
    );
  });
});
