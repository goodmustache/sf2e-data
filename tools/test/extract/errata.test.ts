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
import { firstPageRef, linkErrata, linkItems } from "../../extract/errata.ts";
import type {
  Block,
  BookEntry,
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

describe("firstPageRef", () => {
  it("[EXTRACT-023] first page ref wins", () => {
    expect(firstPageRef("Change (page 12) text, see page 40")).toEqual({
      from: 12,
      to: 12,
    });
  });
  it("[EXTRACT-023] page range", () => {
    expect(firstPageRef("Replace on pages 12-14 the line")).toEqual({
      from: 12,
      to: 14,
    });
    expect(firstPageRef("Replace on pages 12–14 the line")).toEqual({
      from: 12,
      to: 14,
    });
    expect(firstPageRef("no reference")).toBeUndefined();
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
    const r = await linkErrata(dir, manifest);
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
    const r = await linkErrata(dir, manifest);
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
    await linkErrata(dir, manifest);
    expect(readFileSync(join(dir, "errata.jsonl"), "utf8")).toBe(
      `${JSON.stringify({ errata: it1.id, target: target.id, primary: true, fuzzy: false })}\n`,
    );
  });
});
