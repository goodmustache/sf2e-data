// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "../../../test/helpers/env.ts";
import { main } from "../../aon-check/cli.ts";
import { compareItem } from "../../aon-check/compare.ts";
import { fetchPages, type Net } from "../../aon-check/fetch.ts";
import {
  errataFor,
  loadItem,
  NotInCorpus,
  refContext,
} from "../../aon-check/item.ts";
import {
  fillPlaceholders,
  locate,
  type Located,
  pageNames,
} from "../../aon-check/locate.ts";
import { normalizeLabel } from "../../aon-check/normalize.ts";
import { parsePage } from "../../aon-check/page.ts";
import { parseList, parsePageUrl } from "../../aon-check/pairs.ts";
import {
  blockStates,
  details,
  staleBlocks,
  summary,
  writeDifferences,
  writeResults,
} from "../../aon-check/report.ts";
import type {
  BlockResult,
  BookItem,
  ItemResult,
  PageModel,
  PageResult,
  PageUrl,
  Pair,
  ResultName,
} from "../../aon-check/types.ts";
import { readBlocksFile } from "../../extract/blocks.ts";
import { loadReservedTerms } from "../../reserved.ts";
import { HOSTILE_NAME, tempTree } from "../helpers.ts";

vi.mock("../../aon-check/compare.ts");
vi.mock("../../aon-check/fetch.ts");
vi.mock("../../aon-check/item.ts", async (original) => ({
  ...(await original<typeof import("../../aon-check/item.ts")>()),
  errataFor: vi.fn<typeof errataFor>(),
  loadItem: vi.fn<typeof loadItem>(),
  refContext: vi.fn<typeof refContext>(),
}));
vi.mock("../../aon-check/locate.ts");
vi.mock("../../aon-check/normalize.ts");
vi.mock("../../aon-check/page.ts");
vi.mock("../../aon-check/pairs.ts");
vi.mock("../../aon-check/report.ts");
vi.mock("../../extract/blocks.ts", { spy: true });
vi.mock("../../reserved.ts", async (original) => ({
  ...(await original<typeof import("../../reserved.ts")>()),
  loadReservedTerms: vi.fn<typeof loadReservedTerms>(),
}));

// Tests here start git, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const url = (key: string): PageUrl => ({
  href: `https://2e.aonsrd.com/${key}`,
  key,
});
const GLOW = url("feats/1-glow");
const HUM = url("feats/2-hum");
const ACTION = url("actions/3-flicker");

const itemOf = (id: string): BookItem => ({
  id,
  book: id.split("/")[0]!,
  bookTitle: "Invented Manual",
  name: "Glow",
  actions: "",
  blocks: [
    {
      block: { id: `${id}#h`, class: "orc", textSha: "s0" },
      text: "GLOW",
      heading: { name: "Glow", actions: "", depth: 1 },
    },
    {
      block: { id: `${id}#b`, class: "orc", textSha: "s1" },
      text: "You glow like Zorblax.",
    },
  ] as BookItem["blocks"],
  children: [],
  byBlock: false,
});

const model = (page: PageUrl, clarifications: string[] = []): PageModel => ({
  url: page,
  segments: [],
  clarifications,
});

const part = (): Located => ({
  heading: { name: "Glow", actions: "", depth: 1 },
  segments: [{ kind: "paragraph", text: "You glow." }],
  notes: [],
});

/** The comparison of an item with the part `used` of a page. */
const compared = (
  item: BookItem,
  used: Located | undefined,
  results: ResultName[] = ["match", "match"],
): ItemResult => ({
  id: item.id,
  confirmed: results.every((r) => r === "match" || r === "match-ref"),
  results: results.map((result, i): BlockResult => ({
    item: item.id,
    block: item.blocks[i]!.block.id,
    result,
  })),
  notes: used?.notes ?? [],
  clarifications: [],
});

const fetched = (urls: PageUrl[]): Map<string, PageResult> =>
  new Map(
    urls.map((u) => [
      u.key,
      { page: { url: u, fetchedOn: "2026-01-01", html: "" } },
    ]),
  );

const request = vi.fn<Net["request"]>();

/** A main checkout with a list, and what `main` printed. */
function checkout(ignore = "raw/\n"): {
  root: string;
  list: string;
  out: string[];
  err: string[];
  run: (argv: string[], cwd?: string) => Promise<0 | 1 | 2>;
} {
  const root = realpathSync(
    tempTree({ ".gitignore": ignore, "raw/aon/lists/a.yaml": "the list" }),
  );
  execFileSync("git", ["init", "-q", root], { env: testEnv() });
  const out: string[] = [];
  const err: string[] = [];
  return {
    root,
    list: join(root, "raw", "aon", "lists", "a.yaml"),
    out,
    err,
    run: (argv, cwd = root) =>
      main(argv, {
        out: (s) => out.push(s),
        err: (s) => err.push(s),
        cwd,
        net: { request },
      }),
  };
}

const list = (...pairs: Pair[]): void => {
  vi.mocked(parseList).mockReturnValue(pairs);
};
const writeBlocks = (root: string, text: string, book = "manual"): void => {
  mkdirSync(join(root, "raw", "corpus", book), { recursive: true });
  writeFileSync(join(root, "raw", "corpus", book, "blocks.jsonl"), text);
};
/** Fails like a parser that quotes the file it reads. */
const quoting = (): never => {
  throw new SyntaxError("Unexpected identifier Zorblax");
};
/** The function that `main` gives `parseList` for a corpus of these blocks. */
async function knownIn(
  c: ReturnType<typeof checkout>,
  blocks: { id: string; entry: string }[],
): Promise<(id: string) => boolean> {
  writeBlocks(c.root, blocks.map((b) => JSON.stringify(b)).join("\n"));
  await c.run(["--list", c.list]);
  return vi.mocked(parseList).mock.calls[0]![1]!;
}
/** The items that `main` reported. */
const reported = (): ItemResult[] => vi.mocked(summary).mock.calls[0]![0];
/** The items that `main` stored, over all books. */
const stored = (): ItemResult[] =>
  vi.mocked(writeResults).mock.calls.flatMap(([, , items]) => items);

beforeEach(() => {
  vi.resetAllMocks();
  request.mockRejectedValue(new Error("no test makes a request"));
  vi.mocked(parsePageUrl).mockImplementation((text) => {
    if (!text.startsWith("https://2e.aonsrd.com/"))
      throw new Error(`refused address ${text}`);
    return url(text.slice("https://2e.aonsrd.com/".length));
  });
  list({ id: "manual/glow", urls: [GLOW] });
  vi.mocked(loadItem).mockImplementation((_, id) => {
    if (id.includes("unknown"))
      throw new NotInCorpus(`"${id}" isn't in the corpus`);
    return itemOf(id);
  });
  vi.mocked(refContext).mockReturnValue({ titles: [], headings: new Set() });
  vi.mocked(errataFor).mockReturnValue([]);
  vi.mocked(fetchPages).mockImplementation((_, urls) =>
    Promise.resolve({ pages: fetched(urls) }),
  );
  vi.mocked(parsePage).mockImplementation((page) =>
    Promise.resolve(model(page.url)),
  );
  vi.mocked(locate).mockReturnValue([part()]);
  vi.mocked(pageNames).mockReturnValue(["Hum"]);
  vi.mocked(normalizeLabel).mockImplementation((text) => text.toLowerCase());
  vi.mocked(fillPlaceholders).mockImplementation((segments) => ({
    segments,
    notes: [],
    unused: [],
  }));
  vi.mocked(compareItem).mockImplementation((item, [first]) => ({
    result: compared(item, first),
    used: 0,
  }));
  vi.mocked(blockStates).mockImplementation((item) => ({
    [`${item.id}#state`]: "s2",
  }));
  vi.mocked(staleBlocks).mockReturnValue([]);
  vi.mocked(summary).mockReturnValue(["the summary"]);
  vi.mocked(details).mockReturnValue(["the details"]);
  vi.mocked(loadReservedTerms).mockReturnValue({
    terms: [
      { term: "Zorblax", allowAsName: false },
      { term: "Quibnar", allowAsName: true },
    ],
    issues: [],
  });
});

describe("the arguments [AON-001]", () => {
  it.each([
    ["nothing", []],
    ["an unknown option", ["--fast", "--list", "LIST"]],
    ["both modes", ["--list", "LIST", "--refresh", "--offline"]],
    ["a list without its file", ["--list"]],
    ["an option as the list's file", ["--list", "--show"]],
    ["two lists", ["--list", "LIST", "--list", "LIST"]],
    ["a list beside an id", ["--list", "LIST", "manual/glow", GLOW.href]],
    ["an id without an address", ["manual/glow"]],
  ])("refuses %s before anything is read", async (_, argv) => {
    const c = checkout();
    const args = argv.map((a) => (a === "LIST" ? c.list : a));
    expect(await c.run(args)).toBe(2);
    expect(c.err.join("\n")).toContain("usage: aon-check");
    expect(parseList).not.toHaveBeenCalled();
    expect(fetchPages).not.toHaveBeenCalled();
  });

  it("escapes an unknown option", async () => {
    const c = checkout();
    expect(await c.run([`--${HOSTILE_NAME}`])).toBe(2);
    expect(c.err.join("\n")).not.toContain(HOSTILE_NAME);
  });

  it.each([
    ["cache", []],
    ["refresh", ["--refresh"]],
    ["offline", ["--offline"]],
  ])("reads pages in mode %s", async (mode, extra) => {
    const c = checkout();
    expect(await c.run(["--list", c.list, ...extra])).toBe(0);
    expect(vi.mocked(fetchPages).mock.calls[0]![2]).toBe(mode);
  });

  it("checks a single id with its addresses like a list", async () => {
    const c = checkout();
    expect(await c.run(["manual/glow", GLOW.href, ACTION.href])).toBe(0);
    expect(parseList).not.toHaveBeenCalled();
    expect(vi.mocked(fetchPages).mock.calls[0]![1]).toEqual([GLOW, ACTION]);
    expect(stored().map((i) => i.id)).toEqual(["manual/glow"]);
  });

  it("names every bad argument of a single id", async () => {
    const c = checkout();
    expect(await c.run(["manual/unknown", "ftp://one", "ftp://two"])).toBe(2);
    expect(c.err.join("\n")).toMatch(
      /ftp:\/\/one[^]*ftp:\/\/two[^]*manual\/unknown/,
    );
    expect(fetchPages).not.toHaveBeenCalled();
  });
});

describe("the list [AON-001]", () => {
  it("refuses a bad list before the first request", async () => {
    vi.mocked(parseList).mockImplementation(() => {
      throw new Error("item 1: no urls");
    });
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(vi.mocked(parseList).mock.calls[0]![0]).toBe("the list");
    expect(c.err.join("\n")).toContain("item 1: no urls");
    expect(fetchPages).not.toHaveBeenCalled();
  });

  it("looks up every id before the first request and names each unknown one", async () => {
    list(
      { id: "manual/unknown-a", urls: [GLOW] },
      { id: "manual/glow", urls: [GLOW] },
      { id: "manual/unknown-b", urls: [HUM] },
    );
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(c.err).toEqual([
      ["a", "b"]
        .map((x) => `"manual/unknown-${x}" isn't in the corpus`)
        .join("\n"),
    ]);
    expect(fetchPages).not.toHaveBeenCalled();
    expect(writeResults).not.toHaveBeenCalled();
  });

  it("tells the list's check which ids the corpus has, reading each book once", async () => {
    const c = checkout();
    const known = await knownIn(c, [
      { id: "manual/glow#rules-1", entry: "manual/glow" },
      { id: "manual/hum#rules-1", entry: "manual/hum" },
    ]);
    expect(
      [
        "manual/glow",
        "manual/hum#rules-1",
        "manual/buzz",
        "manual",
        "atlas/glow",
        "atlas/hum",
        "../corpus/manual/glow",
        "",
      ].map(known),
    ).toEqual([true, true, false, false, false, false, false, false]);
    expect(vi.mocked(readBlocksFile).mock.calls.map(([path]) => path)).toEqual(
      ["manual", "atlas"].map((b) =>
        join(c.root, "raw", "corpus", b, "blocks.jsonl"),
      ),
    );
  });

  it("names the book, and none of its text, when its blocks can't be read", async () => {
    const c = checkout();
    vi.mocked(parseList).mockImplementation((_, known) => {
      known!("manual/glow");
      return [];
    });
    writeBlocks(c.root, "Zorblax");
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(c.err.join("\n")).toContain("raw/corpus/manual/blocks.jsonl");
    expect(c.err.join("\n")).not.toContain("Zorblax");
    expect(fetchPages).not.toHaveBeenCalled();
  });

  it("refuses a list outside raw/aon/lists/ and one that doesn't exist [AON-003]", async () => {
    const c = checkout();
    writeFileSync(join(c.root, "a.yaml"), "the list");
    expect(await c.run(["--list", "a.yaml"])).toBe(2);
    expect(await c.run(["--list", "raw/aon/lists/none.yaml"])).toBe(2);
    expect(parseList).not.toHaveBeenCalled();
    expect(await c.run(["--list", "raw/aon/lists/a.yaml"])).toBe(0);
  });

  it("refuses a link in raw/aon/lists/ to a file outside it [AON-003]", async () => {
    const c = checkout();
    writeFileSync(join(c.root, "a.yaml"), "the list");
    symlinkSync(
      join(c.root, "a.yaml"),
      join(c.root, "raw", "aon", "lists", "link.yaml"),
    );
    expect(await c.run(["--list", "raw/aon/lists/link.yaml"])).toBe(2);
    expect(parseList).not.toHaveBeenCalled();
  });

  it("refuses an unreadable list of Reserved terms before the first request [AON-009]", async () => {
    vi.mocked(loadReservedTerms).mockReturnValue({
      terms: [],
      issues: [{ path: "reserved-terms.yaml", message: "invalid: Zorblax" }],
    });
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(c.err.join("\n")).toContain("reserved-terms.yaml");
    expect(c.err.join("\n")).not.toContain("Zorblax");
    expect(fetchPages).not.toHaveBeenCalled();
  });
});

describe("a local file that can't be read [AON-009]", () => {
  const refused = async (
    c: ReturnType<typeof checkout>,
    argv = ["--list", c.list],
  ): Promise<string> => {
    expect(await c.run(argv)).toBe(2);
    expect(fetchPages).not.toHaveBeenCalled();
    const said = c.err.join("\n");
    expect(said).not.toContain("Zorblax");
    return said;
  };

  it("is named when the list isn't YAML", async () => {
    vi.mocked(parseList).mockImplementation(() => {
      throw new Error("the list is not valid YAML: Zorblax", {
        cause: new SyntaxError("Zorblax"),
      });
    });
    expect(await refused(checkout())).toMatch(/lists\/a\.yaml.*YAML/);
  });

  it.each([
    ["isn't JSON", "Zorblax", loadItem],
    ["isn't JSON", "Zorblax", refContext],
    ["holds a line that is no block", "null", loadItem],
    ["holds a line that is no block", "{}", refContext],
  ])(
    "is named when a book %s (%s), also one that no entry is from",
    async (_, text, reader) => {
      const c = checkout();
      writeBlocks(c.root, "");
      writeBlocks(c.root, text, "atlas");
      vi.mocked<(...args: never[]) => unknown>(reader).mockImplementation(
        quoting,
      );
      const said = await refused(c, ["manual/glow", GLOW.href]);
      expect(said).toContain("raw/corpus/atlas/blocks.jsonl");
      expect(said).not.toContain("manual/blocks");
    },
  );

  it("is looked for in the whole corpus when every book can be read", async () => {
    vi.mocked(refContext).mockImplementation(quoting);
    const c = checkout();
    expect(await refused(c)).toContain("raw/corpus");
  });

  it("is named for the errata, which are read before the first request", async () => {
    vi.mocked(errataFor).mockImplementation(quoting);
    expect(await refused(checkout())).toContain("raw/corpus/errata.jsonl");
  });

  it("keeps a message that a reader wrote itself", async () => {
    vi.mocked(errataFor).mockImplementation(() => {
      throw new Error("the corpus has no errata.jsonl to read");
    });
    expect(await refused(checkout())).toContain("has no errata.jsonl");
  });

  it("is named for the Reserved terms", async () => {
    vi.mocked(loadReservedTerms).mockImplementation(quoting);
    expect(await refused(checkout())).toContain("reserved-terms.yaml");
  });

  it("is named for the stored results of any book, before the first request", async () => {
    const c = checkout();
    mkdirSync(join(c.root, "raw", "aon", "results"));
    writeFileSync(join(c.root, "raw", "aon", "results", "atlas.jsonl"), "");
    vi.mocked(staleBlocks).mockImplementation((_, __, book) =>
      book === "atlas" ? quoting() : [],
    );
    expect(await refused(c)).toContain("raw/aon/results/atlas.jsonl");
  });

  describe("in a stored line", () => {
    const line = {
      id: "atlas/zorblax",
      confirmed: false,
      results: [{ item: "atlas/zorblax", result: "no-page" }],
      notes: [],
      clarifications: [],
    };
    const storing = (...lines: unknown[]): ReturnType<typeof checkout> => {
      const c = checkout();
      const dir = join(c.root, "raw", "aon", "results");
      mkdirSync(dir);
      const text = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
      writeFileSync(join(dir, "atlas.jsonl"), text);
      return c;
    };

    it.each<[string, unknown]>([
      ["that is no object", null],
      ["without an id", { ...line, id: undefined }],
      ["without its state", { ...line, confirmed: undefined }],
      ["without results", { ...line, results: undefined }],
      ["whose results are no list", { ...line, results: "Zorblax" }],
      ["with a result that is no object", { ...line, results: [null] }],
      ["with a result without its name", { ...line, results: [{ item: "a" }] }],
      ["without notes", { ...line, notes: undefined }],
      ["with a note that is no text", { ...line, notes: [{}] }],
      ["without clarifications", { ...line, clarifications: undefined }],
    ])("is named before the first request, %s", async (_, damaged) => {
      const message = await refused(storing(line, damaged));
      expect(message).toContain("raw/aon/results/atlas.jsonl");
    });

    it("is none when the line has every part, with or without blocks", async () => {
      const c = storing(line, { ...line, blocks: {} });
      expect(await c.run(["--list", c.list])).toBe(0);
    });
  });

  it.each([
    ["results/manual.jsonl", writeResults],
    ["differences.md", writeDifferences],
  ])("is named when %s can't be written", async (file, writer) => {
    vi.mocked(writer).mockImplementation(quoting);
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(c.err.join("\n")).toContain(`raw/aon/${file}`);
    expect(c.err.join("\n")).not.toContain("Zorblax");
  });

  it("is given with the system's code for its error", async () => {
    vi.mocked(writeDifferences).mockImplementation(() => {
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    });
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(c.err.join("\n")).toMatch(/differences\.md.*ENOSPC/);
  });
});

describe("the output folder [AON-003]", () => {
  it("is the main checkout's raw/aon, also from a linked worktree", async () => {
    const c = checkout();
    const git = (...args: string[]): void => {
      const config = ["user.name=t", "user.email=t@example.com"];
      execFileSync(
        "git",
        [
          "-C",
          c.root,
          ...[...config, "commit.gpgsign=false"].flatMap((v) => ["-c", v]),
          ...args,
        ],
        { env: testEnv(), stdio: "ignore" },
      );
    };
    git("commit", "-q", "--allow-empty", "-m", "start");
    const linked = join(realpathSync(tempTree({})), "linked");
    git("worktree", "add", "-q", linked);
    expect(await c.run(["--list", c.list], linked)).toBe(0);
    const store = { root: join(c.root, "raw", "aon") };
    expect(vi.mocked(fetchPages).mock.calls[0]![0]).toEqual(store);
    expect(vi.mocked(writeResults).mock.calls[0]![0]).toEqual(store);
    expect(writeDifferences).toHaveBeenCalledWith(store);
    expect(loadItem).toHaveBeenCalledWith(
      join(c.root, "raw", "corpus"),
      "manual/glow",
    );
  });

  it("is refused when git doesn't ignore it", async () => {
    const c = checkout("dist/\n");
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(c.err.join("\n")).toContain("not ignored by git");
    expect(fetchPages).not.toHaveBeenCalled();
    expect(writeResults).not.toHaveBeenCalled();
  });
});

describe("the network [AON-010]", () => {
  it("passes the given request function on and completes the rest", async () => {
    const c = checkout();
    await c.run(["--list", c.list]);
    const net = vi.mocked(fetchPages).mock.calls[0]![3];
    expect(net.request).toBe(request);
    expect(net.pid).toBe(process.pid);
    expect(net.alive(process.pid)).toBe(true);
    expect(net.alive(2 ** 30)).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("exit codes and output [AON-009]", () => {
  it("exits 0 when every entry is confirmed, and stores results by book", async () => {
    list(
      { id: "manual/glow", urls: [GLOW] },
      { id: "atlas/hum", urls: [HUM] },
      { id: "manual/buzz", urls: [HUM] },
    );
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(0);
    expect(
      vi
        .mocked(writeResults)
        .mock.calls.map(([, book, items]) => [book, items.map((i) => i.id)]),
    ).toEqual([
      ["manual", ["manual/glow", "manual/buzz"]],
      ["atlas", ["atlas/hum"]],
    ]);
    expect(c.out).toEqual(["the summary"]);
    expect(c.err).toEqual([]);
  });

  it.each<ResultName>([
    "differs",
    "book-only",
    "aon-only",
    "wrong-page",
    "no-page",
    "placeholder",
  ])("exits 1 for a %s", async (result) => {
    list(
      { id: "manual/glow", urls: [GLOW] },
      { id: "manual/hum", urls: [HUM] },
    );
    vi.mocked(compareItem).mockImplementation((item, [first]) => ({
      result: compared(
        item,
        first,
        item.id === "manual/hum" ? ["match", result] : undefined,
      ),
      used: 0,
    }));
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(1);
  });

  it("exits 2 for a stopped batch, and stores only the entries whose pages were read", async () => {
    list(
      { id: "manual/glow", urls: [GLOW] },
      { id: "atlas/hum", urls: [HUM] },
      { id: "manual/buzz", urls: [GLOW, ACTION] },
    );
    vi.mocked(fetchPages).mockResolvedValue({
      pages: fetched([GLOW]),
      stopped: `status 429 ${HOSTILE_NAME}`,
    });
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(vi.mocked(writeResults).mock.calls.map(([, b]) => b)).toEqual([
      "manual",
    ]);
    expect(stored().map((i) => i.id)).toEqual(["manual/glow"]);
    expect(reported().map((i) => i.confirmed)).toEqual([true, false, false]);
    expect(reported()[1]!.results).toMatchObject([
      { result: "no-page", url: HUM.href, note: "not read in this run" },
    ]);
    expect(reported()[2]!.results.at(-1)).toMatchObject({
      result: "no-page",
      url: ACTION.href,
    });
    expect(writeDifferences).toHaveBeenCalled();
    expect(c.out).toEqual(["the summary"]);
    expect(c.err.join("\n")).toContain("status 429");
    expect(c.err.join("\n")).not.toContain(HOSTILE_NAME);
  });

  it("exits 1 for an offline page that isn't cached, and stores nothing for its entry [AON-003]", async () => {
    vi.mocked(fetchPages).mockResolvedValue({ pages: new Map() });
    const c = checkout();
    expect(await c.run(["--list", c.list, "--offline"])).toBe(1);
    expect(reported()[0]!.results).toMatchObject([
      { result: "no-page", url: GLOW.href },
    ]);
    expect(writeResults).not.toHaveBeenCalled();
  });

  it("exits 2 for a refused limit and stores nothing", async () => {
    vi.mocked(fetchPages).mockRejectedValue(new Error("needs 26 pages"));
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(2);
    expect(c.err.join("\n")).toContain("needs 26 pages");
    expect(writeResults).not.toHaveBeenCalled();
  });

  it("prints the text only with --show, after the warning", async () => {
    const c = checkout();
    await c.run(["--list", c.list, "--show"]);
    expect(c.out).toEqual(["Read, never paste", "the details", "the summary"]);
  });

  it.each(["manual/other#b", "manual/glow#b", "manual/glow"])(
    "prints the stale block %s of other stored results, which changes nothing in this run's",
    async (id) => {
      vi.mocked(staleBlocks).mockImplementation(() => {
        expect(writeResults).toHaveBeenCalled();
        return [id];
      });
      const c = checkout();
      expect(await c.run(["--list", c.list])).toBe(0);
      expect(vi.mocked(summary).mock.calls[0]![1]).toEqual([id]);
      expect(reported()).toEqual(stored());
      expect(reported()[0]).toMatchObject({ confirmed: true, notes: [] });
    },
  );

  it("lists what is stale in every stored book, as it is after this run's results are stored", async () => {
    const c = checkout();
    const dir = join(c.root, "raw", "aon", "results");
    mkdirSync(dir);
    for (const book of ["manual", "annex"])
      writeFileSync(join(dir, `${book}.jsonl`), "");
    vi.mocked(staleBlocks).mockImplementation((_, __, book) =>
      book === "manual" && vi.mocked(writeResults).mock.calls.length > 0
        ? []
        : [`${book}/hum#b`],
    );
    expect(await c.run(["--list", c.list])).toBe(0);
    expect(vi.mocked(summary).mock.calls[0]![1]).toEqual(["annex/hum#b"]);
    expect(reported().map((i) => i.id)).toEqual(["manual/glow"]);
  });

  it("counts only the entries stored in this run as fresh", async () => {
    list(
      { id: "manual/glow", urls: [GLOW] },
      { id: "manual/buzz", urls: [ACTION] },
    );
    vi.mocked(fetchPages).mockResolvedValue({ pages: fetched([GLOW]) });
    const c = checkout();
    await c.run(["--list", c.list]);
    expect(vi.mocked(staleBlocks).mock.lastCall!.slice(2)).toEqual([
      "manual",
      new Set(["manual/glow"]),
    ]);
  });

  it("stores the state of the blocks with every entry, compared or not", async () => {
    list(
      { id: "manual/glow", urls: [GLOW] },
      { id: "manual/hum", urls: [HUM] },
      { id: "manual/buzz", urls: [ACTION] },
    );
    vi.mocked(locate).mockImplementation((_, item) =>
      item.id === "manual/hum" ? [] : [part()],
    );
    vi.mocked(fetchPages).mockResolvedValue({
      pages: new Map<string, PageResult>([
        ...fetched([GLOW, HUM]),
        [ACTION.key, { url: ACTION, reason: "status 404" }],
      ]),
    });
    const c = checkout();
    expect(await c.run(["--list", c.list])).toBe(1);
    expect(stored().map((i) => [i.results[0]!.result, i.blocks])).toEqual([
      ["match", { "manual/glow#state": "s2" }],
      ["wrong-page", { "manual/hum#state": "s2" }],
      ["no-page", { "manual/buzz#state": "s2" }],
    ]);
  });
});

describe("control characters that a terminal obeys [AON-009]", () => {
  const C1 = "x\u009b2Jy";
  const SHOWN = "x\\u009b2Jy";

  it("are escaped in the reason for a stop", async () => {
    vi.mocked(fetchPages).mockResolvedValue({ pages: new Map(), stopped: C1 });
    const c = checkout();
    await c.run(["--list", c.list]);
    expect(c.err).toEqual([`the run stopped: "${SHOWN}"`]);
  });

  it("are escaped in every error", async () => {
    vi.mocked(fetchPages).mockRejectedValue(new Error(C1));
    const c = checkout();
    await c.run(["--list", c.list]);
    await c.run([`--${C1}`]);
    expect(c.err[0]).toBe(SHOWN);
    expect(c.err[1]).toContain(SHOWN);
    expect(c.err[1]).not.toContain(C1);
  });

  it("are escaped in the notes", async () => {
    list(
      { id: "manual/glow", urls: [GLOW] },
      { id: "manual/hum", urls: [HUM], as: C1 },
      { id: "manual/buzz", urls: [ACTION] },
    );
    vi.mocked(parsePage).mockImplementation((page) =>
      page.url.key === GLOW.key
        ? Promise.reject(new Error(C1))
        : Promise.resolve(model(page.url)),
    );
    vi.mocked(locate).mockImplementation((_, item) =>
      item.id === "manual/buzz" ? [] : [part()],
    );
    vi.mocked(pageNames).mockReturnValue([C1]);
    vi.mocked(errataFor).mockReturnValue([{ id: "errata/1", fuzzy: false }]);
    const c = checkout();
    await c.run(["--list", c.list]);
    const notes = stored().map((i) => i.results.at(-1)!.note);
    expect(notes).toHaveLength(3);
    for (const note of notes) {
      expect(note).toContain(SHOWN);
      expect(note).not.toContain(C1);
    }
  });
});

describe("an entry and its pages [AON-005]", () => {
  const check = async (): Promise<ItemResult> => {
    const c = checkout();
    await c.run(["--list", c.list]);
    expect(c.err).toEqual([]);
    return stored()[0]!;
  };

  it("reports a wrong page, naming both, and compares nothing", async () => {
    vi.mocked(locate).mockReturnValue([]);
    vi.mocked(pageNames).mockReturnValue(["Hum", HOSTILE_NAME]);
    const r = await check();
    expect(r.confirmed).toBe(false);
    expect(r.results).toMatchObject([{ result: "wrong-page", url: GLOW.href }]);
    expect(r.results[0]!.note).toMatch(/"Glow".*"Hum"/);
    expect(r.results[0]!.note).not.toContain(HOSTILE_NAME);
    expect(compareItem).not.toHaveBeenCalled();
  });

  it("reports a page that couldn't be read, with the reason", async () => {
    vi.mocked(fetchPages).mockResolvedValue({
      pages: new Map([[GLOW.key, { url: GLOW, reason: "status 404" }]]),
    });
    const r = await check();
    expect(r.confirmed).toBe(false);
    expect(r.results).toMatchObject([
      { result: "no-page", url: GLOW.href, note: "status 404" },
    ]);
    expect(compareItem).not.toHaveBeenCalled();
  });

  it("reports a page that can't be parsed and goes on with the next entry", async () => {
    list(
      { id: "manual/glow", urls: [GLOW] },
      { id: "manual/hum", urls: [HUM] },
    );
    vi.mocked(parsePage).mockImplementation((page) =>
      page.url.key === GLOW.key
        ? Promise.reject(new Error("no main element"))
        : Promise.resolve(model(page.url)),
    );
    expect((await check()).results).toMatchObject([
      {
        result: "no-page",
        note: "no main element; if the page was cached, `--refresh` reads it again",
      },
    ]);
    expect(stored()[1]!.confirmed).toBe(true);
  });

  it("compares the first page with its further pages filled in", async () => {
    list({ id: "manual/glow", urls: [GLOW, ACTION] });
    const filled = [{ kind: "paragraph" as const, text: "It flickers." }];
    vi.mocked(locate).mockReturnValue([{ ...part(), notes: ["located"] }]);
    vi.mocked(fillPlaceholders).mockReturnValue({
      segments: filled,
      notes: ["filled"],
      unused: [],
    });
    const r = await check();
    expect(r.confirmed).toBe(true);
    expect(r.notes).toEqual(["located", "filled"]);
    const [, pages] = vi.mocked(fillPlaceholders).mock.calls[0]!;
    expect(pages.map((p) => p.url)).toEqual([ACTION]);
    expect(vi.mocked(compareItem).mock.calls[0]![1]).toMatchObject([
      { heading: part().heading, segments: filled },
    ]);
  });

  it("reports a further page that no placeholder names as a wrong page", async () => {
    list({ id: "manual/glow", urls: [GLOW, ACTION] });
    vi.mocked(fillPlaceholders).mockImplementation((segments) => ({
      segments,
      notes: [],
      unused: [ACTION],
    }));
    const r = await check();
    expect(r.confirmed).toBe(false);
    expect(r.results.map((x) => [x.result, x.url])).toEqual([
      ["match", GLOW.href],
      ["match", GLOW.href],
      ["wrong-page", ACTION.href],
    ]);
  });

  describe("with a further page that only the second part names", () => {
    const named = { segments: [], notes: [], unused: [] };
    beforeEach(() => {
      list({ id: "manual/glow", urls: [GLOW, ACTION] });
      vi.mocked(locate).mockReturnValue([
        { ...part(), notes: ["first"] },
        { ...part(), notes: ["second"] },
      ]);
      vi.mocked(fillPlaceholders)
        .mockReturnValueOnce({ ...named, unused: [ACTION] })
        .mockReturnValueOnce(named);
    });

    it("tries every part, that one first", async () => {
      const r = await check();
      expect(vi.mocked(compareItem).mock.calls[0]![1]).toHaveLength(2);
      expect(r.notes).toEqual(["second"]);
      expect(r.confirmed).toBe(true);
    });

    it("reports the page as wrong when the first part is the best", async () => {
      vi.mocked(compareItem).mockImplementation((item, located) => ({
        result: compared(item, located[1]),
        used: 1,
      }));
      const r = await check();
      expect(r.notes).toEqual(["first"]);
      expect(r.confirmed).toBe(false);
      expect(r.results[2]).toMatchObject({
        result: "wrong-page",
        url: ACTION.href,
      });
    });
  });

  it("reports a further page that couldn't be read and compares the rest", async () => {
    list({ id: "manual/glow", urls: [GLOW, ACTION] });
    vi.mocked(fetchPages).mockResolvedValue({
      pages: new Map<string, PageResult>([
        ...fetched([GLOW]),
        [ACTION.key, { url: ACTION, reason: "status 404" }],
      ]),
    });
    const r = await check();
    expect(r.confirmed).toBe(false);
    expect(r.results).toHaveLength(3);
    expect(r.results[2]).toMatchObject({
      result: "no-page",
      url: ACTION.href,
      note: "status 404",
    });
  });

  it("tells the placeholders' check which nested entries the item has", async () => {
    const children = [{ id: "manual/glow/flicker", name: "Flicker" }];
    vi.mocked(loadItem).mockImplementation((_, id) => ({
      ...itemOf(id),
      children,
    }));
    await check();
    expect(vi.mocked(fillPlaceholders).mock.calls[0]![2]).toEqual(children);
  });

  it("escapes a hostile `as` in its note", async () => {
    list({ id: "manual/glow", urls: [GLOW], as: HOSTILE_NAME });
    vi.mocked(errataFor).mockReturnValue([{ id: "errata/1", fuzzy: false }]);
    const note = (await check()).results[2]!.note!;
    expect(note).toContain("::error::pwn");
    expect(note).not.toContain("\n");
  });

  it("passes `as` on, and adds nothing without a linked erratum", async () => {
    list({ id: "manual/glow", urls: [GLOW], as: "Shimmer" });
    const r = await check();
    expect(vi.mocked(locate).mock.calls[0]![2]).toBe("Shimmer");
    expect(r.confirmed).toBe(true);
    expect(r.results).toHaveLength(2);
  });

  it.each([true, false])(
    "reports a name bridged by `as` as `differs` when an erratum is linked (fuzzy: %s)",
    async (fuzzy) => {
      list({ id: "manual/glow", urls: [GLOW], as: "Shimmer" });
      vi.mocked(errataFor).mockReturnValue([{ id: "errata/1", fuzzy }]);
      const r = await check();
      expect(r.confirmed).toBe(false);
      expect(r.results).toHaveLength(3);
      expect(r.results[2]).toMatchObject({
        result: "differs",
        book: "Glow",
        aon: "Shimmer",
      });
      expect(r.results[2]!.note).toMatch(/"Glow".*"Shimmer"/);
    },
  );

  it("takes an `as` that is the book's name for no bridge", async () => {
    list({ id: "manual/glow", urls: [GLOW], as: "GLOW" });
    vi.mocked(errataFor).mockReturnValue([{ id: "errata/1", fuzzy: false }]);
    expect((await check()).confirmed).toBe(true);
  });
});

describe("what each result shows [AON-009]", () => {
  it("holds the address, errata, Reserved terms and clarifications", async () => {
    vi.mocked(errataFor).mockReturnValue([
      { id: "errata/1", fuzzy: false },
      { id: "errata/2", fuzzy: true },
    ]);
    vi.mocked(parsePage).mockResolvedValue(model(GLOW, ["a hint"]));
    vi.mocked(compareItem).mockImplementation((item, [first]) => ({
      result: {
        ...compared(item, first),
        results: [
          ...compared(item, first).results,
          { item: item.id, result: "aon-only", aon: "Ask Quibnar." },
        ],
      },
      used: 0,
    }));
    const c = checkout();
    await c.run(["--list", c.list]);
    const [r] = stored();
    const errata = ["errata/1", "errata/2 (fuzzy)"];
    expect(r!.results).toMatchObject([
      { url: GLOW.href, errata },
      { url: GLOW.href, errata, reserved: ["Zorblax"] },
      { url: GLOW.href, errata, reserved: ["Quibnar"] },
    ]);
    expect(r!.results[0]).not.toHaveProperty("reserved");
    expect(r!.clarifications).toEqual(["a hint"]);
  });

  it("finds Reserved terms in a table's cells", async () => {
    vi.mocked(loadItem).mockImplementation((_, id) => {
      const item = itemOf(id);
      item.blocks[1]!.text = "";
      item.blocks[1]!.block.cells = [["one", "Zorblax"]];
      return item;
    });
    const c = checkout();
    await c.run(["--list", c.list]);
    expect(stored()[0]!.results[1]!.reserved).toEqual(["Zorblax"]);
  });

  it("notes errata for a page that wasn't compared", async () => {
    vi.mocked(errataFor).mockReturnValue([{ id: "errata/1", fuzzy: false }]);
    vi.mocked(locate).mockReturnValue([]);
    const c = checkout();
    await c.run(["--list", c.list]);
    expect(stored()[0]!.results[0]!.errata).toEqual(["errata/1"]);
  });
});
