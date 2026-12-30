// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { parse, stringify } from "yaml";
import { BUN, testEnv } from "../../../test/helpers/env.ts";
import { extractBook } from "../../extract/book.ts";
import {
  HEADER_COMMENT,
  loadConfig,
  settingsFor,
} from "../../extract/config.ts";
import {
  loadExpectations,
  loadTextExpectations,
  main,
  validateExpectations,
  verify,
  type Expectation,
} from "../../extract/verify.ts";
import { writeBook } from "../../extract/write/index.ts";
import type {
  Block,
  BookEntry,
  BooksConfig,
  ExcerptEntry,
  ProfileSettings,
  RunFn,
} from "../../extract/types.ts";
import { cleanupFixtures, taggedBook, writeFixture } from "../pdf-fixture.ts";
import { EXCERPT, pinsOf } from "./helpers-corpus.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const VERIFY_YAML = join(
  import.meta.dirname,
  "..",
  "..",
  "extract",
  "verify.yaml",
);
const VERIFY_TS = join(import.meta.dirname, "..", "..", "extract", "verify.ts");

const fixtureSettings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.96, chapterTabY: 0.95, footerY: 0.05 },
  footerFont: "Courier",
  styledHeadingFonts: ["FixtureHeading"],
  glyphFont: "Type3",
};
const base = loadConfig();
const config: BooksConfig = {
  ...base,
  profiles: { ...base.profiles, tagged: fixtureSettings },
};
const stubRun: RunFn = () =>
  Promise.resolve({ code: 0, stdout: "", stderr: "" });
const entry: BookEntry = {
  sha256: "0".repeat(64),
  id: "fixture-manual",
  title: "Fixture Manual",
  kind: "core",
  profile: "tagged",
};

let repo: string;
let corpus: string;
let blocks: Block[];
const glow = (): Block => {
  const b = blocks.find(
    (x) => x.kind === "heading" && x.headings.at(-1) === "Glowmoth Swarm",
  );
  if (b === undefined) throw new Error("fixture has no Glowmoth Swarm heading");
  return b;
};

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  spawnSync("git", ["-C", repo, "init", "-q", "-b", "main"], {
    env: testEnv(),
  });
  writeFileSync(join(repo, ".gitignore"), "raw/\n");
  corpus = join(repo, "raw", "corpus");
  const bookDir = join(corpus, entry.id);
  mkdirSync(join(bookDir, "img"), { recursive: true });
  const res = await extractBook({
    config,
    entry,
    settings: settingsFor(config, entry),
    pdfPath: writeFixture(taggedBook()),
    bookDir,
    overrides: [],
    run: stubRun,
    tessdata: "/tess",
  });
  await writeBook(bookDir, res, entry);
  blocks = res.blocks;
  writeFileSync(join(bookDir, "img", "p4.png"), "png");
  writeFileSync(
    join(corpus, "errata.jsonl"),
    `${JSON.stringify({ errata: "other-book/e1", target: glow().entry, primary: true, fuzzy: false })}\n`,
  );
  writeFileSync(
    join(corpus, "manifest.json"),
    JSON.stringify({
      generated: "",
      sources: [{ id: entry.id }, { id: "unbuilt-book" }],
      duplicates: [],
      unlinked: [],
      errors: [],
    }),
  );
  cleanupFixtures();
});
afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});
afterEach(() => {
  cleanupFixtures();
});

const good = (): Expectation => ({
  name: "glowmoth",
  book: "fixture-manual",
  find: "Glowmoth Swarm",
  kind: "heading",
  page: "2",
  pdfPage: 3,
  actions: ["two-actions"],
  headings: glow().headings,
  textSha: glow().textSha.slice(0, 8),
  erratum: "other-book/e1",
});

function writeBooks(path: string, reserved: string[][]): void {
  const doc = parse(
    readFileSync(
      join(import.meta.dirname, "..", "..", "extract", "books.yaml"),
      "utf8",
    ),
  ) as Record<string, unknown>;
  doc["reservedHeadings"] = ["Hazard Appendix"];
  doc["books"] = {
    [entry.sha256]: {
      id: entry.id,
      title: entry.title,
      kind: entry.kind,
      profile: entry.profile,
      reserved,
    },
  };
  writeFileSync(path, `${HEADER_COMMENT}\n${stringify(doc)}`);
}

describe("extract:verify", () => {
  it("[EXTRACT-028] verify.yaml holds only allowed keys", () => {
    const text = readFileSync(VERIFY_YAML, "utf8");
    expect(text.split("\n")[0]).toBe(HEADER_COMMENT);
    expect(validateExpectations(parse(text))).toEqual([]);
    expect(loadExpectations(VERIFY_YAML)).toBeInstanceOf(Array);
  });

  it("[EXTRACT-028] the schema rejects text keys, long strings, sentence punctuation and unknown kinds", () => {
    const problems = validateExpectations({
      expectations: [
        { name: "a", book: "b", id: "b/x#rules-1", contains: ["x"] },
        {
          name: "Two sentences. Here",
          book: "b",
          find: "Fine. Heading",
          text: "x",
        },
        {
          name: "z".repeat(121),
          book: "b",
          id: "i",
          kind: "prose",
          textSha: "xyz",
          ocr: false,
        },
        { book: "b" },
      ],
      extra: 1,
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        "document: unknown key extra",
        "expectations[0].contains: key not allowed",
        "expectations[1].name: sentence punctuation",
        "expectations[1].text: key not allowed",
        "expectations[2].name: longer than 120 characters",
        "expectations[2].kind: unknown block kind",
        "expectations[2].textSha: expected a hex prefix",
        "expectations[2].ocr: expected true",
        "expectations[3]: name is required",
        "expectations[3]: one of id or find is required",
      ]),
    );
    expect(problems.some((p) => p.startsWith("expectations[1].find"))).toBe(
      false,
    );
  });

  it("[EXTRACT-028] the schema accepts the caption kind", () => {
    expect(
      validateExpectations({
        expectations: [
          { name: "a", book: "b", id: "b/x#caption-1", kind: "caption" },
        ],
      }),
    ).toEqual([]);
  });

  it("[EXTRACT-028] the schema rejects an unquoted page and duplicate names", () => {
    const problems = validateExpectations({
      expectations: [
        { name: "a", book: "b", id: "i", page: 23 },
        { name: "a", book: "b", id: "j" },
      ],
    });
    expect(problems).toContain(
      "expectations[0].page: expected a quoted printed page string",
    );
    expect(problems).toContain("expectations[1].name: duplicate name a");
  });

  it("[EXTRACT-028] verify passes matching expectations, by find and by id, and checks image and ocr", () => {
    const byId: Expectation = {
      name: "by id",
      book: "fixture-manual",
      id: glow().id,
      headings: glow().headings,
    };
    const image: Expectation = {
      name: "img",
      book: "fixture-manual",
      id: blocks.find((b) => b.pdfPage === 4)?.id ?? "",
      image: true,
    };
    expect(verify(corpus, [good(), byId, image])).toEqual({
      passed: 3,
      failures: [],
    });
    const noImage = verify(corpus, [
      { name: "img3", book: "fixture-manual", id: glow().id, image: true },
    ]);
    expect(noImage.failures).toEqual(["img3: no page image for pdfPage 3"]);
    expect(
      verify(corpus, [
        { name: "ocr", book: "fixture-manual", id: glow().id, ocr: true },
      ]).failures,
    ).toEqual(["ocr: ocr expected true"]);
  });

  it("[EXTRACT-028] verify checks the last page of a block joined across pages", () => {
    expect(
      verify(corpus, [{ ...good(), name: "end", pageEnd: 4 }]).failures,
    ).toEqual(["end: pageEnd expected 4, got none"]);
    expect(
      validateExpectations({
        expectations: [{ name: "e", book: "b", find: "x", pageEnd: 0 }],
      }),
    ).toEqual(["expectations[0].pageEnd: expected a page number"]);
  });

  it("[EXTRACT-028] verify checks the number of variant lines", () => {
    expect(
      verify(corpus, [{ ...good(), name: "variants", variants: 2 }]).failures,
    ).toEqual(["variants: variants expected 2, got 0"]);
    expect(
      validateExpectations({
        expectations: [{ name: "v", book: "b", find: "x", variants: 0 }],
      }),
    ).toEqual(["expectations[0].variants: expected a variant count"]);
  });

  it("[EXTRACT-028] verify checks a block's class", () => {
    const wrong = glow().class === "reserved" ? "unknown" : "reserved";
    expect(
      verify(corpus, [
        { ...good(), class: glow().class },
        { ...good(), name: "class", class: wrong },
      ]),
    ).toEqual({
      passed: 1,
      failures: [`class: class expected ${wrong}, got ${glow().class}`],
    });
    const schema = (value: unknown): string[] =>
      validateExpectations({
        expectations: [{ name: "c", book: "b", find: "x", class: value }],
      });
    for (const c of ["orc", "reserved", "mixed", "unknown"])
      expect(schema(c)).toEqual([]);
    for (const c of ["lore", 1])
      expect(schema(c)).toEqual(["expectations[0].class: unknown class"]);
  });

  it("[EXTRACT-028] verify checks the table row an erratum links to", () => {
    const path = join(corpus, "errata.jsonl");
    const before = readFileSync(path, "utf8");
    const link = {
      errata: "other-book/e2",
      target: glow().id,
      primary: true,
      fuzzy: false,
    };
    writeFileSync(
      path,
      `${before}${JSON.stringify({ ...link, row: "Moth lamp" })}\n`,
    );
    try {
      const r = verify(corpus, [
        { ...good(), erratum: "other-book/e2" },
        { ...good(), erratum: "other-book/e2", row: "Moth lamp" },
        { ...good(), name: "row", erratum: "other-book/e2", row: "Moth net" },
        { ...good(), name: "no row", row: "Moth lamp" },
      ]);
      expect(r).toEqual({
        passed: 2,
        failures: [
          'row: erratum other-book/e2 is not linked to row "Moth net"',
          'no row: erratum other-book/e1 is not linked to row "Moth lamp"',
        ],
      });
    } finally {
      writeFileSync(path, before);
    }
    expect(
      validateExpectations({
        expectations: [
          { name: "a", book: "b", find: "x", erratum: "e", row: "Moth lamp" },
          { name: "b", book: "b", find: "x", row: "Moth lamp" },
          { name: "c", book: "b", find: "x", erratum: "e", row: "One. Two" },
        ],
      }),
    ).toEqual([
      "expectations[1]: row needs erratum",
      "expectations[2].row: sentence punctuation",
    ]);
  });

  it("[EXTRACT-028] verify reports a wrong page as a failure", () => {
    const r = verify(corpus, [
      { ...good(), name: "wrong page", page: "9" },
      good(),
    ]);
    expect(r.passed).toBe(1);
    expect(r.failures).toEqual(['wrong page: page expected "9", got "2"']);
  });

  it("[EXTRACT-028] verify reports a missing block, book, textSha prefix and erratum without corpus text", () => {
    const r = verify(corpus, [
      { name: "no entry", book: "fixture-manual", find: "Nothing Here" },
      { name: "no book", book: "absent", find: "x" },
      { ...good(), name: "sha", textSha: "ffffffff" },
      { ...good(), name: "erratum", erratum: "other-book/nope" },
    ]);
    expect(r.failures).toEqual([
      'no entry: no block for entry "Nothing Here" in fixture-manual',
      "no book: book absent is not built",
      expect.stringMatching(
        /^sha: textSha expected prefix ffffffff, got [0-9a-f]{8}$/,
      ),
      "erratum: erratum other-book/nope is not linked",
    ]);
    const corpusText = blocks
      .map((b) => b.text ?? "")
      .join(" ")
      .split(/\s+/)
      .filter((w) => w.length > 5);
    for (const f of r.failures)
      for (const w of corpusText) expect(f).not.toContain(w);
  });

  it("[EXTRACT-028] text expectations are read only from raw/verify/", () => {
    expect(loadTextExpectations(repo)).toEqual([]);
    try {
      mkdirSync(join(repo, "raw", "verify"), { recursive: true });
      writeFileSync(
        join(repo, "other.yaml"),
        "text: [{ name: x, id: y, contains: [z] }]\n",
      );
      expect(loadTextExpectations(repo)).toEqual([]);
      const target = blocks.find(
        (b) => b.kind === "rules" && (b.text ?? "").length > 0,
      );
      const phrase = (target?.text ?? "").split(/\s+/).slice(0, 2).join("  ");
      writeFileSync(
        join(repo, "raw", "verify", "text.yaml"),
        `text:\n  - name: phrase\n    id: ${target?.id ?? ""}\n    contains: ["${phrase}", "absent words"]\n`,
      );
      const text = loadTextExpectations(repo);
      expect(text).toHaveLength(1);
      expect(verify(corpus, [], text)).toEqual({
        passed: 0,
        failures: [`phrase: block ${target?.id ?? ""} lacks phrase #2`],
      });
      expect(
        verify(
          corpus,
          [],
          [{ name: "phrase", id: target?.id ?? "", contains: [phrase] }],
        ).failures,
      ).toEqual([]);
    } finally {
      rmSync(join(repo, "raw", "verify"), { recursive: true, force: true });
    }
  });

  it("[EXTRACT-028] a blank phrase or an empty contains list is a text expectation error", () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    try {
      mkdirSync(join(dir, "raw", "verify"), { recursive: true });
      for (const contains of ["[]", '["  "]']) {
        writeFileSync(
          join(dir, "raw", "verify", "text.yaml"),
          `text:\n  - { name: x, id: y, contains: ${contains} }\n`,
        );
        expect(() => loadTextExpectations(dir)).toThrow(/text.yaml/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("[EXTRACT-028] verify fails on a reserved prefix that matches no block of a built book", () => {
    const withReserved = (
      reserved: string[][],
      reservedHeadings: string[],
    ): BooksConfig => ({
      ...config,
      books: [
        { ...entry, reserved },
        { ...entry, id: "unbuilt-book", reserved: [["Nowhere"]] },
      ],
      reservedHeadings,
    });
    expect(
      verify(
        corpus,
        [],
        [],
        withReserved([["hazard  APPENDIX"]], ["Hazard Appendix"]),
      ),
    ).toEqual({ passed: 0, failures: [] });
    const r = verify(
      corpus,
      [],
      [],
      withReserved(
        [["Hazard Appendix"], ["Nowhere Chapter", "Deeper"]],
        ["Hazard Appendix", "Absent Lore"],
      ),
    );
    expect(r.failures).toEqual([
      "reserved:fixture-manual:Nowhere Chapter / Deeper",
      "reservedHeadings:Absent Lore",
    ]);
    expect(
      verify(
        corpus,
        [good()],
        [],
        withReserved([["Nowhere"]], ["Hazard Appendix"]),
      ),
    ).toEqual({ passed: 1, failures: ["reserved:fixture-manual:Nowhere"] });
  });

  it("[EXTRACT-028] verify fails on a notReserved prefix that matches no block of a built book", () => {
    const cfg: BooksConfig = {
      ...config,
      books: [
        {
          ...entry,
          notReserved: [["hazard  APPENDIX"], ["Nowhere Chapter", "Deeper"]],
        },
        { ...entry, id: "unbuilt-book", notReserved: [["Nowhere"]] },
      ],
      reservedHeadings: [],
    };
    expect(verify(corpus, [], [], cfg).failures).toEqual([
      "notReserved:fixture-manual:Nowhere Chapter / Deeper",
    ]);
  });

  it("[EXTRACT-028] a reservedHeadings level may appear in only one of the built books", () => {
    const other = join(corpus, "second-book");
    mkdirSync(other, { recursive: true });
    writeFileSync(
      join(other, "blocks.jsonl"),
      `${JSON.stringify({ ...blocks[0], headings: ["Other Lore"] })}\n`,
    );
    writeFileSync(
      join(corpus, "manifest.json"),
      JSON.stringify({
        generated: "",
        sources: [{ id: entry.id }, { id: "second-book" }],
        duplicates: [],
        unlinked: [],
        errors: [],
      }),
    );
    try {
      const cfg: BooksConfig = {
        ...config,
        books: [entry, { ...entry, id: "second-book" }],
        reservedHeadings: ["Hazard Appendix", "Other Lore"],
      };
      expect(verify(corpus, [], [], cfg).failures).toEqual([]);
    } finally {
      rmSync(other, { recursive: true, force: true });
      writeFileSync(
        join(corpus, "manifest.json"),
        JSON.stringify({
          generated: "",
          sources: [{ id: entry.id }, { id: "unbuilt-book" }],
          duplicates: [],
          unlinked: [],
          errors: [],
        }),
      );
    }
  });

  it("[EXTRACT-028] the bin reports an unmatched reserved prefix and exits 1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    try {
      const file = join(dir, "v.yaml");
      const books = join(dir, "books.yaml");
      writeFileSync(
        file,
        'expectations:\n  - { name: ok, book: fixture-manual, find: Glowmoth Swarm, page: "2" }\n',
      );
      const lines: string[] = [];
      const io = {
        out: (s: string) => {
          lines.push(s);
        },
      };
      const write = (reserved: string[][]): void => {
        writeBooks(books, reserved);
      };
      write([["Hazard Appendix"]]);
      expect(
        await main(
          [
            "--corpus",
            corpus,
            "--repo",
            repo,
            "--file",
            file,
            "--books",
            books,
          ],
          io,
        ),
      ).toBe(0);
      write([["Nowhere Chapter"]]);
      lines.length = 0;
      expect(
        await main(
          [
            "--corpus",
            corpus,
            "--repo",
            repo,
            "--file",
            file,
            "--books",
            books,
          ],
          io,
        ),
      ).toBe(1);
      expect(lines).toEqual([
        "reserved:fixture-manual:Nowhere Chapter",
        "verify: 1 passed, 1 failed",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("[EXTRACT-028] exit code 1 on any failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    try {
      const file = join(dir, "v.yaml");
      const books = join(dir, "books.yaml");
      writeBooks(books, [["Hazard Appendix"]]);
      const lines: string[] = [];
      const io = {
        out: (s: string) => {
          lines.push(s);
        },
      };
      writeFileSync(
        file,
        `expectations:\n  - { name: ok, book: fixture-manual, find: Glowmoth Swarm, page: "2" }\n`,
      );
      expect(
        await main(
          [
            "--corpus",
            corpus,
            "--repo",
            repo,
            "--file",
            file,
            "--books",
            books,
          ],
          io,
        ),
      ).toBe(0);
      expect(lines).toEqual(["verify: 1 passed, 0 failed"]);
      writeFileSync(
        file,
        `expectations:\n  - { name: ok, book: fixture-manual, find: Glowmoth Swarm, page: "2" }\n  - { name: bad, book: fixture-manual, find: Glowmoth Swarm, page: "7" }\n`,
      );
      lines.length = 0;
      expect(
        await main(
          [
            "--corpus",
            corpus,
            "--repo",
            repo,
            "--file",
            file,
            "--books",
            books,
          ],
          io,
        ),
      ).toBe(1);
      expect(lines).toEqual([
        'bad: page expected "7", got "2"',
        "verify: 1 passed, 1 failed",
      ]);
      lines.length = 0;
      expect(
        await main(["--repo", repo, "--file", file, "--books", books], io),
      ).toBe(1);
      expect(lines).toEqual([
        'bad: page expected "7", got "2"',
        "verify: 1 passed, 1 failed",
      ]);
      const r = spawnSync(
        BUN,
        [
          "--no-env-file",
          VERIFY_TS,
          "--corpus",
          corpus,
          "--repo",
          repo,
          "--file",
          file,
          "--books",
          books,
        ],
        { env: testEnv(), encoding: "utf8" },
      );
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("verify: 1 passed, 1 failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("extract:verify on an excerpt book", () => {
  const [mite, hymn] = EXCERPT as [ExcerptEntry, ExcerptEntry];
  const TABLE = [["a", "b"]];
  const book: BookEntry = {
    sha256: "1".repeat(64),
    id: "hymnal",
    title: "Fixture Hymnal",
    kind: "supplement",
    profile: "excerpt",
    entries: [
      { ...mite, ...pinsOf([["heading", "x"]]) },
      {
        ...hymn,
        ...pinsOf([
          ["heading", "x"],
          ["rules", "y"],
          ["table", "a b", TABLE],
        ]),
      },
    ],
  };
  const heading = (
    name: string,
    over: Partial<Block> = {},
  ): Partial<Block> => ({
    id: `hymnal/hymns/hymns/${name}#heading-1`,
    entry: `hymnal/hymns/hymns/${name}`,
    headings: ["Hymns", "Hymns", name],
    kind: "heading",
    entryType: "SPELL",
    level: "1",
    pdfPage: 2,
    text: "x",
    ...over,
  });
  const listed = (): Partial<Block>[] => [
    heading("Glow Mite"),
    heading("Lamp Hymn", { level: "3", pdfPage: 3 }),
    heading("Lamp Hymn", {
      level: "3",
      pdfPage: 4,
      kind: "rules",
      text: "y",
    }),
    heading("Lamp Hymn", {
      level: "3",
      pdfPage: 4,
      kind: "table",
      text: "a b",
      cells: TABLE,
    }),
  ];
  const DIFFERS = "entries:hymnal:Lamp Hymn differs from its listed blocks";
  const failuresOf = (rows: Partial<Block>[] | undefined): string[] => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    try {
      if (rows !== undefined) {
        mkdirSync(join(dir, "hymnal"));
        writeFileSync(
          join(dir, "hymnal", "blocks.jsonl"),
          rows.map((r) => `${JSON.stringify(r)}\n`).join(""),
        );
      }
      return verify(dir, [], [], {
        ...base,
        reservedHeadings: [],
        books: [book],
      }).failures;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("[EXTRACT-047] passes when the book holds its listed entries and nothing else, or isn't built", () => {
    expect(failuresOf(listed())).toEqual([]);
    expect(failuresOf(undefined)).toEqual([]);
  });

  it.each<[string, Partial<Block>]>([
    ["another entry", heading("Ash Veil")],
    [
      "a listed name under another path",
      heading("x", { headings: ["Hymns", "Glow Mite"] }),
    ],
    [
      "a level below a listed entry",
      heading("x", { headings: ["Hymns", "Hymns", "Glow Mite", "Verse"] }),
    ],
    ["another page", heading("Glow Mite", { pdfPage: 3 })],
    ["a run onto another page", heading("Glow Mite", { pageEnd: 3 })],
    ["another type", heading("Glow Mite", { entryType: "FEAT" })],
    ["another level", heading("Glow Mite", { level: "2" })],
  ])("[EXTRACT-047] a block of %s fails, by its entry id", (_, extra) => {
    expect(failuresOf([...listed(), extra])).toEqual([
      `entries:hymnal:${extra.entry} is not listed`,
    ]);
  });

  it("[EXTRACT-047] a listed entry with no heading block fails", () => {
    expect(failuresOf(listed().slice(1))).toEqual([
      "entries:hymnal:Glow Mite is missing",
    ]);
    expect(failuresOf([])).toHaveLength(2);
  });

  it("[EXTRACT-047] a listed entry with text but no heading block is missing", () => {
    const rows = listed();
    rows.splice(1, 1);
    expect(failuresOf(rows)).toEqual(["entries:hymnal:Lamp Hymn is missing"]);
  });

  it.each<[string, (rows: Partial<Block>[]) => void]>([
    ["an added", (rows) => rows.push({ ...rows[2], text: "z" })],
    ["a repeated", (rows) => rows.push({ ...rows[2] })],
    ["a removed", (rows) => rows.pop()],
    ["a moved", (rows) => rows.push(...rows.splice(2, 1))],
    ["a reworded", (rows) => (rows[2] = { ...rows[2], text: "Y" })],
    ["a reclassed", (rows) => (rows[2] = { ...rows[2], kind: "outcome" })],
    [
      "a table with changed cells and the same text",
      (rows) => (rows[3] = { ...rows[3], cells: [["a b"]] }),
    ],
  ])("[EXTRACT-047] %s block fails, naming the entry only", (_, change) => {
    const rows = listed();
    change(rows);
    expect(failuresOf(rows)).toEqual([DIFFERS]);
  });
});
