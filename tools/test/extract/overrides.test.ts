// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HEADER_COMMENT } from "../../extract/config.ts";
import {
  applyOverrides,
  overridesHash,
  readOverrides,
} from "../../extract/overrides.ts";
import type { Block } from "../../extract/types.ts";

const COMMITTED = join(import.meta.dirname, "..", "..", "extract", "overrides");
const SHA = "abcdef0123456789";

const tmps: string[] = [];
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Writes `<book>.yaml` into a fresh temp dir and returns the dir. */
function dirWith(body: string, header = true): string {
  const d = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  tmps.push(d);
  writeFileSync(
    join(d, "book.yaml"),
    `${header ? `${HEADER_COMMENT}\n` : ""}${body}`,
  );
  return d;
}

const item = (set: string, extra = "") =>
  `- entry: book/a/b\n  textSha: ${SHA}\n${extra}  set:\n    ${set}\n`;

const block = (over: Partial<Block> = {}): Block => ({
  id: "book/a/b#rules-2",
  book: "book",
  headings: ["A"],
  entry: "book/a/b",
  kind: "rules",
  page: "1",
  pdfPage: 1,
  class: "orc",
  conf: 1,
  basis: "x",
  textSha: `${SHA}ffff`,
  stage: "s",
  ...over,
});

describe("overrides", () => {
  it("[EXTRACT-021] a valid file applies kind and headings", () => {
    const d = dirWith(
      `${item('kind: sidebar\n    headings: ["New", "Path"]')}`,
    );
    const o = readOverrides("book", d);
    expect(o).toEqual([
      {
        entry: "book/a/b",
        textSha: SHA,
        set: { kind: "sidebar", headings: ["New", "Path"] },
      },
    ]);
    const { blocks, stale } = applyOverrides(
      [block(), block({ entry: "other", id: "o#rules-1" })],
      o,
    );
    expect(stale).toEqual([]);
    expect(blocks[0]).toMatchObject({
      kind: "sidebar",
      headings: ["New", "Path"],
      id: "book/a/b#rules-2",
    });
    expect(blocks[1]?.kind).toBe("rules");
  });

  it("[EXTRACT-021] an override sets or unsets the caption kind", () => {
    const set = applyOverrides(
      [block()],
      readOverrides("book", dirWith(item("kind: caption"))),
    ).blocks;
    expect(set[0]?.kind).toBe("caption");
    const unset = applyOverrides(
      [block({ kind: "caption" })],
      readOverrides("book", dirWith(item("kind: rules"))),
    ).blocks;
    expect(unset[0]?.kind).toBe("rules");
  });

  it("[EXTRACT-021] all allowed fields validate and drop removes the block", () => {
    const d = dirWith(
      item(
        "class: reserved\n    entryType: FEAT\n    level: 3+\n    page: null\n    drop: true",
      ),
    );
    const o = readOverrides("book", d);
    expect(o[0]?.set).toEqual({
      class: "reserved",
      entryType: "FEAT",
      level: "3+",
      page: null,
      drop: true,
    });
    expect(applyOverrides([block()], o).blocks).toEqual([]);
  });

  it("[EXTRACT-021] match survives renumbering within the entry", () => {
    const o = readOverrides("book", dirWith(item("kind: sidebar")));
    const { blocks, stale } = applyOverrides(
      [block({ id: "book/a/b#rules-3" })],
      o,
    );
    expect(stale).toEqual([]);
    expect(blocks[0]?.kind).toBe("sidebar");
  });

  it("[EXTRACT-021] stale override reported", () => {
    const o = readOverrides("book", dirWith(item("kind: sidebar")));
    const { blocks, stale } = applyOverrides(
      [block({ textSha: "0000ffff" })],
      o,
    );
    expect(stale).toEqual([`book/a/b ${SHA}`]);
    expect(blocks[0]?.kind).toBe("rules");
  });

  it("[EXTRACT-021] absent file reads as empty with an empty hash", () => {
    const d = dirWith("");
    expect(readOverrides("nope", d)).toEqual([]);
    expect(overridesHash("nope", d)).toBe("");
    expect(overridesHash("book", d)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("[EXTRACT-021] a string over 80 chars is rejected", () => {
    expect(() =>
      readOverrides("book", dirWith(item(`headings: ["${"x".repeat(81)}"]`))),
    ).toThrow(/book\.yaml.*\[0\]/);
  });

  it("[EXTRACT-021] sentence punctuation rejected", () => {
    expect(() =>
      readOverrides("book", dirWith(item('headings: ["Fix this. Now"]'))),
    ).toThrow(/book\.yaml.*\[0\]/);
    expect(() =>
      readOverrides("book", dirWith(item('headings: ["Done!"]'))),
    ).toThrow(/book\.yaml/);
    expect(
      readOverrides("book", dirWith(item('headings: ["Mk.2 Kit"]'))),
    ).toHaveLength(1);
  });

  it("[EXTRACT-021] unknown field rejected", () => {
    expect(() => readOverrides("book", dirWith(item("text: hi")))).toThrow(
      /book\.yaml.*\[0\]/,
    );
    expect(() =>
      readOverrides("book", dirWith(item("kind: sidebar", "  extra: 1\n"))),
    ).toThrow(/book\.yaml/);
  });

  it("[EXTRACT-021] invalid values rejected", () => {
    for (const set of [
      "kind: bogus",
      "class: nope",
      "entryType: NOPE",
      "level: x",
      "page: abc",
      "drop: yes please",
      "headings: [1]",
    ]) {
      expect(() => readOverrides("book", dirWith(item(set))), set).toThrow(
        /book\.yaml/,
      );
    }
    expect(() =>
      readOverrides(
        "book",
        dirWith("- entry: a\n  textSha: zz\n  set:\n    kind: rules\n"),
      ),
    ).toThrow(/book\.yaml/);
  });

  it("[EXTRACT-021] missing header comment rejected", () => {
    expect(() =>
      readOverrides("book", dirWith(item("kind: sidebar"), false)),
    ).toThrow(/header/);
  });

  it("[EXTRACT-021] stale does not depend on file order after a drop", () => {
    const drop = { entry: "book/a/b", textSha: SHA, set: { drop: true } };
    const kind = {
      entry: "book/a/b",
      textSha: SHA.slice(0, 6),
      set: { kind: "sidebar" as const },
    };
    for (const o of [
      [drop, kind],
      [kind, drop],
    ]) {
      const r = applyOverrides([block()], o);
      expect(r.blocks).toEqual([]);
      expect(r.stale).toEqual([]);
    }
  });

  it("[EXTRACT-021] a YAML parse error names the file", () => {
    expect(() =>
      readOverrides("book", dirWith("- entry: a\n  entry: b\n")),
    ).toThrow(/book\.yaml: /);
  });

  it("[EXTRACT-021] a CRLF file with the header is accepted", () => {
    const d = dirWith(item("kind: sidebar").split("\n").join("\r\n"));
    writeFileSync(
      join(d, "book.yaml"),
      `${HEADER_COMMENT}\r\n${item("kind: sidebar").split("\n").join("\r\n")}`,
    );
    expect(readOverrides("book", d)).toHaveLength(1);
  });

  it("[EXTRACT-021] headings must be non-empty with no blank strings", () => {
    for (const h of ["[]", '[""]', '["  "]', '["A", ""]']) {
      expect(
        () => readOverrides("book", dirWith(item(`headings: ${h}`))),
        h,
      ).toThrow(/book\.yaml/);
    }
  });

  it("[EXTRACT-021] entry is an id: long ids pass, spaces and uppercase fail", () => {
    const long = `book/${"a-b-c/".repeat(20)}x@p12-2`;
    expect(long.length).toBeGreaterThan(110);
    const body = (e: string) =>
      `- entry: "${e}"\n  textSha: ${SHA}\n  set:\n    kind: sidebar\n`;
    expect(readOverrides("book", dirWith(body(long)))[0]?.entry).toBe(long);
    for (const bad of ["book/a b", "Book/a", "", "/a", "a.\tb"]) {
      expect(() => readOverrides("book", dirWith(body(bad))), bad).toThrow(
        /book\.yaml/,
      );
    }
  });

  it("[EXTRACT-021] every committed overrides file is valid", () => {
    const files = readdirSync(COMMITTED).filter((f) => f.endsWith(".yaml"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const id = f.replace(/\.yaml$/, "");
      expect(() => readOverrides(id), f).not.toThrow();
      expect(overridesHash(id)).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
