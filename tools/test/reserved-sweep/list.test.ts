// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatChange,
  formatList,
  ListError,
  readList,
} from "../../reserved-sweep/list.ts";
import type { SweepBlock } from "../../reserved-sweep/corpus.ts";

const at: SweepBlock = {
  book: "bk",
  id: "bk:3",
  kind: "rules",
  class: "orc",
  entry: "e",
  headings: [],
  page: "12",
  text: "SECRETPROSE",
};
const tmp = (text: string): string => {
  const p = join(mkdtempSync(join(tmpdir(), "list-")), "l.yaml");
  writeFileSync(p, text);
  return p;
};

describe("list", () => {
  it("[DATA-032] the header is kept byte for byte, trailing spaces and blank # lines included", () => {
    const header = "# one  \n#\n# two\n";
    const p = tmp(`${header}\n- { term: "Qorvel", allowAsName: true }\n`);
    const r = readList(p);
    expect(r.header).toBe(header);
    expect(formatList(r.header, r.terms).startsWith(header)).toBe(true);
  });
  it("[DATA-032] entries are sorted in code-unit order, one line each, with a trailing newline", () => {
    const out = formatList("# h\n", [
      { term: "Aqorvel", allowAsName: true },
      { term: "AQorv", allowAsName: false },
      { term: "Zandrith", allowAsName: true, pinned: "hand call" },
    ]);
    expect(out).toBe(
      `# h\n- { term: "AQorv", allowAsName: false }\n- { term: "Aqorvel", allowAsName: true }\n- { term: "Zandrith", allowAsName: true, pinned: "hand call" }\n`,
    );
  });
  it("[DATA-032] apostrophe twins merge to the straight form", () => {
    const out = formatList("", [
      { term: "Vey\u2019s Mora", allowAsName: true },
      { term: "Vey's Mora", allowAsName: true },
    ]);
    expect(out).toBe(`- { term: "Vey's Mora", allowAsName: true }\n`);
  });
  it("[DATA-032] a run of whitespace in a term is written as one space", () => {
    const p = tmp(
      `- { term: "Vey  Mora", allowAsName: true }\n- { term: "Vey\u00a0Mora", allowAsName: true }\n`,
    );
    expect(readList(p).terms).toEqual([
      { term: "Vey Mora", allowAsName: true },
    ]);
  });
  it("[DATA-032] twins that differ in allowAsName or pinned are a ListError naming the term", () => {
    expect(() =>
      formatList("", [
        { term: "Vey\u2019s", allowAsName: true },
        { term: "Vey's", allowAsName: false },
      ]),
    ).toThrow(ListError);
    expect(() =>
      formatList("", [
        { term: "Vey\u2019s", allowAsName: true, pinned: "a" },
        { term: "Vey's", allowAsName: true },
      ]),
    ).toThrow(/Vey's/);
    expect(() =>
      formatList("", [
        { term: "Vey\u2019s", allowAsName: true, pinned: "a" },
        { term: "Vey's", allowAsName: true, pinned: "b" },
      ]),
    ).toThrow(ListError);
  });
  it("[DATA-032] readList merges twins that agree", () => {
    const p = tmp(
      `- { term: "Vey\u2019s", allowAsName: true }\n- { term: "Vey's", allowAsName: true }\n`,
    );
    expect(readList(p).terms).toEqual([{ term: "Vey's", allowAsName: true }]);
  });
  it("[DATA-032] readList refuses twins with different pins", () => {
    const p = tmp(
      `- { term: "Vey\u2019s", allowAsName: true, pinned: "a" }\n- { term: "Vey's", allowAsName: true }\n`,
    );
    expect(() => readList(p)).toThrow(ListError);
  });
  it("[DATA-032] a non-ASCII term is a ListError", () => {
    expect(() =>
      formatList("", [{ term: "Qorv\u00e9l", allowAsName: true }]),
    ).toThrow(new ListError('term "Qorv\u00e9l" is not printable ASCII'));
  });
  it("[DATA-032] a non-ASCII pinned reason is a ListError that names the reason, not the term", () => {
    expect(() =>
      formatList("", [
        { term: "Qorvel", allowAsName: true, pinned: "caf\u00e9 call" },
      ]),
    ).toThrow(
      new ListError('pinned reason of term "Qorvel" is not printable ASCII'),
    );
  });
  it("[DATA-032] a malformed or missing list is a ListError", () => {
    expect(() => readList(tmp("not: a list\n"))).toThrow(ListError);
    expect(() => readList(join(tmpdir(), "no-such-list-file.yaml"))).toThrow(
      ListError,
    );
  });
  it("[DATA-032] change lines have the four shapes and carry ids only", () => {
    expect(formatChange({ op: "+", term: "Qorvel", value: true, at })).toBe(
      "+ Qorvel true bk p12 bk:3",
    );
    expect(formatChange({ op: "-", term: "Qorvel", why: "no hit" })).toBe(
      "- Qorvel (no hit)",
    );
    expect(
      formatChange({ op: "~", term: "Qorvel", from: false, to: true, at }),
    ).toBe("~ Qorvel false->true bk p12 bk:3");
    expect(
      formatChange({ op: "~", term: "Qorvel", from: true, to: false }),
    ).toBe("~ Qorvel true->false");
    expect(
      formatChange({ op: "?", term: "Zandrith", at: { ...at, page: null } }),
    ).toBe("? Zandrith lore lookup bk p? bk:3");
  });
});
