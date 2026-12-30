// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WARNING, main } from "../../extract/cli.ts";
import type { Block, Manifest } from "../../extract/types.ts";
import { renderReadme } from "../../extract/readme.ts";
import { buildCorpusDb } from "../../extract/write/sqlite.ts";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

let corpus = "";

const block = (book: string, n: number, over: Partial<Block> = {}): Block => ({
  id: `${book}/lamps#${n}`,
  book,
  headings: ["Gear", "Lamps"],
  entry: `${book}/lamps`,
  kind: "rules",
  page: "7",
  pdfPage: 9,
  text: "A brass lamp.",
  class: "orc",
  conf: 1,
  basis: "made up",
  textSha: "x",
  stage: "x",
  ...over,
});

const ALPHA: Block[] = [
  block("alpha", 1, { kind: "heading", text: "Lamps" }),
  block("alpha", 2, {
    text: 'A brass lamp\tsheds pale light\nacross the whole reading table. "\\\r',
    bbox: [1, 2, 3, 4],
  }),
  block("alpha", 3, {
    class: "reserved",
    text: "The velvet moth circles the lamp.",
  }),
  block("alpha", 4, {
    class: "mixed",
    text: "A velvet moth sleeps.",
    page: "8",
    pdfPage: 10,
  }),
  block("alpha", 5, {
    kind: "table",
    headings: ["Gear", "Tools", "Hand Tools"],
    entry: "alpha/hand-tools",
    text: undefined,
    cells: [
      ["Saw", "2"],
      ["Awl", "1"],
    ],
    page: null,
    pdfPage: 11,
  }),
];
const BETA: Block[] = [
  block("beta", 1, { text: "A brass kettle." }),
  block("beta", 2, {
    headings: ["Gear", "Hand"],
    entry: "beta/hand",
    text: "A glove #2.\u0001\b\f\u007f\u2028\u2029",
  }),
];
const ERRATA = {
  errata: "beta/errata-hand-tools-correction",
  target: "alpha/hand-tools",
  primary: true,
  fuzzy: false,
  row: "Saw",
};

beforeAll(async () => {
  corpus = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  for (const [book, blocks] of [
    ["alpha", ALPHA],
    ["beta", BETA],
  ] as const) {
    mkdirSync(join(corpus, book));
    writeFileSync(
      join(corpus, book, "blocks.jsonl"),
      blocks.map((b) => `${JSON.stringify(b)}\n`).join(""),
    );
  }
  writeFileSync(join(corpus, "errata.jsonl"), `${JSON.stringify(ERRATA)}\n`);
  await buildCorpusDb(corpus, {
    sources: [
      { id: "alpha", title: "Alpha Book", kind: "core", file: "a.pdf" },
      { id: "beta", title: "Beta Book", kind: "core", file: "b.pdf" },
    ],
  } as unknown as Manifest);
});

afterAll(() => rmSync(corpus, { recursive: true, force: true }));

async function cli(
  ...argv: string[]
): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await main(argv, { out: (s) => lines.push(s), corpus });
  return { code, lines };
}

const ids = (lines: string[]): string[] =>
  lines
    .filter((l) => /^\S+ p(\d+|\?) /.test(l))
    .map((l) => l.split(" ")[0] ?? "");

describe("corpus errata links to a table row", () => {
  it("[EXTRACT-023] errata, show and find print the row with the link", async () => {
    const line = `errata: ${ERRATA.errata} [primary] row "Saw"`;
    expect((await cli("errata", ERRATA.target)).lines).toEqual([
      `${ERRATA.errata} -> ${ERRATA.target} [primary] row "Saw"`,
    ]);
    expect((await cli("show", ERRATA.target)).lines.at(-1)).toBe(line);
    expect((await cli("find", "Hand Tools")).lines.at(-1)).toBe(line);
    for (const command of ["errata", "show"])
      expect(
        (await cli(command, ERRATA.target, "--json")).lines.join("\n"),
      ).toContain('"row": "Saw"');
  });
});

describe("corpus grep and find options", () => {
  it("[EXTRACT-041] grep -e groups results per phrase and says when one has none", async () => {
    const { code, lines } = await cli(
      "grep",
      "-e",
      "brass kettle",
      "-e",
      "copper",
      "-e",
      "reading table",
    );
    expect(code).toBe(0);
    expect(lines).toEqual([
      "== brass kettle",
      "beta/lamps#1 p7 class=orc",
      "A brass kettle.",
      "== copper",
      'no match for "copper"',
      "== reading table",
      "alpha/lamps#2 p7 class=orc",
      'A brass lamp\tsheds pale light\nacross the whole reading table. "\\\r',
    ]);
  });

  it("[EXTRACT-041] find -e groups entries and exits 1 only when no phrase matches", async () => {
    const some = await cli("find", "-e", "Hand Tools", "-e", "Anvil");
    expect(some.code).toBe(0);
    expect(some.lines[0]).toBe("== Hand Tools");
    expect(some.lines[1]).toBe("Rules: Alpha Book › Gear › Tools › Hand Tools");
    expect(some.lines.slice(-2)).toEqual(["== Anvil", 'no match for "Anvil"']);
    expect((await cli("find", "-e", "Anvil")).code).toBe(1);
    expect((await cli("grep", "-e", "zz")).code).toBe(0);
  });

  it("[EXTRACT-041] -e excludes a positional query", async () => {
    expect(await cli("grep", "brass", "-e", "lamp")).toEqual({
      code: 1,
      lines: ["give the query as arguments or with -e, not both"],
    });
  });

  it("[EXTRACT-041] --json with -e is one document of query and results", async () => {
    const { lines } = await cli("grep", "--json", "-e", "kettle", "-e", "zz");
    expect(JSON.parse(lines.join("\n"))).toMatchObject([
      { query: "kettle", results: [{ id: "beta/lamps#1" }] },
      { query: "zz", results: [] },
    ]);
  });

  it("[EXTRACT-041] --book limits grep and find, repeats, and applies before the limit", async () => {
    const one = await cli("grep", "brass", "--book", "beta", "--limit", "1");
    expect(ids(one.lines)).toEqual(["beta/lamps#1"]);
    // The beta block ranks first, so only a filter inside the query finds alpha.
    const other = await cli("grep", "brass", "--book", "alpha", "--limit", "1");
    expect(ids(other.lines)).toEqual(["alpha/lamps#2"]);
    const two = await cli(
      "grep",
      "brass",
      "--book",
      "beta",
      "--book",
      "Alpha Book",
    );
    expect(ids(two.lines).toSorted()).toEqual([
      "alpha/lamps#2",
      "beta/lamps#1",
    ]);
    const found = await cli("find", "Lamps", "--book", "beta", "--brief");
    expect(found.lines).toEqual([
      "beta/lamps p7 Rules: Beta Book › Gear › Lamps",
    ]);
  });

  it("[EXTRACT-041] --limit applies to find with a new option, per query", async () => {
    const rules = async (...args: string[]): Promise<number> =>
      (await cli("find", ...args, "--limit", "1")).lines.filter((l) =>
        l.includes("Rules:"),
      ).length;
    expect(await rules("-e", "Lamps", "-e", "Lamps")).toBe(2);
    expect(await rules("Lamps", "--brief")).toBe(1);
    expect(await rules("Lamps", "--width", "5")).toBe(1);
    expect(await rules("Lamps", "--book", "alpha", "--book", "beta")).toBe(1);
    expect(await rules("Lamps")).toBe(2);
  });

  it("[EXTRACT-041] --limit applies to grep -e per query", async () => {
    const { lines } = await cli(
      "grep",
      "-e",
      "brass",
      "-e",
      "lamp",
      "--limit",
      "1",
    );
    expect(ids(lines)).toHaveLength(2);
  });

  it("[EXTRACT-041] --book narrows find before an exact name is preferred", async () => {
    const all = await cli("find", "Hand", "--brief");
    expect(all.lines).toEqual(["beta/hand p7 Rules: Beta Book › Gear › Hand"]);
    const alpha = await cli("find", "Hand", "--book", "alpha", "--brief");
    expect(alpha.lines).toEqual([
      "alpha/hand-tools p? Rules: Alpha Book › Gear › Tools › Hand Tools",
    ]);
  });

  it("[EXTRACT-041] an unknown --book lists the books", async () => {
    expect(await cli("grep", "brass", "--book", "gamma")).toEqual({
      code: 1,
      lines: ['unknown book "gamma"; books: alpha, beta'],
    });
  });

  it("[EXTRACT-041] the warning prints once per run with a new option, before the first warned text", async () => {
    const { lines } = await cli("grep", "-e", "velvet moth", "-e", "circles");
    expect(lines.filter((l) => l === WARNING)).toHaveLength(1);
    expect(lines.indexOf(WARNING)).toBeLessThan(
      lines.findIndex((l) => l.includes("velvet") && !l.startsWith("==")),
    );
    const found = await cli("find", "Lamps", "--book", "alpha");
    expect(found.lines.filter((l) => l === WARNING)).toHaveLength(1);
    const cut = await cli("grep", "velvet moth", "--width", "100");
    expect(cut.lines.filter((l) => l === WARNING)).toHaveLength(1);
  });

  it("[EXTRACT-024] a plain query warns before each non-orc block", async () => {
    const { lines } = await cli("grep", "velvet moth");
    expect(lines.filter((l) => l === WARNING)).toHaveLength(2);
  });

  it("[EXTRACT-042] --width cuts each text line and nothing else", async () => {
    const { lines } = await cli("grep", "reading table", "--width", "12");
    expect(lines).toEqual([
      "alpha/lamps#2 p7 class=orc",
      "A brass lamp…\nacross the w…",
    ]);
    const json = await cli("grep", "kettle", "--width", "7", "--json");
    expect(JSON.parse(json.lines.join("\n"))).toMatchObject([
      { text: "A brass…" },
    ]);
  });

  it("[EXTRACT-042] --width cuts the text of an entry's blocks under find", async () => {
    const plain = await cli("find", "Hand Tools", "--width", "3");
    expect(plain.lines.at(-2)).toBe("Saw…\nAwl…");
    expect(plain.lines.at(-1)).toBe(
      `errata: ${ERRATA.errata} [primary] row "Saw"`,
    );
    const json = await cli("find", "Hand Tools", "--width", "3", "--json");
    expect(JSON.parse(json.lines.join("\n"))).toMatchObject([
      { blocks: [{ text: "Saw…\nAwl…" }] },
    ]);
  });

  it("[EXTRACT-042] --brief prints id, page and Rules line, without text or warning", async () => {
    const grep = await cli("grep", "velvet moth sleeps", "--brief");
    expect(grep.lines).toEqual([
      "alpha/lamps#4 p8 Rules: Alpha Book › Gear › Lamps",
    ]);
    const find = await cli("find", "-e", "Hand Tools", "--brief", "--json");
    expect(JSON.parse(find.lines.join("\n"))).toEqual([
      {
        query: "Hand Tools",
        results: [
          {
            id: "alpha/hand-tools",
            page: null,
            rules: "Rules: Alpha Book › Gear › Tools › Hand Tools",
          },
        ],
      },
    ]);
  });

  it("[EXTRACT-042] --limit on a command that does not take it exits 1", async () => {
    for (const [command, arg] of [
      ["show", "alpha/lamps"],
      ["page", "alpha"],
      ["cite", "alpha/lamps"],
      ["errata", "alpha/hand-tools"],
      ["check-citations", "."],
    ] as const)
      expect(await cli(command, arg, "--limit", "1")).toEqual({
        code: 1,
        lines: [`${command} does not take --limit`],
      });
  });

  it("[EXTRACT-042] a bad or missing option value, or an option on the wrong command, exits 1", async () => {
    for (const [argv, message] of [
      [["grep", "a", "--width", "0"], "--width needs a positive integer"],
      [["grep", "-e"], "-e needs a value"],
      [["grep", "-e", " "], "-e needs a value"],
      [["grep", "a", "--book"], "--book needs a value"],
      [["cite", "alpha/lamps", "--brief"], "cite does not take --brief"],
      [["grep", "a", "--kind", "rules"], "grep does not take --kind"],
    ] as const)
      expect(await cli(...argv)).toEqual({ code: 1, lines: [message] });
  });
});

describe("names inherited by objects", () => {
  const NAMES = ["constructor", "__proto__"];

  it("[EXTRACT-024] are ordinary queries, ids and unknown commands", async () => {
    for (const name of NAMES) {
      expect(await cli("grep", name)).toEqual({ code: 0, lines: [] });
      expect(await cli("grep", name, "lamp")).toEqual({ code: 0, lines: [] });
      expect(await cli("find", name)).toEqual({
        code: 1,
        lines: [`no entry named "${name}"`],
      });
      expect(await cli("show", name)).toEqual({
        code: 1,
        lines: [`no block or entry "${name}"`],
      });
      const unknown = await cli(name, "lamp");
      expect(unknown.code).toBe(1);
      expect(unknown.lines[0]).toMatch(/^usage: corpus /);
    }
  });

  it("[EXTRACT-044] are unknown books, kinds and fields", async () => {
    for (const name of NAMES)
      for (const [argv, message] of [
        [["blocks", name], `unknown book "${name}"; books: alpha, beta`],
        [["blocks", "beta", "--kind", name], `unknown kind "${name}"`],
        [["blocks", "beta", "--fields", name], `unknown field "${name}"`],
      ] as const) {
        const { code, lines } = await cli(...argv);
        expect(code).toBe(1);
        expect(lines[0]).toContain(message);
      }
  });
});

describe("corpus blocks", () => {
  it("[EXTRACT-003] the corpus README states each command's usage", () => {
    const readme = renderReadme({ sources: [] } as unknown as Manifest);
    expect(readme).toContain("`bun run corpus blocks <book>`");
    expect(readme).toContain("`bun run corpus cite <id>`");
    expect(readme).toContain("`bun run corpus check-citations <path>`");
  });

  it("[EXTRACT-043] prints one escaped tab-separated line per block", async () => {
    const { code, lines } = await cli("blocks", "beta");
    expect(code).toBe(0);
    expect(lines).toEqual([
      "beta/lamps#1\trules\t7\torc\tA brass kettle.",
      "beta/lamps#2\trules\t7\torc\tA glove #2.\\u0001\\b\\f\\u007f\\u2028\\u2029",
    ]);
    const all = await cli(
      "blocks",
      "alpha",
      "--fields",
      "id,pdfPage,page,headings,bbox,text",
    );
    expect(all.lines).toContain(WARNING);
    expect(all.lines).toContain(
      'alpha/lamps#2\t9\t7\tGear › Lamps\t1,2,3,4\torc\tA brass lamp\\tsheds pale light\\nacross the whole reading table. \\"\\\\\\r',
    );
    expect(all.lines).toContain(
      "alpha/lamps#5\t11\t?\tGear › Tools › Hand Tools\t\torc\tSaw | 2\\nAwl | 1",
    );
  });

  it("[EXTRACT-043] filters by PDF page, printed page, heading text, entry and kind", async () => {
    const only = async (...args: string[]): Promise<string[]> =>
      (await cli("blocks", "Alpha Book", "--fields", "id", ...args)).lines.map(
        (l) => l.slice("alpha/lamps#".length),
      );
    expect(await only("--pdf-page", "10")).toEqual(["4"]);
    expect(await only("--pdf-page", "10-11")).toEqual(["4", "5"]);
    expect(await only("--page", "8")).toEqual(["4"]);
    expect(await only("--heading", "tools › hand")).toEqual(["5"]);
    expect(await only("--entry", "Hand Tools")).toEqual(["5"]);
    expect(await only("--entry", "alpha/hand-tools")).toEqual(["5"]);
    expect(await only("--kind", "heading")).toEqual(["1"]);
    expect(await only("--kind", "rules", "--page", "8")).toEqual(["4"]);
    expect(await only("--limit", "2")).toEqual(["1", "2"]);
  });

  it("[EXTRACT-043] matches filter text literally, not as a pattern", async () => {
    expect(await cli("blocks", "alpha", "--heading", "gear.*")).toEqual({
      code: 1,
      lines: ['no blocks match in "alpha"'],
    });
  });

  it("[EXTRACT-044] the warning prints once, only when warned text is printed", async () => {
    const warned = await cli("blocks", "alpha");
    expect(warned.lines.filter((l) => l === WARNING)).toHaveLength(1);
    expect(warned.lines[0]).toBe(WARNING);
    const noText = await cli("blocks", "alpha", "--fields", "id,kind");
    expect(noText.lines).not.toContain(WARNING);
  });

  it("[EXTRACT-044] class is printed with the text", async () => {
    const tsv = await cli("blocks", "alpha", "--fields", "id,text");
    expect(tsv.lines).toContain(
      "alpha/lamps#3\treserved\tThe velvet moth circles the lamp.",
    );
    const json = await cli(
      "blocks",
      "alpha",
      "--page",
      "8",
      "--fields",
      "id,text",
      "--json",
    );
    expect(JSON.parse(json.lines.join("\n"))).toEqual([
      {
        id: "alpha/lamps#4",
        class: "mixed",
        text: "A velvet moth sleeps.",
        warning: WARNING,
      },
    ]);
    const orc = await cli("blocks", "beta", "--fields", "id", "--limit", "1");
    expect(orc.lines).toEqual(["beta/lamps#1"]);
  });

  it("[EXTRACT-044] --width cuts the text field and --json keeps the fields", async () => {
    const cut = await cli("blocks", "beta", "--fields", "text", "--width", "7");
    expect(cut.lines).toEqual(["orc\tA brass…", "orc\tA glove…"]);
    const tabbed = await cli(
      "blocks",
      "alpha",
      "--fields",
      "text",
      "--width",
      "14",
    );
    expect(tabbed.lines).toContain("orc\tA brass lamp\\ts…");
    const mixed = await cli("blocks", "alpha", "--page", "7", "--json");
    expect(
      (JSON.parse(mixed.lines.join("\n")) as object[]).map(
        (r) => "warning" in r,
      ),
    ).toEqual([false, false, true]);
    const json = await cli("blocks", "alpha", "--page", "8", "--json");
    expect(JSON.parse(json.lines.join("\n"))).toEqual([
      {
        id: "alpha/lamps#4",
        kind: "rules",
        page: "8",
        class: "mixed",
        text: "A velvet moth sleeps.",
        warning: WARNING,
      },
    ]);
  });

  it("[EXTRACT-044] an unknown book, kind or field lists the valid ones", async () => {
    expect(await cli("blocks", "gamma")).toEqual({
      code: 1,
      lines: ['unknown book "gamma"; books: alpha, beta'],
    });
    const kind = await cli("blocks", "alpha", "--kind", "prose");
    expect(kind.code).toBe(1);
    expect(kind.lines[0]).toMatch(
      /^unknown kind "prose"; kinds: heading, rules, .*caption$/,
    );
    expect(await cli("blocks", "alpha", "--fields", "id,colour")).toEqual({
      code: 1,
      lines: [
        'unknown field "colour"; fields: id, kind, page, pdfPage, class, headings, bbox, text',
      ],
    });
  });

  it("[EXTRACT-044] a missing book, a stray argument or a bad page range exits 1", async () => {
    expect((await cli("blocks")).lines[0]).toMatch(/^usage: corpus blocks/);
    expect(await cli("blocks", "alpha", "--headng", "x")).toEqual({
      code: 1,
      lines: ['unexpected argument "--headng"'],
    });
    for (const range of ["x", "3-1", "0", "1-2-3"])
      expect(await cli("blocks", "alpha", "--pdf-page", range)).toEqual({
        code: 1,
        lines: ["--pdf-page needs a page or a range a-b"],
      });
  });
});
