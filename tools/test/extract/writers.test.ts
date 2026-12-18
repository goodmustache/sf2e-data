// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { normalizeForSearch } from "../../extract/normalize.ts";
import { writeBook } from "../../extract/write/index.ts";
import { block, ENTRY, result } from "./helpers-corpus.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const read = (name: string): string => readFileSync(join(dir, name), "utf8");
const mdFiles = (): string[] =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "toc.md")
    .sort();

const GLOW = block({
  id: "tb/chapter/glowmoth@p3#rules-1",
  entry: "tb/chapter/glowmoth@p3",
  kind: "rules",
  entryType: "CREATURE",
  traits: ["light", "tool"],
  text: "The lamp glows",
});

describe("writers", () => {
  it("[EXTRACT-022] blocks.jsonl has one parseable block per line in order", async () => {
    const blocks = [
      GLOW,
      block({
        id: "tb/chapter/glowmoth@p3#rules-2",
        entry: "tb/chapter/glowmoth@p3",
        kind: "rules",
        text: "More",
      }),
    ];
    await writeBook(dir, result(blocks), ENTRY);
    const lines = read("blocks.jsonl").trimEnd().split("\n");
    expect(lines.map((l) => (JSON.parse(l) as { id: string }).id)).toEqual(
      blocks.map((b) => b.id),
    );
    expect(
      Object.keys(JSON.parse(lines[0] ?? "{}") as object).slice(0, 5),
    ).toEqual(["id", "book", "headings", "entry", "kind"]);
  });

  /** FAQ items arrive as question and answers joined by `\n`; each part is its own paragraph line. */
  it("[EXTRACT-022] markdown writes each newline-separated part of a block as its own line", async () => {
    await writeBook(
      dir,
      result([
        GLOW,
        block({
          id: "x#rules-1",
          entry: "tb/chapter/glowmoth@p3",
          kind: "rules",
          text: "Q?\nAnswer one\nAnswer two",
        }),
      ]),
      ENTRY,
    );
    const md = read(mdFiles()[0] ?? "");
    expect(md.split("\n")).toContain("The lamp glows");
    expect(md.split("\n")).toContain("Q?");
    expect(md.split("\n")).toContain("Answer two");
    const lines = JSON.parse(read("lines.json")) as Record<
      string,
      [string, number]
    >;
    const [file, line] = lines["x#rules-1"] ?? ["", 0];
    expect(file).toBe(mdFiles()[0]);
    expect(md.split("\n")[line - 1]).toBe("Q?");
  });

  it("[EXTRACT-022] entry comment line carries id, p, pdf, type, traits, class", async () => {
    await writeBook(dir, result([GLOW]), ENTRY);
    const md = read(mdFiles()[0] ?? "");
    expect(md).toContain("# Chapter\n");
    expect(md).toContain(
      "\n## Glowmoth\n<!-- id=tb/chapter/glowmoth@p3 p=3 pdf=5 type=CREATURE traits=light,tool class=orc -->",
    );
  });

  it("[EXTRACT-022] section blocks get their own heading and comment, and levels are emitted once", async () => {
    const intro = block({
      id: "tb/chapter#rules-1",
      entry: "tb/chapter",
      kind: "rules",
      headings: ["Chapter"],
      text: "Intro",
    });
    await writeBook(dir, result([intro, GLOW]), ENTRY);
    expect(read(mdFiles()[0] ?? "")).toBe(
      [
        "# Chapter",
        "<!-- id=tb/chapter p=3 pdf=5 class=orc -->",
        "",
        "Intro",
        "",
        "## Glowmoth",
        "<!-- id=tb/chapter/glowmoth@p3 p=3 pdf=5 type=CREATURE traits=light,tool class=orc -->",
        "",
        "The lamp glows",
        "",
      ].join("\n"),
    );
  });

  it("[EXTRACT-022] two entries with the same heading path each get their own heading", async () => {
    const second = block({
      id: "tb/chapter/glowmoth@p3-2#rules-1",
      entry: "tb/chapter/glowmoth@p3-2",
      kind: "rules",
      text: "Other",
    });
    await writeBook(dir, result([GLOW, second]), ENTRY);
    const md = read(mdFiles()[0] ?? "");
    expect(md.split("\n## Glowmoth\n")).toHaveLength(3);
    expect(md).toContain("## Glowmoth\n<!-- id=tb/chapter/glowmoth@p3-2 ");
  });

  it("[EXTRACT-022] table cells keep their columns and a one-cell banner row is padded", async () => {
    const table = block({
      id: "t#table-1",
      entry: "tb/chapter/glowmoth@p3",
      kind: "table",
      cells: [["A", "B"], ["", "x"], ["Banner"]],
    });
    await writeBook(dir, result([table]), ENTRY);
    expect(read(mdFiles()[0] ?? "")).toContain(
      "| A | B |\n| --- | --- |\n|  | x |\n| Banner |  |",
    );
  });

  it("[EXTRACT-022] tables render as Markdown with escaped pipes", async () => {
    const table = block({
      id: "t#table-1",
      entry: "tb/chapter/glowmoth@p3",
      kind: "table",
      cells: [
        ["Name", "Use"],
        ["Banner", ""],
        ["a|b", "c"],
      ],
    });
    await writeBook(dir, result([GLOW, table]), ENTRY);
    const md = read(mdFiles()[0] ?? "");
    expect(md).toContain(
      "| Name | Use |\n| --- | --- |\n| Banner |  |\n| a\\|b | c |",
    );
  });

  it("[EXTRACT-022] a long section splits at level two", async () => {
    const big = "x".repeat(20000);
    const blocks = [
      block({
        id: "a#rules-1",
        entry: "e1",
        kind: "rules",
        headings: ["Chapter", "One"],
        text: big,
      }),
      block({
        id: "b#rules-1",
        entry: "e2",
        kind: "rules",
        headings: ["Chapter", "Two"],
        text: big,
      }),
      block({
        id: "c#rules-1",
        entry: "e3",
        kind: "rules",
        headings: ["Other", "Three"],
        text: "short",
      }),
    ];
    await writeBook(dir, result(blocks), ENTRY);
    expect(mdFiles()).toEqual([
      "01-chapter-one.md",
      "02-chapter-two.md",
      "03-other.md",
    ]);
  });

  it("[EXTRACT-022] toc lists pages and files", async () => {
    const intro = block({
      id: "tb/chapter#rules-1",
      entry: "tb/chapter",
      kind: "rules",
      headings: ["Chapter"],
      text: "Intro",
    });
    await writeBook(dir, result([GLOW, intro]), ENTRY);
    expect(read("toc.md")).toBe(
      `- Chapter — p3 (pdf 5) tb/chapter 01-chapter.md\n  - Glowmoth — p3 (pdf 5) tb/chapter/glowmoth@p3 01-chapter.md\n`,
    );
  });

  it("[EXTRACT-022] toc lists a level once, with the levels under it, when its section resumes after a box", async () => {
    const at = (id: string, headings: string[]): ReturnType<typeof block> =>
      block({
        id: `${id}#rules-1`,
        entry: id,
        kind: "rules",
        headings,
        text: "x",
      });
    const blocks = [
      at("tb/chapter", ["Chapter"]),
      at("tb/chapter/lamps", ["Chapter", "Lamps"]),
      at("tb/chapter/box", ["Chapter", "Box"]),
      at("tb/chapter/lamps", ["Chapter", "Lamps"]),
      at("tb/chapter/lamps/wicks", ["Chapter", "Lamps", "Wicks"]),
    ];
    await writeBook(dir, result(blocks), ENTRY);
    expect(
      read("toc.md")
        .split("\n")
        .map((l) => l.split(" — ")[0]),
    ).toEqual(["- Chapter", "  - Lamps", "    - Wicks", "  - Box", ""]);
  });

  it("[EXTRACT-022] normalizeForSearch straightens quotes and dashes", () => {
    expect(normalizeForSearch("It’s  A “foo” – − bar")).toBe(
      'it\'s a "foo" - - bar',
    );
  });
});
