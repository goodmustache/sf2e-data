// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { classify } from "../../extract/classify.ts";
import type { Block, BookEntry, BooksConfig } from "../../extract/types.ts";

const config = {
  books: [],
  profiles: {},
  entryTypes: [],
  keepCaps: [],
  reservedHeadings: ["Setting Lore"],
} as unknown as BooksConfig;
const entry = {
  sha256: "0",
  id: "b",
  title: "B",
  kind: "core",
  profile: "tagged",
} as BookEntry;
const block = (over: Partial<Block> = {}): Block => ({
  id: "b/x#rules-1",
  book: "B",
  headings: ["Chapter", "Section"],
  entry: "b/x",
  kind: "rules",
  page: "1",
  pdfPage: 2,
  class: "unknown",
  conf: 0,
  basis: "",
  textSha: "0",
  stage: "s",
  ...over,
});
const ctx = (
  over: Partial<Parameters<typeof classify>[1]> = {},
): Parameters<typeof classify>[1] => ({
  entry,
  config,
  inEntry: false,
  ...over,
});

describe("classify", () => {
  it("[EXTRACT-020] stat blocks, trait lines and tables are orc 0.9 by kind", () => {
    for (const kind of ["stat-block", "trait-line", "table"] as const) {
      expect(classify(block({ kind }), ctx())).toEqual({
        class: "orc",
        conf: 0.9,
        basis: "kind",
      });
    }
    expect(classify(block({ kind: "table" }), ctx())).toMatchObject({
      class: "orc",
      basis: "kind",
    });
  });

  it("[EXTRACT-020] outcome is orc 0.9", () => {
    expect(classify(block({ kind: "outcome" }), ctx())).toEqual({
      class: "orc",
      conf: 0.9,
      basis: "kind",
    });
    expect(
      classify(
        block({ kind: "outcome", entryType: "HAZARD" }),
        ctx({ inEntry: true }),
      ),
    ).toMatchObject({ class: "orc", conf: 0.9 });
  });

  it("[EXTRACT-020] a map label is unknown 0.3 by kind, even in an entry or a reserved path", () => {
    const verdict = { class: "unknown", conf: 0.3, basis: "map-label" };
    expect(classify(block({ kind: "map-label" }), ctx())).toEqual(verdict);
    expect(
      classify(
        block({ kind: "map-label", entryType: "FEAT" }),
        ctx({ inEntry: true }),
      ),
    ).toEqual(verdict);
    expect(
      classify(block({ kind: "map-label", headings: ["Setting Lore"] }), ctx()),
    ).toEqual(verdict);
  });

  it("[EXTRACT-020] a caption is unknown 0.3 by kind, even in an entry", () => {
    const verdict = { class: "unknown", conf: 0.3, basis: "caption" };
    expect(classify(block({ kind: "caption" }), ctx())).toEqual(verdict);
    expect(
      classify(
        block({ kind: "caption", entryType: "FEAT" }),
        ctx({ inEntry: true }),
      ),
    ).toEqual(verdict);
  });

  it("[EXTRACT-020] a block in a TYPE-n entry is orc 0.8", () => {
    expect(
      classify(block({ entryType: "FEAT" }), ctx({ inEntry: true })),
    ).toEqual({ class: "orc", conf: 0.8, basis: "entry" });
  });

  it("[EXTRACT-020] entry overrides reserved section", () => {
    const reservedEntry = { ...entry, reserved: [["Chapter"]] };
    expect(
      classify(
        block({ entryType: "FEAT" }),
        ctx({ entry: reservedEntry, inEntry: true }),
      ),
    ).toMatchObject({ class: "orc", basis: "entry" });
    expect(
      classify(
        block({ headings: ["Setting Lore", "X"], entryType: "FEAT" }),
        ctx({ inEntry: true }),
      ),
    ).toMatchObject({ class: "orc" });
  });

  it("[EXTRACT-020] boilerplate is unknown 0.3", () => {
    expect(classify(block({ kind: "boilerplate" }), ctx())).toEqual({
      class: "unknown",
      conf: 0.3,
      basis: "boilerplate",
    });
  });

  it("[EXTRACT-020] a path under an entry.reserved prefix is reserved 0.7", () => {
    const e = { ...entry, reserved: [["Chapter", "Section"]] };
    expect(classify(block(), ctx({ entry: e }))).toEqual({
      class: "reserved",
      conf: 0.7,
      basis: "reserved-section",
    });
    expect(
      classify(
        block({ headings: ["Chapter", "Section", "Deeper"] }),
        ctx({ entry: e }),
      ),
    ).toMatchObject({ class: "reserved" });
    expect(
      classify(block({ headings: ["Chapter", "Other"] }), ctx({ entry: e })),
    ).toMatchObject({ class: "unknown" });
    expect(
      classify(
        block({ headings: ["Other", "Chapter", "Section"] }),
        ctx({ entry: e }),
      ),
    ).toMatchObject({ class: "unknown" });
  });

  it("[EXTRACT-020] an empty path in entry.reserved or entry.notReserved covers nothing", () => {
    const all = { ...entry, reserved: [[]] };
    expect(classify(block(), ctx({ entry: all }))).toMatchObject({
      class: "unknown",
    });
    const none = { ...entry, reserved: [["Chapter"]], notReserved: [[]] };
    expect(classify(block(), ctx({ entry: none }))).toMatchObject({
      class: "reserved",
    });
  });

  it("[EXTRACT-020] a reservedHeadings level anywhere in the path is reserved 0.7, case ignored", () => {
    expect(
      classify(block({ headings: ["A", "setting lore", "B"] }), ctx()),
    ).toEqual({ class: "reserved", conf: 0.7, basis: "reserved-section" });
  });

  it("[EXTRACT-020] a path at or below an entry.notReserved path is released: unknown, never orc", () => {
    const e = {
      ...entry,
      reserved: [["Chapter"]],
      notReserved: [["chapter", " section "]],
    };
    for (const headings of [
      ["Chapter", "Section"],
      ["Chapter", "Section", "Sub"],
    ])
      expect(classify(block({ headings }), ctx({ entry: e }))).toEqual({
        class: "unknown",
        conf: 0.3,
        basis: "default",
      });
    for (const headings of [["Chapter"], ["Chapter", "Other"]])
      expect(classify(block({ headings }), ctx({ entry: e }))).toMatchObject({
        class: "reserved",
      });
  });

  it("[EXTRACT-020] a reservedHeadings level stays reserved under a notReserved path", () => {
    const e = { ...entry, notReserved: [["Chapter"]] };
    expect(
      classify(
        block({ headings: ["Chapter", "Setting Lore"] }),
        ctx({ entry: e }),
      ),
    ).toMatchObject({ class: "reserved" });
  });

  it("[EXTRACT-020] errata and faq items are mixed 0.5", () => {
    for (const kind of ["errata-item", "faq-item"] as const) {
      expect(classify(block({ kind }), ctx())).toEqual({
        class: "mixed",
        conf: 0.5,
        basis: "errata",
      });
    }
  });

  it("[EXTRACT-020] everything else is unknown 0.3 default", () => {
    expect(classify(block({ kind: "sidebar" }), ctx())).toEqual({
      class: "unknown",
      conf: 0.3,
      basis: "default",
    });
  });
});
