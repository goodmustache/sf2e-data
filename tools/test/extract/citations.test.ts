// SPDX-License-Identifier: Apache-2.0
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  checkCitations,
  findCitations,
  formatProblem,
} from "../../extract/citations.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function db(): DatabaseSync {
  const d = new DatabaseSync(":memory:");
  d.exec(`CREATE TABLE books(id TEXT, title TEXT, kind TEXT, file TEXT);
CREATE TABLE entries(id TEXT PRIMARY KEY, book TEXT, name TEXT, aliases TEXT, headings TEXT, page TEXT, file TEXT, line INTEGER);
CREATE TABLE blocks(id TEXT PRIMARY KEY, book TEXT, title TEXT, entry TEXT, kind TEXT, page TEXT, pdf_page INTEGER, headings TEXT, class TEXT, needs_review INTEGER, file TEXT, line INTEGER);`);
  d.prepare("INSERT INTO books VALUES (?,?,?,?)").run(
    "fm",
    "Fixture Manual",
    "core",
    "fm/toc.md",
  );
  const ins = d.prepare("INSERT INTO entries VALUES (?,?,?,?,?,?,?,?)");
  const paths = [
    ["Hazard Appendix"],
    ["Hazard Appendix", "List of Hazards"],
    ["Hazard Appendix", "List of Hazards", "Glowmoth Swarm"],
  ];
  paths.forEach((h, i) =>
    ins.run(
      `fm/e${i}`,
      "fm",
      h.at(-1) ?? "",
      "[]",
      JSON.stringify(h),
      "1",
      "fm/a.md",
      i,
    ),
  );
  d.prepare("INSERT INTO blocks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
    "fm/b0#heading-1",
    "fm",
    "Fixture Manual",
    "fm/e0",
    "heading",
    "2",
    3,
    JSON.stringify(["Bestiary", "Moth"]),
    "orc",
    0,
    "fm/a.md",
    9,
  );
  return d;
}

function tmpFile(name: string, text: string): string {
  const d = mkdtempSync(join(tmpdir(), "cite-"));
  dirs.push(d);
  const p = join(d, name);
  writeFileSync(p, text);
  return p;
}

const GOOD =
  "Fixture Manual › Hazard Appendix › List of Hazards › Glowmoth Swarm";

describe("check-citations", () => {
  test("[EXTRACT-027] finds Rules lines in TS comments and Markdown", () => {
    const ts =
      "const a = 1;\n// Rules: Fixture Manual › Hazard Appendix › List of Hazards\n/* Rules: Fixture Manual › A › B */\n";
    expect(findCitations("x.ts", ts)).toEqual([
      {
        file: "x.ts",
        line: 2,
        book: "Fixture Manual",
        headings: ["Hazard Appendix", "List of Hazards"],
      },
      { file: "x.ts", line: 3, book: "Fixture Manual", headings: ["A", "B"] },
    ]);
    const md = "# T\n\nSee Rules: Fixture Manual › Chapter 1 › Rest.\n";
    expect(findCitations("x.md", md)).toEqual([
      {
        file: "x.md",
        line: 3,
        book: "Fixture Manual",
        headings: ["Chapter 1", "Rest"],
      },
    ]);
  });

  test("[EXTRACT-027] finds multi-line proto rules options", () => {
    const proto = `message M {\n  string a = 1 [(x) = {\n    rules: {\n      book: "Fixture Manual"\n      headings: [ "Hazard Appendix",\n        "List of Hazards" , "Glowmoth Swarm" ]\n    }\n  }];\n}\n`;
    expect(findCitations("m.proto", proto)).toEqual([
      {
        file: "m.proto",
        line: 3,
        book: "Fixture Manual",
        headings: ["Hazard Appendix", "List of Hazards", "Glowmoth Swarm"],
      },
    ]);
    const commas = 'rules: { book: "B", headings: ["X", "Y"], }';
    expect(findCitations("m.proto", commas)[0]?.headings).toEqual(["X", "Y"]);
  });

  test("[EXTRACT-027] a full every-level path is ok", () => {
    const f = tmpFile("a.ts", `// Rules: ${GOOD}\n`);
    expect(checkCitations([f], db())).toEqual({ ok: 1, problems: [] });
  });

  test("[EXTRACT-027] blocks rows also count", () => {
    const f = tmpFile("a.ts", "// Rules: Fixture Manual › Bestiary › Moth\n");
    expect(checkCitations([f], db()).ok).toBe(1);
  });

  test("[EXTRACT-027] a level-skipping path is no-path with the full path suggested", () => {
    const f = tmpFile(
      "a.ts",
      "// Rules: Fixture Manual › Hazard Appendix › Glowmoth Swarm\n",
    );
    const r = checkCitations([f], db());
    expect(r.ok).toBe(0);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({
      reason: "no-path",
      line: 1,
      suggestion: GOOD,
    });
    expect(formatProblem(r.problems[0]!)).toBe(
      `${f}:1 no-path Fixture Manual › Hazard Appendix › Glowmoth Swarm → ${GOOD}`,
    );
  });

  test("[EXTRACT-027] case-only difference reported as case", () => {
    const f = tmpFile(
      "a.md",
      "Rules: Fixture Manual › hazard appendix › List of hazards\n",
    );
    const r = checkCitations([f], db());
    expect(r.problems[0]).toMatchObject({
      reason: "case",
      suggestion: "Fixture Manual › Hazard Appendix › List of Hazards",
    });
  });

  test("[EXTRACT-027] unknown book", () => {
    const f = tmpFile("a.yaml", "note: Rules: Nope Book › A › B\n");
    const r = checkCitations([f], db());
    expect(r.problems).toEqual([
      {
        file: f,
        line: 1,
        citation: "Nope Book › A › B",
        reason: "unknown-book",
      },
    ]);
    expect(formatProblem(r.problems[0]!)).toBe(
      `${f}:1 unknown-book Nope Book › A › B`,
    );
  });

  test("[EXTRACT-027] directories recurse over known extensions and skip excluded dirs", () => {
    const d = mkdtempSync(join(tmpdir(), "cite-"));
    dirs.push(d);
    for (const sub of ["src", "node_modules", "gen", "dist", "raw"])
      mkdirSync(join(d, sub));
    const bad = "// Rules: Nope › A\n";
    writeFileSync(join(d, "src", "a.ts"), `// Rules: ${GOOD}\n`);
    writeFileSync(join(d, "src", "b.txt"), bad);
    for (const sub of ["node_modules", "gen", "dist", "raw"])
      writeFileSync(join(d, sub, "x.ts"), bad);
    expect(checkCitations([d], db())).toEqual({ ok: 1, problems: [] });
  });

  test("[EXTRACT-027] an unclosed proto list does not backtrack", () => {
    const items = Array.from({ length: 200 }, (_, i) => `"H${i}"`).join(" ");
    const start = performance.now();
    expect(
      findCitations("m.proto", `rules: { book: "B" headings: [ ${items} `),
    ).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test("[EXTRACT-027] many unclosed proto headers on one line stay linear", () => {
    const start = performance.now();
    expect(
      findCitations("m.proto", 'rules:{book:"B"headings:['.repeat(20000)),
    ).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test("[EXTRACT-027] a proto header after an unclosed one with different quoting is still found", () => {
    const text =
      'rules: { book: "B" headings: [ "x rules: { book: "B" headings: [ "y" ]';
    expect(findCitations("m.proto", text).map((c) => c.headings)).toEqual([
      ["y"],
    ]);
  });

  test("[EXTRACT-027] proto headings with escapes and a closing bracket inside a string", () => {
    const text = 'rules: { book: "B\\"q" headings: [ "A ] b", "C\\"D" ] }';
    expect(findCitations("m.proto", text)).toEqual([
      { file: "m.proto", line: 1, book: 'B"q', headings: ["A ] b", 'C"D'] },
    ]);
  });

  test("[EXTRACT-027] stacked trailing junk is stripped until nothing changes", () => {
    const text = [
      'const s = "Rules: Fixture Manual › A › B */",',
      "/* Rules: Fixture Manual › A › B. */",
      '<!-- Rules: Fixture Manual › A › B -->",',
      "f('Rules: Fixture Manual › A › B */');",
    ].join("\n");
    expect(findCitations("x.ts", text).map((c) => c.headings)).toEqual(
      Array(4).fill(["A", "B"]),
    );
  });

  test("[EXTRACT-027] docs/superpowers cycle records are not checked", () => {
    const d = mkdtempSync(join(tmpdir(), "cite-"));
    dirs.push(d);
    mkdirSync(join(d, "docs", "superpowers", "specs"), { recursive: true });
    writeFileSync(
      join(d, "docs", "superpowers", "specs", "a.md"),
      "Rules: Nope › A\n",
    );
    writeFileSync(join(d, "docs", "b.md"), `Rules: ${GOOD}\n`);
    expect(checkCitations([d], db())).toEqual({ ok: 1, problems: [] });
  });

  test("[EXTRACT-027] placeholders are skipped and trailing syntax is stripped", () => {
    const text = [
      "// Rules: <book> › <h> › …",
      'x = "Rules: Fixture Manual › A › B",',
      'f("Rules: Fixture Manual › A › B");',
      "| Rules: Fixture Manual › A › B | other |",
      "see `Rules: Fixture Manual › A › B` for more",
    ].join("\n");
    expect(findCitations("x.md", text).map((c) => c.headings)).toEqual(
      Array(4).fill(["A", "B"]),
    );
  });

  test("[EXTRACT-027] every Rules marker on a line is read; a placeholder is skipped and a real one found", () => {
    const line =
      "Rules: <book title> › <h> › …, e.g. Rules: Fixture Manual › A › B";
    expect(findCitations("x.md", line)).toEqual([
      { file: "x.md", line: 1, book: "Fixture Manual", headings: ["A", "B"] },
    ]);
    const two = "Rules: Fixture Manual › A › B. Rules: Fixture Manual › C";
    expect(
      findCitations("m.proto", 'rules: { book: "<b>" headings: [ "<h>" ] }'),
    ).toEqual([]);
    expect(findCitations("x.md", two).map((c) => c.headings)).toEqual([
      ["A", "B"],
      ["C"],
    ]);
  });

  test("[EXTRACT-027] test and tools/test of the sf2e-data repo are not walked", () => {
    const d = mkdtempSync(join(tmpdir(), "cite-"));
    dirs.push(d);
    mkdirSync(join(d, "test"));
    mkdirSync(join(d, "tools", "test"), { recursive: true });
    mkdirSync(join(d, "tools", "extract"), { recursive: true });
    writeFileSync(join(d, "tools", "extract", "books.yaml"), "books: []\n");
    writeFileSync(join(d, "test", "x.ts"), "// Rules: Nope › A\n");
    writeFileSync(join(d, "tools", "test", "x.ts"), "// Rules: Nope › A\n");
    writeFileSync(join(d, "tools", "ok.ts"), `// Rules: ${GOOD}\n`);
    expect(checkCitations([d], db())).toEqual({ ok: 1, problems: [] });
  });

  test("[EXTRACT-027] test folders of any other repo are walked", () => {
    const d = mkdtempSync(join(tmpdir(), "cite-"));
    dirs.push(d);
    mkdirSync(join(d, "packages", "builder", "test"), { recursive: true });
    mkdirSync(join(d, "test"));
    mkdirSync(join(d, "tools", "test"), { recursive: true });
    writeFileSync(
      join(d, "packages", "builder", "test", "x.ts"),
      "// Rules: Nope › A\n",
    );
    writeFileSync(join(d, "test", "y.ts"), `// Rules: ${GOOD}\n`);
    writeFileSync(join(d, "tools", "test", "z.ts"), "// Rules: Nope › B\n");
    const r = checkCitations([d], db());
    expect(r.ok).toBe(1);
    expect(r.problems.map((p) => p.file.slice(d.length + 1)).sort()).toEqual([
      "packages/builder/test/x.ts",
      "tools/test/z.ts",
    ]);
  });

  test("[EXTRACT-027] hidden dirs and symlinked dirs are skipped", () => {
    const d = mkdtempSync(join(tmpdir(), "cite-"));
    dirs.push(d);
    mkdirSync(join(d, ".hidden"));
    mkdirSync(join(d, "real"));
    writeFileSync(join(d, ".hidden", "x.ts"), "// Rules: Nope › A\n");
    writeFileSync(join(d, "real", "x.ts"), "// Rules: Nope › A\n");
    symlinkSync(join(d, "real"), join(d, "link"));
    expect(checkCitations([d], db()).problems).toHaveLength(1);
  });

  test("[EXTRACT-027] a book title differing only in case is reported as case", () => {
    const f = tmpFile(
      "a.md",
      `Rules: fixture manual › Hazard Appendix › List of Hazards\n`,
    );
    expect(checkCitations([f], db()).problems[0]).toMatchObject({
      reason: "case",
      suggestion: "Fixture Manual › Hazard Appendix › List of Hazards",
    });
  });

  test("[EXTRACT-027] a broken symlink is skipped", () => {
    const d = mkdtempSync(join(tmpdir(), "cite-"));
    dirs.push(d);
    symlinkSync(join(d, "missing.ts"), join(d, "dangling.ts"));
    writeFileSync(join(d, "a.ts"), `// Rules: ${GOOD}\n`);
    expect(checkCitations([d], db())).toEqual({ ok: 1, problems: [] });
  });
});
