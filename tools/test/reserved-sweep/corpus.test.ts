// SPDX-License-Identifier: Apache-2.0
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CorpusError, readCorpus } from "../../reserved-sweep/corpus.ts";
import { writeCorpus } from "./fixture.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sweep-corpus-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("[DATA-032] readCorpus", () => {
  it("[DATA-032] reads books in manifest order with manifest ids", () => {
    writeCorpus(dir, {
      zeta: [{ text: "Qorvel one", page: "7", entry: "E", headings: ["H"] }],
      alpha: [{ text: "Zandrith two" }],
    });
    const blocks = readCorpus(dir);
    expect(blocks.map((b) => [b.book, b.id, b.text])).toEqual([
      ["zeta", "zeta:0", "Qorvel one"],
      ["alpha", "alpha:0", "Zandrith two"],
    ]);
    expect(blocks[0]).toMatchObject({
      kind: "rules",
      class: "orc",
      entry: "E",
      headings: ["H"],
      page: "7",
    });
  });
  it('[DATA-032] joins table cells with " | " and " ; "', () => {
    writeCorpus(dir, {
      b: [
        {
          kind: "table",
          cells: [
            ["a", "b"],
            ["c", "d"],
          ],
        },
        { kind: "table", text: "given", cells: [["x"]] },
      ],
    });
    expect(readCorpus(dir).map((b) => b.text)).toEqual([
      "a | b ; c | d",
      "given",
    ]);
  });
  it("[DATA-032] every run of whitespace in text, cells and headings reads as one space", () => {
    writeCorpus(dir, {
      b: [
        {
          text: "QORVEL  REACH\u00a0FEAT\n\t1",
          headings: ["Vey\u2003 Mora", "Plain"],
        },
        { kind: "table", cells: [["a\u00a0b", "c\nd"]] },
      ],
    });
    const blocks = readCorpus(dir);
    expect(blocks.map((b) => b.text)).toEqual([
      "QORVEL REACH FEAT 1",
      "a b | c d",
    ]);
    expect(blocks[0]?.headings).toEqual(["Vey Mora", "Plain"]);
  });
  it("[DATA-032] skips a book whose blocks.jsonl is missing", () => {
    writeCorpus(dir, { a: [{ text: "x" }], b: [] });
    rmSync(join(dir, "b", "blocks.jsonl"));
    expect(readCorpus(dir).map((b) => b.book)).toEqual(["a"]);
  });
  it("[DATA-032] a block with no text or cells reads as empty text", () => {
    writeCorpus(dir, { a: [{}] });
    expect(readCorpus(dir)[0]?.text).toBe("");
  });
  it("[DATA-032] missing manifest throws CorpusError", () => {
    expect(() => readCorpus(dir)).toThrow(CorpusError);
  });
  it("[DATA-032] a malformed blocks.jsonl line throws CorpusError naming the book and line", () => {
    writeCorpus(dir, { bk: [{ text: "x" }] });
    appendFileSync(join(dir, "bk", "blocks.jsonl"), "{nope\n");
    expect(() => readCorpus(dir)).toThrow(/book bk at line 2/);
    expect(() => readCorpus(dir)).toThrow(CorpusError);
  });
  it("[DATA-032] unparsable manifest throws CorpusError", () => {
    writeFileSync(join(dir, "manifest.json"), "{nope");
    expect(() => readCorpus(dir)).toThrow(CorpusError);
  });
  it.each([
    ["a source without an id", { sources: [{}] }],
    ["a source with a non-string id", { sources: [{ id: 3 }] }],
    ["a non-object source", { sources: [null] }],
    ["sources that is not an array", { sources: {} }],
    ["a manifest that is not an object", null],
  ])("[DATA-032] a manifest with %s throws CorpusError", (_n, manifest) => {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
    expect(() => readCorpus(dir)).toThrow(CorpusError);
  });
  it.each([["null"], ["3"], ["[]"], ['"s"']])(
    "[DATA-032] a blocks.jsonl line %s that is not an object throws CorpusError naming book and line",
    (line) => {
      writeCorpus(dir, { bk: [{ text: "x" }] });
      appendFileSync(join(dir, "bk", "blocks.jsonl"), line + "\n");
      expect(() => readCorpus(dir)).toThrow(/book bk at line 2/);
      expect(() => readCorpus(dir)).toThrow(CorpusError);
    },
  );
  it.each([["headings"], ["id"], ["entry"], ["kind"], ["class"]])(
    "[DATA-032] a block missing %s throws CorpusError naming book and line, never the text",
    (field) => {
      writeCorpus(dir, { bk: [{ text: "SECRETPROSE" }] });
      const file = join(dir, "bk", "blocks.jsonl");
      const b = JSON.parse(readFileSync(file, "utf8")) as Record<
        string,
        unknown
      >;
      delete b[field];
      writeFileSync(file, JSON.stringify(b) + "\n");
      expect(() => readCorpus(dir)).toThrow(/book bk at line 1/);
      expect(() => readCorpus(dir)).not.toThrow(/SECRETPROSE/);
    },
  );
  it.each([
    ["headings", "h"],
    ["headings", [1]],
    ["id", 1],
    ["entry", null],
    ["kind", 2],
    ["page", 5],
    ["text", 4],
    ["cells", [["a"], "b"]],
  ])(
    "[DATA-032] a block with a wrongly typed %s throws CorpusError",
    (field, value) => {
      writeCorpus(dir, { bk: [{ text: "x" }] });
      const file = join(dir, "bk", "blocks.jsonl");
      const b = JSON.parse(readFileSync(file, "utf8")) as Record<
        string,
        unknown
      >;
      b[field] = value;
      writeFileSync(file, JSON.stringify(b) + "\n");
      expect(() => readCorpus(dir)).toThrow(CorpusError);
    },
  );
  it("[DATA-032] blank lines are skipped", () => {
    writeCorpus(dir, { bk: [{ text: "x" }] });
    appendFileSync(join(dir, "bk", "blocks.jsonl"), "\n\n");
    expect(readCorpus(dir)).toHaveLength(1);
  });
});
