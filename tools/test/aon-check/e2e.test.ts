// SPDX-License-Identifier: Apache-2.0
// The command from invented pages and blocks to the stored results and the exit code, with nothing replaced but the network.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { testEnv } from "../../../test/helpers/env.ts";
import { main } from "../../aon-check/cli.ts";
import type { Net } from "../../aon-check/fetch.ts";
import type { BlockResult, ItemResult } from "../../aon-check/types.ts";
import type { Block } from "../../extract/types.ts";
import { block } from "../extract/helpers-corpus.ts";
import { tempTree } from "../helpers.ts";

// Tests here start git, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const ORIGIN = "https://2e.aonsrd.com/";
const ID = "manual/glow-mite";
const PAGE = "spells/1-glow-mite";
const NAP = "actions/7-nap";

type Row = [kind: Block["kind"], text: string, over?: Partial<Block>];

/** The blocks of an entry, with the ids `<id>#<kind>-<place>. */
const entry = (rows: Row[], id = ID, name = "Glow Mite"): Block[] =>
  rows.map(([kind, text, over], i) =>
    block({
      id: `${id}#${kind}-${i}`,
      entry: id,
      kind,
      text,
      headings: ["Chapter", name],
      textSha: `sha of ${text}`,
      ...over,
    }),
  );

interface Listed {
  id: string;
  urls: string[];
  as?: string;
}
interface World {
  blocks: Block[];
  /** The body of each page by its address; an address without one answers 404, and a number is a status. */
  pages: Record<string, string | number>;
  list?: Listed[];
  errata?: { target: string; errata: string; fuzzy: boolean }[];
  files?: Record<string, string>;
  /** The checkout of an earlier run, which keeps its cache and results. */ after?: Run;
}
interface Run {
  code: number;
  out: string;
  err: string;
  items: ItemResult[];
  requests: string[];
  root: string;
}

const jsonl = (values: unknown[]): string =>
  values.map((v) => `${JSON.stringify(v)}\n`).join("");

const htmlOf = (body: string): string =>
  `<html><body><nav>Menu</nav><main id="main">${body}</main></body></html>`;

/** Runs the command on a list, in a checkout with this corpus. */
async function run({
  blocks,
  pages,
  list = [{ id: ID, urls: [PAGE] }],
  errata = [],
  files = {},
  after,
}: World): Promise<Run> {
  const pairs = list.map(({ urls, ...pair }) => ({
    ...pair,
    urls: urls.map((key) => ORIGIN + key),
  }));
  const tree = realpathSync(
    tempTree({
      ".gitignore": "raw/\n",
      "raw/aon/lists/a.yaml": JSON.stringify(pairs),
      "raw/corpus/manual/blocks.jsonl": jsonl(blocks),
      "raw/corpus/errata.jsonl": jsonl(errata),
      ...files,
    }),
  );
  const root = after?.root ?? tree;
  if (after === undefined)
    execFileSync("git", ["init", "-q", root], { env: testEnv() });
  else cpSync(tree, root, { recursive: true });
  const requests: string[] = [];
  let now = Date.UTC(2026, 0, 2, 12);
  const request = ((input: string | URL | Request): Promise<Response> => {
    const href = input instanceof Request ? input.url : String(input);
    const key = href.replace(ORIGIN, "");
    requests.push(key);
    const page = pages[key] ?? 404;
    return Promise.resolve(
      typeof page === "number"
        ? new Response("", { status: page })
        : new Response(htmlOf(page), {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
    );
  }) as Net["request"];
  const net: Net = {
    request,
    now: () => now,
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    pid: 1,
    alive: () => false,
  };
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["--list", join(root, "raw/aon/lists/a.yaml")], {
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    cwd: root,
    net,
  });
  const stored = join(root, "raw/aon/results/manual.jsonl");
  const items = existsSync(stored)
    ? readFileSync(stored, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as ItemResult)
    : [];
  return {
    code,
    out: out.join("\n"),
    err: err.join("\n"),
    items,
    requests,
    root,
  };
}

/** Runs the command for one entry and one page. */
const check = (rows: Row[], page: string, over: Partial<World> = {}) =>
  run({ blocks: entry(rows), pages: { [PAGE]: page }, ...over });

const isMatch = ({ result }: BlockResult): boolean =>
  result === "match" || result === "match-ref";
/** The texts of the blocks that neither match nor are only a note. */
const openIn = ({ items }: Run): string[] =>
  items.flatMap((i) =>
    i.results
      .filter(
        (r) =>
          r.block !== undefined &&
          !isMatch(r) &&
          !(r.result === "book-only" && r.note !== undefined),
      )
      .map((r) => r.book!),
  );
const showAll = ({ items }: Run): string[] =>
  items.flatMap((i) =>
    i.results.map((r) => `${r.result}: ${r.book ?? r.aon ?? r.url}`),
  );

const expectConfirmed = (r: Run): void => {
  expect(r.err).toBe("");
  expect(openIn(r)).toEqual([]);
  expect(r.items.map((i) => i.confirmed)).toEqual([true]);
  expect(r.code).toBe(0);
};
const expectOpen = (r: Run): void => {
  expect(r.err).toBe("");
  expect(r.items.map((i) => i.confirmed)).toEqual([false]);
  expect(r.code).toBe(1);
};

const icon = (name: string): string =>
  `<span class="action" title="x" role="img">[${name}]</span>`;
const h1 = (name: string, level = "", action = ""): string =>
  `<h1 class="title"><a>${name}</a> ${action && `<span class="header-action">${icon(action)}</span>`}${level && `<span class="feature-level">${level}</span>`}</h1>`;
const h2 = (name: string, level = ""): string =>
  h1(name, level).replaceAll("h1", "h2");
const p = (text: string): string => `<p>${text}</p>`;
const field = (label: string, value: string): string =>
  `<b>${label}</b> ${value}`;
const line = (...parts: string[]): string => `<div>${parts.join(" ")}</div>`;
const traits = (...names: string[]): string =>
  `<ul class="traits">${names.map((n) => `<li class="trait"><a>${n}</a></li>`).join("")}</ul>`;
const table = (...rows: string[][]): string =>
  `<table>${rows
    .map((row, i) => {
      const tag = i === 0 ? "th" : "td";
      return `<tr>${row.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
    })
    .join("")}</table>`;
const grade = (name: string, level: string): string =>
  `<h2>Glow Mite (${name})<span class="feature-level">Item ${level}</span></h2>`;
const placeholder = (key: string): string =>
  `<div class="template-build-action" data-url="/${key}"></div>`;

const TITLE: Row = ["heading", "GLOW MITE [two-actions] SPELL 8"];
const HEAD = h1("Glow Mite", "Spell 8", "two-actions");
const rules = (text: string): Row => ["rules", text];

/** An entry, the page that confirms it, and changes of that page with the blocks that each one must leave open. */
interface Case {
  what: string;
  rows: Row[];
  page: string;
  changes: [what: string, page: string, open: string[]][];
}

const PROSE =
  "The mite doesn't sleep. It does not swim; it deals 2d6+4 cold damage, and a well-lit Crab moves 10 feet.";
const inProse = (
  what: string,
  from: string,
  to: string,
): [string, string, string[]] => {
  if (PROSE.split(from).length !== 2) throw new Error(`not once: ${from}`);
  return [what, HEAD + p(PROSE.replace(from, to)), [PROSE]];
};

/** Two abilities, of which the first has a field that the page may show at the second. */
const movedField = (label: string, value: string, action: string): Case => {
  const name = (n: string): string =>
    `<b>${n}${action && ` ${icon(action)}`}</b>`;
  const printed = action && ` [${action}]`;
  const pinch = `Pinch${printed} ${label} ${value}; Effect It pinches.`;
  const snap = `Snap${printed} It bites.`;
  const effect = field("Effect", "It pinches.");
  return {
    what: `the ${label} of an ability ${action ? "with" : "without"} an icon`,
    rows: [TITLE, rules(pinch), rules(snap)],
    page:
      HEAD +
      line(name("Pinch"), `${field(label, value)};`, effect) +
      line(name("Snap"), "It bites."),
    changes: [
      [
        "moved into the next ability",
        HEAD +
          line(name("Pinch"), effect) +
          line(name("Snap"), `${field(label, value)};`, "It bites."),
        [pinch, snap],
      ],
      [
        "moved to a line before the next ability",
        HEAD +
          line(name("Pinch"), effect) +
          line(field(label, value)) +
          line(name("Snap"), "It bites."),
        [pinch],
      ],
      [
        "moved to a line after the next ability",
        HEAD +
          line(name("Pinch"), effect) +
          line(name("Snap"), "It bites.") +
          line(field(label, value)),
        [pinch],
      ],
    ],
  };
};

const KIT: Row = ["heading", "GLOW MITE ITEM 1+"];
const kitPage = (
  common: string,
  [price1, effect1]: [string, string],
  [price2, effect2]: [string, string],
  levels: [string, string] = ["1", "3"],
): string =>
  h1("Glow Mite", "Item 1+") +
  common +
  grade("Commercial", levels[0]) +
  line(field("Price", price1)) +
  p(effect1) +
  grade("Tactical", levels[1]) +
  line(field("Price", price2)) +
  p(effect2);
const DIM = "The glow is dim.";
const LIT = "The glow is bright.";
const COMMERCIAL = "Type commercial; Level 1; Price 10 credits";
const TACTICAL = "Type tactical; Level 3; Price 60 credits";

const outcome = (name: string, text: string): Row => [
  "outcome",
  `${name} ${text}`,
];
const degreeHtml = (...entries: [string, string][]): string =>
  `<div class="dos">${entries
    .map(
      ([name, text]) =>
        `<div class="dos-entry"><span class="dos-name">${name}</span> ${text}</div>`,
    )
    .join("")}</div>`;

const CASES: Case[] = [
  {
    what: "prose",
    rows: [TITLE, rules(PROSE)],
    page: HEAD + p(PROSE),
    changes: [
      inProse("with another digit", "10 feet", "15 feet"),
      inProse("with another die", "2d6", "2d8"),
      inProse("with another number of dice", "2d6", "3d6"),
      inProse("with another sign", "+4", "-4"),
      inProse("with another unit", "10 feet", "10 miles"),
      inProse("without a hyphen", "well-lit", "well lit"),
      inProse("without a comma", "damage, and", "damage and"),
      inProse("with another capital", "Crab", "crab"),
      inProse('without a "not"', "does not swim", "does swim"),
      inProse("with another contraction", "doesn't", "does"),
      [
        "with its sentences swapped",
        HEAD +
          p(
            PROSE.replace(/^(.*? sleep\.) (.*)$/, (_, a: string, b: string) =>
              [b, a].join(" "),
            ),
          ),
        [PROSE],
      ],
    ],
  },
  {
    what: "an ability's icon",
    rows: [TITLE, rules("Pinch [one-action] It pinches.")],
    page: HEAD + line(`<b>Pinch ${icon("one-action")}</b>`, "It pinches."),
    changes: [
      [
        "that is another",
        HEAD + line(`<b>Pinch ${icon("reaction")}</b>`, "It pinches."),
        ["Pinch [one-action] It pinches."],
      ],
      [
        "that is missing",
        HEAD + line("<b>Pinch</b>", "It pinches."),
        ["Pinch [one-action] It pinches."],
      ],
      [
        "with one more",
        HEAD +
          line(
            `<b>Pinch ${icon("one-action")} ${icon("reaction")}</b>`,
            "It pinches.",
          ),
        ["Pinch [one-action] It pinches."],
      ],
    ],
  },
  {
    what: "the heading",
    rows: [TITLE, rules(DIM)],
    page: HEAD + p(DIM),
    changes: [
      [
        "with another icon",
        h1("Glow Mite", "Spell 8", "one-action") + p(DIM),
        [TITLE[1]],
      ],
      ["without its icon", h1("Glow Mite", "Spell 8") + p(DIM), [TITLE[1]]],
      [
        "with another level",
        h1("Glow Mite", "Spell 7", "two-actions") + p(DIM),
        [TITLE[1]],
      ],
      [
        "with another level on the second of two",
        h1("Glow Mite") + h1("Glow Mite", "Spell 7", "two-actions") + p(DIM),
        [TITLE[1]],
      ],
    ],
  },
  {
    what: "the traits",
    rows: [
      // A trait is known only when a block of the corpus has it.
      [TITLE[0], TITLE[1], { traits: ["cold", "tether 60 ft."] }],
      [
        "trait-line",
        "BRIGHT TETHER 30 FT.",
        { traits: ["bright", "tether 30 ft."] },
      ],
      rules(DIM),
    ],
    page: HEAD + traits("Bright", "Tether 30 ft.") + p(DIM),
    changes: [
      [
        "with one changed",
        HEAD + traits("Cold", "Tether 30 ft.") + p(DIM),
        ["BRIGHT TETHER 30 FT."],
      ],
      [
        "with one added",
        HEAD + traits("Bright", "Cold", "Tether 30 ft.") + p(DIM),
        ["BRIGHT TETHER 30 FT."],
      ],
      [
        "with one removed",
        HEAD + traits("Tether 30 ft.") + p(DIM),
        ["BRIGHT TETHER 30 FT."],
      ],
      [
        "with another value",
        HEAD + traits("Bright", "Tether 60 ft.") + p(DIM),
        ["BRIGHT TETHER 30 FT."],
      ],
    ],
  },
  {
    what: "grades",
    rows: [
      KIT,
      rules("Bulk 1"),
      rules(COMMERCIAL),
      rules(DIM),
      rules(TACTICAL),
      rules(LIT),
    ],
    page: kitPage(
      line(field("Bulk", "1")),
      ["10 credits", DIM],
      ["60 credits", LIT],
    ),
    changes: [
      [
        "with their effects swapped",
        kitPage(
          line(field("Bulk", "1")),
          ["10 credits", LIT],
          ["60 credits", DIM],
        ),
        [DIM, LIT],
      ],
      [
        "with one effect moved to the next grade",
        kitPage(
          line(field("Bulk", "1")),
          ["10 credits", ""],
          ["60 credits", `${DIM}</p><p>${LIT}`],
        ),
        [DIM],
      ],
      [
        "with their prices swapped",
        kitPage(
          line(field("Bulk", "1")),
          ["60 credits", DIM],
          ["10 credits", LIT],
        ),
        [COMMERCIAL, TACTICAL],
      ],
      [
        "with another level",
        kitPage(
          line(field("Bulk", "1")),
          ["10 credits", DIM],
          ["60 credits", LIT],
          ["1", "4"],
        ),
        [TACTICAL],
      ],
    ],
  },
  {
    what: "a table",
    rows: [
      TITLE,
      [
        "table",
        "Roll | Light\n1 | Dim\n2 | —",
        {
          cells: [
            ["Roll", "Light"],
            ["1", "Dim"],
            ["2", "—"],
          ],
        },
      ],
    ],
    page: HEAD + table(["Roll", "Light"], ["1", "Dim"], ["2", "—"]),
    changes: [
      [
        "with its column headings swapped",
        HEAD + table(["Light", "Roll"], ["1", "Dim"], ["2", "—"]),
        ["Roll | Light\n1 | Dim\n2 | —"],
      ],
      [
        "with an empty cell for a dash",
        HEAD + table(["Roll", "Light"], ["1", "Dim"], ["2", ""]),
        ["Roll | Light\n1 | Dim\n2 | —"],
      ],
    ],
  },
  {
    what: "degrees of success",
    rows: [
      TITLE,
      rules("Pinch [one-action] It pinches."),
      outcome("Success", "Half."),
      outcome("Failure", "All."),
      rules("Snap [one-action] It bites."),
      outcome("Success", "None."),
      outcome("Failure", "Double."),
    ],
    page:
      HEAD +
      line(`<b>Pinch ${icon("one-action")}</b>`, "It pinches.") +
      degreeHtml(["Success", "Half."], ["Failure", "All."]) +
      line(`<b>Snap ${icon("one-action")}</b>`, "It bites.") +
      degreeHtml(["Success", "None."], ["Failure", "Double."]),
    changes: [
      [
        "with one swapped between two abilities",
        HEAD +
          line(`<b>Pinch ${icon("one-action")}</b>`, "It pinches.") +
          degreeHtml(["Success", "None."], ["Failure", "All."]) +
          line(`<b>Snap ${icon("one-action")}</b>`, "It bites.") +
          degreeHtml(["Success", "Half."], ["Failure", "Double."]),
        ["Success Half.", "Success None."],
      ],
      [
        "with two swapped within an ability",
        HEAD +
          line(`<b>Pinch ${icon("one-action")}</b>`, "It pinches.") +
          degreeHtml(["Success", "All."], ["Failure", "Half."]) +
          line(`<b>Snap ${icon("one-action")}</b>`, "It bites.") +
          degreeHtml(["Success", "None."], ["Failure", "Double."]),
        ["Success Half.", "Failure All."],
      ],
    ],
  },
  {
    what: "two attacks",
    rows: [
      ["heading", "GLOW MITE CREATURE 3"],
      rules("Melee claw +9, Damage 1d6"),
      rules("Ranged spit +7, Damage 2d4"),
    ],
    page:
      h1("Glow Mite", "Creature 3") +
      line(field("Melee", "claw +9,"), field("Damage", "1d6")) +
      line(field("Ranged", "spit +7,"), field("Damage", "2d4")),
    changes: [
      [
        "with their damage swapped",
        h1("Glow Mite", "Creature 3") +
          line(field("Melee", "claw +9,"), field("Damage", "2d4")) +
          line(field("Ranged", "spit +7,"), field("Damage", "1d6")),
        ["Melee claw +9, Damage 1d6", "Ranged spit +7, Damage 2d4"],
      ],
    ],
  },
  ...["one-action", ""].flatMap((action) => [
    movedField("Frequency", "once per day", action),
    movedField("Trigger", "The crab moves.", action),
    movedField("Requirements", "The crab is hidden.", action),
  ]),
];

describe.each(CASES)("from the page to the exit code: $what", (c) => {
  it("[AON-007] confirms the entry on the page with the same text", async () => {
    expectConfirmed(await check(c.rows, c.page));
  });

  it.each(c.changes)(
    "[AON-007] never matches the text %s",
    async (_what, page, open) => {
      const r = await check(c.rows, page);
      expectOpen(r);
      expect(openIn(r)).toEqual(expect.arrayContaining(open));
    },
  );
});

describe("a field that grades repeat", () => {
  it("[AON-009] notes one that equals the common part's and compares one that differs", async () => {
    const page = (bulk: string): string =>
      kitPage(
        line(field("Bulk", "1")),
        ["10 credits", DIM],
        ["60 credits", `${LIT}</p><div><b>Bulk</b> ${bulk}</div><p>`],
      );
    const rows = [
      KIT,
      rules("Bulk 1"),
      rules(COMMERCIAL),
      rules(DIM),
      rules(TACTICAL),
      rules(LIT),
    ];
    expectConfirmed(await check(rows, page("1")));
    const r = await check(rows, page("2"));
    expectOpen(r);
    expect(showAll(r)).toContain("differs: Bulk 2");
  });

  it.each([
    ["a section", "<h2>Nap</h2>" + "RANGE"],
    ["an action's page", placeholder(NAP)],
  ])(
    "[AON-009] never notes one that only %s in the common part has",
    async (_what, nested) => {
      const range = line(field("Range", "30 feet"));
      const checked = (common: string, extra: string): Promise<Run> =>
        run({
          blocks: entry([
            KIT,
            rules("Bulk 1"),
            ["heading", "NAP"],
            rules("Range 30 feet"),
            rules(COMMERCIAL),
            rules(DIM),
            rules(TACTICAL),
            rules(LIT),
          ]),
          list: [{ id: ID, urls: nested.includes(NAP) ? [PAGE, NAP] : [PAGE] }],
          pages: {
            [PAGE]: kitPage(
              line(field("Bulk", "1")) + common,
              ["10 credits", `${DIM}</p>${extra}<p>`],
              ["60 credits", LIT],
            ),
            [NAP]: h1("Nap") + range,
          },
        });
      const common = nested.replace("RANGE", range);
      expectConfirmed(await checked(common, ""));
      const r = await checked(common, range);
      expectOpen(r);
      expect(showAll(r)).toContain("differs: Range 30 feet");
    },
  );
});

describe("the run", () => {
  const IDS = ["glow-mite", "glow-crab", "glow-eel"];
  const urls = IDS.map((slug, i) => `spells/${i + 1}-${slug}`);
  const names = ["Glow Mite", "Glow Crab", "Glow Eel"];
  const three = {
    blocks: IDS.flatMap((slug, i) =>
      entry(
        [["heading", `${names[i]!.toUpperCase()} SPELL 8`], rules(DIM)],
        `manual/${slug}`,
        names[i],
      ),
    ),
    list: IDS.map((slug, i) => ({ id: `manual/${slug}`, urls: [urls[i]!] })),
  };
  const good = (i: number): string => h1(names[i]!, "Spell 8") + p(DIM);

  it("[AON-002] compares and writes the pages fetched before a stop", async () => {
    const r = await run({
      ...three,
      pages: { [urls[0]!]: good(0), [urls[1]!]: 503, [urls[2]!]: good(2) },
    });
    expect(r.code).toBe(2);
    expect(r.requests).toEqual([urls[0], urls[1]]);
    expect(r.items.map((i) => [i.id, i.confirmed])).toEqual([
      ["manual/glow-mite", true],
    ]);
  });

  it("[AON-002] goes on after a page that doesn't exist", async () => {
    const r = await run({
      ...three,
      pages: { [urls[0]!]: good(0), [urls[2]!]: good(2) },
    });
    expect(r.code).toBe(1);
    expect(r.requests).toEqual(urls);
    expect(r.items.map((i) => i.confirmed)).toEqual([true, false, true]);
  });

  it("[AON-009] notes a linked erratum on every result, and confirms the entry", async () => {
    const r = await check([TITLE, rules(DIM)], HEAD + p(DIM), {
      errata: [
        { target: `${ID}#rules-1`, errata: "errata/one#item-1", fuzzy: false },
      ],
    });
    expectConfirmed(r);
    expect(r.items[0]!.results.map((x) => x.errata)).toEqual([
      ["errata/one#item-1"],
      ["errata/one#item-1"],
    ]);
  });

  it('[AON-005] gives "differs" for an "as" name with a linked erratum', async () => {
    const page = h1("Dim Mite", "Spell 8", "two-actions") + p(DIM);
    const list = [{ id: ID, urls: [PAGE], as: "Dim Mite" }];
    const rows = [TITLE, rules(DIM)];
    const r = await check(rows, page, {
      list,
      errata: [
        { target: `${ID}#rules-1`, errata: "errata/one#item-1", fuzzy: false },
      ],
    });
    expectOpen(r);
    expect(showAll(r)).toContain("differs: Glow Mite");
    expect(showAll(await check(rows, page, { list }))).not.toContain(
      "differs: Glow Mite",
    );
  });

  it.each([
    ["another name", h1("Dim Eel", "Spell 8") + p(DIM), /Glow Mite.*Dim Eel/],
    ["no heading", p(DIM), /Glow Mite.*no name/],
  ])(
    "[AON-005] names both sides for a page with %s",
    async (_w, page, note) => {
      const r = await check([TITLE, rules(DIM)], page);
      expectOpen(r);
      expect(r.items[0]!.results).toMatchObject([
        { result: "wrong-page", url: ORIGIN + PAGE },
      ]);
      expect(r.items[0]!.results[0]!.note).toMatch(note);
      expect(r.items[0]!.results[0]!.note).toContain("`--refresh`");
    },
  );

  it("[AON-003] names a damaged results file before any request", async () => {
    const r = await run({
      blocks: entry([TITLE, rules(DIM)]),
      pages: { [PAGE]: HEAD + p(DIM) },
      files: {
        "raw/aon/results/manual.jsonl": jsonl([{ id: ID, confirmed: true }]),
      },
    }).catch((e: unknown) => e);
    expect(r).toMatchObject({ code: 2, requests: [] });
    expect((r as Run).err).toContain('"raw/aon/results/manual.jsonl"');
  });
});

describe("the parts of a page", () => {
  const FULL = h1("Glow Mite", "Creature 3");
  const LORE = "The mite can't swim.";
  const rows: Row[] = [["heading", "GLOW MITE CREATURE 3"], rules(DIM)];
  const napping: Row[] = [
    ...rows,
    ["heading", "Nap", { headings: ["Chapter", "Glow Mite", "Nap"] }],
    ["rules", "It naps.", { headings: ["Chapter", "Glow Mite", "Nap"] }],
  ];
  const nap = (page: string, blocks = entry(napping)): Promise<Run> =>
    run({
      blocks,
      list: [{ id: ID, urls: [PAGE, NAP] }],
      pages: { [PAGE]: page, [NAP]: h1("Nap") + p("It naps.") },
    });
  const claw = entry(
    [["heading", "Claw"], rules("It pinches.")],
    `${ID}/claw`,
    "Claw",
  );

  it("[AON-005] confirms an entry whose action page is listed", async () => {
    expectConfirmed(await nap(FULL + p(DIM) + placeholder(NAP)));
  });

  it.each([
    ["a heading without a level", h1("Glow Mite") + p(LORE)],
    ["another level", h1("Glow Mite", "Creature 4") + p(LORE)],
    [
      "a child entry after it",
      `${h1("Glow Mite") + p(LORE)}<h2>Claw</h2><p>It pinches.</p>`,
    ],
  ])(
    "[AON-005] reports the text of an unused part with %s",
    async (_what, before) => {
      const blocks = [...entry(napping), ...claw];
      const r = await nap(before + FULL + p(DIM) + placeholder(NAP), blocks);
      expectOpen(r);
      expect(showAll(r)).toContain(`aon-only: ${LORE}`);
      const alone = await run({
        blocks: [...entry(rows), ...claw],
        pages: { [PAGE]: before + FULL + p(DIM) },
      });
      expectOpen(alone);
      expect(showAll(alone)).toContain(`aon-only: ${LORE}`);
    },
  );

  it("[AON-005] only notes a part whose heading has another type", async () => {
    const r = await nap(
      h1("Glow Mite", "Spell 4") + p(LORE) + FULL + p(DIM) + placeholder(NAP),
    );
    expectConfirmed(r);
    expect(r.items[0]!.notes.join("\n")).toContain("Spell 4");
  });

  it("[AON-005] reports a further page that no placeholder of the part names", async () => {
    const r = await nap(
      h1("Glow Mite", "Spell 4") + p(LORE) + placeholder(NAP) + FULL + p(DIM),
      entry(rows),
    );
    expectOpen(r);
    const unnamed = r.items[0]!.results.find((x) => x.result === "wrong-page");
    expect(unnamed).toMatchObject({
      url: ORIGIN + NAP,
      note: expect.stringContaining("`--refresh`") as string,
    });
  });

  it("[AON-009] never confirms an entry with an action whose page isn't listed", async () => {
    const r = await check(rows, FULL + p(DIM) + placeholder(NAP));
    expectOpen(r);
    expect(openIn(r)).toEqual([]);
    expect(r.items[0]!.results.at(-1)).toMatchObject({ result: "placeholder" });
    expect(JSON.stringify(r.items[0]!.results.at(-1))).toContain(NAP);
  });

  it("[AON-005] reports a section after a child entry's section", async () => {
    const blocks = [...entry(rows), ...claw];
    const page = FULL + p(DIM) + "<h2>Claw</h2><p>It pinches.</p>";
    const child = await run({ blocks, pages: { [PAGE]: page } });
    expectConfirmed(child);
    expect(child.items[0]!.notes.join("\n")).toContain("Claw");
    const r = await run({
      blocks,
      pages: { [PAGE]: `${page}<h2>Effects</h2>${p(LORE)}` },
    });
    expectOpen(r);
    expect(showAll(r)).toEqual(
      expect.arrayContaining(["aon-only: Effects", `aon-only: ${LORE}`]),
    );
    expect(showAll(r)).not.toContain("aon-only: It pinches.");
  });

  it('[AON-005] confirms an item with grades by its "as" name', async () => {
    const page = kitPage(
      "",
      ["10 credits", DIM],
      ["60 credits", LIT],
    ).replaceAll("Glow Mite", "Dim Mite");
    const kit = [KIT, rules(COMMERCIAL), rules(DIM), rules(TACTICAL)];
    const list = [{ id: ID, urls: [PAGE], as: "Dim Mite" }];
    expectConfirmed(await check([...kit, rules(LIT)], page, { list }));
    const r = await check([...kit, rules("The glow is red.")], page, { list });
    expect(openIn(r)).toEqual(["The glow is red."]);
  });

  const bridged = h1("Dim Mite", "Creature 3") + p(DIM);
  const own = FULL + p(LORE);
  it.each([
    ["after", bridged + own],
    ["before", own + bridged],
  ])(
    '[AON-005] reports the text under the book\'s name %s the "as" name',
    async (_where, page) => {
      const list = [{ id: ID, urls: [PAGE], as: "Dim Mite" }];
      expectConfirmed(await check(rows, bridged, { list }));
      const r = await check(rows, page, { list });
      expectOpen(r);
      expect(showAll(r)).toContain(`aon-only: ${LORE}`);
    },
  );

  describe("for a book that prints the name above the description and again with the level", () => {
    const twice: Row[] = [["heading", "GLOW MITE"], rules(LORE), ...rows];
    const page = (first: string, second: string): string =>
      h1("Glow Mite", first) + p(LORE) + h2("Glow Mite", second) + p(DIM);

    it.each([
      ["only the name", ""],
      ["the same level", "Creature 3"],
    ])(
      "[AON-009] confirms the entry when the page's first heading has %s",
      async (_what, first) => {
        const r = await check(twice, page(first, "Creature 3"));
        expectConfirmed(r);
        expect(showAll(r)).toEqual(
          expect.arrayContaining([
            `match: ${LORE}`,
            "match: GLOW MITE CREATURE 3",
            `match: ${DIM}`,
          ]),
        );
      },
    );

    it.each([
      ["first", "Creature 4", "Creature 3"],
      ["second", "", "Creature 4"],
      ["first and second", "Creature 4", "Creature 4"],
    ])(
      "[AON-009] never confirms it with another level on the page's %s heading",
      async (_which, first, second) => {
        const r = await check(twice, page(first, second));
        expectOpen(r);
        expect(JSON.stringify(r.items[0]!.results)).toContain("Creature 4");
      },
    );
  });
});

describe("a block id", () => {
  const list = [{ id: `${ID}#rules-1`, urls: [PAGE] }];
  const text = "Pinch Crab: The crab pinches.";
  const page = h1("Pinch Crab") + p("The crab pinches.");

  it("[AON-006] confirms a paragraph with its name printed in it", async () => {
    expectConfirmed(await check([TITLE, rules(text)], page, { list }));
  });

  it("[AON-007] never matches it with another number", async () => {
    const r = await check(
      [TITLE, rules("Pinch Crab: It moves 5 feet.")],
      h1("Pinch Crab") + p("It moves 6 feet."),
      { list },
    );
    expectOpen(r);
  });

  it.each([
    ["caption", "10 feet"],
    ["map-label", "Reef Crab"],
  ] as const)(
    "[AON-009] never sets aside a %s that the page lacks",
    async (kind, label) => {
      const r = await check([TITLE, rules(text), [kind, label]], page, {
        list,
      });
      expectOpen(r);
      expect(r.items[0]!.results).toContainEqual(
        expect.objectContaining({ result: "book-only", book: label }),
      );
      expect(openIn(r)).toEqual([label]);
    },
  );
});

describe("the text of an action's page", () => {
  const DOZE = "actions/8-doze";
  const NAP_HEAD = h1("Nap", "", "one-action");
  const DOZE_HEAD = h1("Doze", "", "reaction");
  const GLOWS = p("It glows.");
  /** Checks a spell with "It glows." and then `texts` against a page that has the same and then `after`. */
  const nap = (
    texts: string[],
    after: string,
    action: string,
    further: Record<string, string> = {},
  ): Promise<Run> =>
    run({
      blocks: entry([TITLE, rules("It glows."), ...texts.map(rules)]),
      list: [{ id: ID, urls: [PAGE, NAP, ...Object.keys(further)] }],
      pages: { [PAGE]: HEAD + GLOWS + after, [NAP]: action, ...further },
    });

  it("[AON-007] confirms an entry when each page's text matches its own blocks", async () => {
    const r = await nap(
      [
        "Nap [one-action] Requirements The crab is hidden; Frequency once per day",
        "It sleeps. It snores.",
        "Doze [reaction] It dozes.",
        "It wakes.",
        "It deals 2d6 damage. It fades.",
      ],
      placeholder(NAP) + p("It deals 2d6 damage.") + p("It fades."),
      NAP_HEAD +
        line(
          field("Frequency", "once per day;"),
          field("Requirements", "The crab is hidden"),
        ) +
        p("It sleeps.") +
        p("It snores.") +
        placeholder(DOZE) +
        p("It wakes."),
      { [DOZE]: DOZE_HEAD + p("It dozes.") },
    );
    expectConfirmed(r);
  });

  it.each([
    [
      "the entry's field after the action's name",
      "Nap [one-action] Requirements The crab is hidden.",
      placeholder(NAP) + line(field("Requirements", "The crab is hidden.")),
      NAP_HEAD,
    ],
    [
      "the entry's paragraph after the action's",
      "Nap [one-action] It sleeps. It deals 2d6 damage.",
      placeholder(NAP) + p("It deals 2d6 damage."),
      NAP_HEAD + p("It sleeps."),
    ],
    [
      "the entry's field before the action's",
      "Nap [one-action] Duration 1 minute; Frequency once per day",
      placeholder(NAP) + line(field("Duration", "1 minute")),
      NAP_HEAD + line(field("Frequency", "once per day")),
    ],
    [
      "the entry's paragraph before the action's name",
      "It hums. Nap [one-action] It sleeps.",
      p("It hums.") + placeholder(NAP),
      NAP_HEAD + p("It sleeps."),
    ],
  ])(
    "[AON-007] never matches a block that holds %s",
    async (_what, text, after, action) => {
      const r = await nap([text], after, action);
      expectOpen(r);
      expect(openIn(r)).toEqual([text]);
    },
  );

  it.each([
    [
      "from the end of an action inside it",
      "Doze [reaction] It dozes. It wakes.",
      p("It wakes."),
      "",
    ],
    [
      "from the end of two actions at once",
      "Doze [reaction] It dozes. It fades.",
      "",
      p("It fades."),
    ],
  ])(
    "[AON-007] never matches a block that goes on %s",
    async (_what, text, afterDoze, afterNap) => {
      const r = await nap(
        [text],
        placeholder(NAP) + afterNap,
        placeholder(DOZE) + afterDoze,
        { [DOZE]: DOZE_HEAD + p("It dozes.") },
      );
      expectOpen(r);
      expect(openIn(r)).toContain(text);
    },
  );

  it("[AON-007] never joins the fields on both sides of an action that is its own entry", async () => {
    const text = "Duration 1 minute; Range 30 feet";
    const r = await run({
      blocks: [
        ...entry([TITLE, rules("It glows."), rules(text)]),
        ...entry([["heading", "NAP [one-action]"]], `${ID}/nap`, "Nap"),
      ],
      pages: {
        [PAGE]:
          HEAD +
          GLOWS +
          line(field("Range", "30 feet")) +
          placeholder(NAP) +
          line(field("Duration", "1 minute")),
      },
    });
    expectOpen(r);
    expect(openIn(r)).toEqual([text]);
  });

  it("[AON-009] pairs a block that holds both with the closest text of one page", async () => {
    const r = await nap(
      ["Nap [one-action] It sleeps all day. It deals 2d6 damage."],
      placeholder(NAP) + p("It deals 2d6 damage."),
      NAP_HEAD + p("It sleeps all day."),
    );
    expectOpen(r);
    expect(r.items[0]!.results.slice(2)).toMatchObject([
      { result: "differs", url: ORIGIN + NAP },
      { result: "aon-only", aon: "It deals 2d6 damage.", url: ORIGIN + PAGE },
    ]);
  });

  it("[AON-009] shows the address of the page that each result is from", async () => {
    const r = await nap(
      ["Nap [one-action] It sleeps."],
      placeholder(NAP) + p("It fades."),
      NAP_HEAD + p("It sleeps.") + placeholder(DOZE) + p("It wakes."),
      { [DOZE]: DOZE_HEAD + placeholder("actions/9-rest") },
    );
    expect(
      r.items[0]!.results.map(({ aon, url }) => [
        aon,
        url?.replace(ORIGIN, ""),
      ]),
    ).toEqual([
      ["Glow Mite [two-actions] Spell 8", PAGE],
      ["It glows.", PAGE],
      ["Nap [one-action]\nIt sleeps.", NAP],
      ["Doze [reaction]", DOZE],
      ["actions/9-rest", DOZE],
      ["It wakes.", NAP],
      ["It fades.", PAGE],
    ]);
  });

  describe("for a block id", () => {
    const BLOCK = `${ID}#rules-1`;
    const shell = (action: string, after: string): Promise<Run> =>
      run({
        blocks: entry([TITLE, rules("Copper Shell: It glows.")]),
        list: [{ id: BLOCK, urls: [PAGE, NAP] }],
        pages: {
          [PAGE]:
            h1("Copper Shell", "Spell 1") + GLOWS + placeholder(NAP) + after,
          [NAP]: action,
        },
      });

    it.each([
      ["only its name", h1("Nap")],
      ["a level", h1("Nap", "Feat 1", "one-action")],
      ["an action", NAP_HEAD],
    ])(
      "[AON-009] keeps the entry's text open after an action whose heading has %s",
      async (_what, action) => {
        const r = await shell(action, p("It then deals 9d6 damage."));
        expectOpen(r);
        expect(
          r.items[0]!.results.find((x) => x.aon?.includes("9d6")),
        ).not.toHaveProperty("note");
      },
    );

    it("[AON-009] notes the text of an action's page under a heading of its own", async () => {
      expectConfirmed(await shell(h1("Nap") + p("It sleeps."), ""));
    });

    it("[AON-009] keeps a section's text a note after an action in it", async () => {
      const page = (section: string): string =>
        h1("Copper Shell", "Spell 1") +
        GLOWS +
        section +
        placeholder(NAP) +
        p("It fades.");
      const checked = (section: string): Promise<Run> =>
        run({
          blocks: entry([TITLE, rules("Copper Shell: It glows.")]),
          list: [{ id: BLOCK, urls: [PAGE, NAP] }],
          pages: { [PAGE]: page(section), [NAP]: h1("Nap") },
        });
      expectConfirmed(await checked("<h2>Lore</h2>"));
      expectOpen(await checked(""));
    });
  });

  it("[AON-007] keeps the entry's text after an action under its grade", async () => {
    const page = (first: string, second: string): string =>
      h1("Glow Mite", "Item 1+") +
      grade("Commercial", "1") +
      line(field("Price", "10 credits")) +
      placeholder(NAP) +
      p(first) +
      grade("Tactical", "3") +
      line(field("Price", "60 credits")) +
      p(second);
    const graded = (first: string, second: string): Promise<Run> =>
      run({
        blocks: entry([
          KIT,
          rules(COMMERCIAL),
          rules("Nap It sleeps."),
          rules(DIM),
          rules(TACTICAL),
          rules(LIT),
        ]),
        list: [{ id: ID, urls: [PAGE, NAP] }],
        pages: {
          [PAGE]: page(first, second),
          [NAP]: h1("Nap") + p("It sleeps."),
        },
      });
    const r = await graded(DIM, LIT);
    expect(openIn(r)).not.toContain(DIM);
    expect(openIn(await graded(LIT, DIM))).toEqual(
      expect.arrayContaining([DIM, LIT]),
    );
  });
});

describe("paragraphs that the page prints as one", () => {
  const TEXTS = ["The mite glows.", "It deals 2 damage.", "It fades."];
  const rows = [TITLE, ...TEXTS.map(rules)];
  const whole = TEXTS.join(" ");

  it("[AON-007] confirms the entry and says so on each block", async () => {
    const r = await check(rows, HEAD + p(whole));
    expectConfirmed(r);
    expect(r.items[0]!.results.map((b) => b.note)).toEqual([
      undefined,
      ...TEXTS.map(() => "printed as one paragraph with its neighbours"),
    ]);
  });

  it("[AON-007] confirms it on an action's page", async () => {
    const r = await run({
      blocks: entry([TITLE, rules("Nap [one-action]"), ...TEXTS.map(rules)]),
      list: [{ id: ID, urls: [PAGE, NAP] }],
      pages: {
        [PAGE]: HEAD + placeholder(NAP),
        [NAP]: h1("Nap", "", "one-action") + p(whole),
      },
    });
    expectConfirmed(r);
  });

  it.each([
    ["a changed digit", p(whole.replace("2", "3"))],
    ["a missing full stop", p(whole.replace("damage.", "damage"))],
    ["text of its own", p(`${whole} It returns.`)],
    ["a list item", `<ul><li>${whole}</li></ul>`],
  ])("[AON-007] stays open for %s", async (_, page) => {
    expectOpen(await check(rows, HEAD + page));
  });
});

describe("an item with rows in shared tables", () => {
  const GRADES = "Commercial Tactical Advanced Superior Elite Ultimate Paragon"
    .split(" ")
    .map((name, i) => ({ name, i, level: String(i * 3) }));
  /** What the improvements up to a grade cost, the one to the grade itself being 200 credits times its place. */
  const total = (i: number): number => 100 * i * (i + 1);
  const plus = (i: number): string => (i === 0 ? "—" : `+${i}`);
  /** What Player Core prints, with invented numbers. */
  const BETTER: Record<string, string[][]> = {
    "Weapon Improvements": [
      ["Weapon Improvements"],
      [
        "Grade",
        "Level",
        "Upgrade Price",
        "Total Value",
        "Upgrades",
        "Damage Dice",
        "Traits",
      ],
      ...GRADES.map(({ name, i, level }) => [
        name,
        level,
        i === 0 ? "—" : `+${200 * i} credits`,
        i === 0 ? "—" : `${total(i)} credits`,
        `+${i}`,
        String(i + 1),
        i === 0 ? "—" : `Tracking +${i}`,
      ]),
    ],
    "Armor Improvements": [
      [
        "Grade",
        "Level",
        "Improvement Price",
        "Total Price",
        "Upgrades",
        "AC Bonus Increase",
        "Traits",
      ],
      ...GRADES.map(({ name, i, level }) => [
        name,
        level,
        i === 0 ? "—" : `+${200 * i} credits`,
        i === 0 ? "—" : `${total(i)} credits`,
        plus(i),
        plus(i),
        i === 0 ? "—" : `Resilient +${i}`,
      ]),
    ],
    "Shield Improvements": [
      [
        "Grade",
        "Level",
        "Upgrade Price",
        "Total Value",
        "Hardness",
        "HP",
        "BT",
      ],
      ...GRADES.map(({ name, i, level }) => [
        name,
        level,
        i === 0 ? "—" : `+${200 * i} credits`,
        i === 0 ? "—" : `${total(i)} credits`,
        i === 0 ? "—" : `+${i}`,
        i === 0 ? "—" : `+${20 * i}`,
        i === 0 ? "—" : `+${10 * i}`,
      ]),
    ],
  };
  const tables = (book: string, named: Record<string, string[][]>): Block[] =>
    Object.entries(named).map(([name, cells], i) =>
      block({
        id: `${book}/tables#table-${i + 1}`,
        book,
        entry: `${book}/tables`,
        kind: "table",
        headings: ["Equipment", name],
        cells,
        textSha: `sha of ${JSON.stringify(cells)}`,
      }),
    );
  const playerCore = (
    better: Record<string, string[][]> = BETTER,
  ): Record<string, string> => ({
    "raw/corpus/player-core/blocks.jsonl": jsonl(tables("player-core", better)),
  });

  const GEAR = "equipment/1-glow-mite";
  interface Kind {
    /** The table in the book. */ table: string[][];
    traits: string[];
    fields: [label: string, value: string][];
    /** The page's table of grades. */ grades?: string[][];
    level?: string;
  }
  const KINDS: Record<string, Kind> = {
    weapon: {
      table: [
        ["Simple Ranged Weapons"],
        [
          "Weapon (Commercial)",
          "Item Level",
          "Price",
          "Damage",
          "Range",
          "Reload",
          "Bulk",
          "Hands",
          "Magazine",
          "Expend",
          "Upgrades",
          "Group",
          "Weapon Traits",
        ],
        [
          "Glow Mite",
          "0",
          "30",
          "1d6 F",
          "40 ft.",
          "1",
          "2",
          "1",
          "10",
          "2",
          "1",
          "Lamp",
          "Bright, tether 30 ft.",
        ],
      ],
      traits: ["Bright", "Tether 30 ft."],
      fields: [
        ["Price", "30 credits"],
        ["Damage", "1d6 F"],
        ["Range", "40 feet"],
        ["Reload", "1"],
        ["Bulk", "2"],
        ["Hands", "1"],
        ["Magazine", "10"],
        ["Expend", "2"],
        ["Type", "Ranged"],
        ["Category", "Simple"],
        ["Group", "Lamp"],
        ["Upgrades", "1"],
      ],
      grades: [
        [
          "Grade",
          "Level",
          "Upgrade Price",
          "Total Price",
          "Upgrades",
          "Damage Dice",
          "Tracking",
        ],
        ...GRADES.map(({ name, i, level }) => [
          `${name} Glow Mite`,
          level,
          i === 0 ? "—" : `+${200 * i} credits`,
          `${i === 0 ? 30 : total(i) + 30} credits`,
          String(1 + i),
          `${1 + i}d6`,
          plus(i),
        ]),
      ],
    },
    armor: {
      table: [
        ["Light Armor"],
        [
          "Armor (Commercial)",
          "Item Level",
          "Price",
          "AC Bonus",
          "Dex Cap",
          "Check Penalty",
          "Speed Penalty",
          "Strength",
          "Bulk",
          "Upgrades",
          "Group",
          "Armor Traits",
        ],
        [
          "Glow Mite",
          "0",
          "30",
          "+1",
          "4",
          "-1",
          "-5 ft.",
          "+2",
          "2",
          "0",
          "Shell",
          "Bright",
        ],
      ],
      traits: ["Bright"],
      fields: [
        ["Price", "30 credits"],
        ["AC Bonus", "+1"],
        ["Dex Cap", "+4"],
        ["Check Penalty", "-1"],
        ["Speed Penalty", "-5 feet"],
        ["Strength", "+2"],
        ["Bulk", "2"],
        ["Category", "Light"],
        ["Group", "Shell"],
        ["Upgrades", "—"],
      ],
      grades: [
        [
          "Grade",
          "Level",
          "Upgrade Price",
          "Total Price",
          "Upgrades",
          "AC Bonus",
          "Resilient",
        ],
        ...GRADES.map(({ name, i, level }) => [
          `${name} Glow Mite`,
          level,
          i === 0 ? "—" : `+${200 * i} credits`,
          `${i === 0 ? 30 : total(i)} credits`,
          i === 0 ? "—" : String(i),
          `+${1 + i}`,
          plus(i),
        ]),
      ],
    },
    shield: {
      table: [
        [
          "Shield (Commercial)",
          "Level",
          "Price",
          "AC Bonus",
          "Speed Penalty",
          "Bulk",
          "Hardness",
          "HP (BT)",
          "Traits",
        ],
        ["Glow Mite", "0", "30", "+2", "-5 ft.", "1", "4", "18 (9)", "Bright"],
      ],
      traits: ["Bright"],
      fields: [
        ["Price", "30 credits"],
        ["AC Bonus", "+2"],
        ["Speed Penalty", "-5 feet"],
        ["Bulk", "1"],
        ["Hardness", "4"],
        ["HP (BT)", "18 (9)"],
      ],
      grades: [
        [
          "Grade",
          "Level",
          "Upgrade Price",
          "Total Price",
          "Hardness",
          "HP",
          "BT",
        ],
        ...GRADES.map(({ name, i, level }) => [
          `${name} Glow Mite`,
          level,
          i === 0 ? "—" : `+${200 * i} credits`,
          `${i === 0 ? 30 : total(i) + 30} credits`,
          String(4 + i),
          String(18 + 20 * i),
          String(9 + 10 * i),
        ]),
      ],
    },
    gear: {
      table: [
        ["Item", "Level", "Price", "Bulk", "Hands"],
        ["Glow Mite", "2", "1,200", "3", "1"],
        ["Dim Crab", "4", "70", "L", "2"],
      ],
      traits: [],
      fields: [
        ["Price", "1200 credits"],
        ["Bulk", "3"],
        ["Hands", "1"],
      ],
      level: "Item 2",
    },
  };
  const ABOUT = "The mite glows in the dark.";
  const pageFor = ({ traits: names, fields, grades, level }: Kind): string =>
    h1("Glow Mite", level) +
    (names.length > 0 ? traits(...names) : "") +
    `<div class="semicolon-delimited-list">${fields.map(([label, value]) => line(field(label, value))).join("")}</div><hr>` +
    p(ABOUT) +
    (grades === undefined
      ? ""
      : `<h2 class="title">Improvements</h2>${table(...grades)}`);
  /** An item with grades is a paragraph among others; the rest have an entry of their own. */
  const itemOf = ({
    grades,
    level = "",
  }: Kind): { id: string; blocks: Block[] } =>
    grades === undefined
      ? {
          id: ID,
          blocks: entry([
            ["heading", `GLOW MITE ${level.toUpperCase()}`],
            ["rules", ABOUT],
          ]),
        }
      : {
          id: `${ID}s#rules-1`,
          blocks: entry(
            [
              ["heading", "MITES"],
              ["rules", `Glow Mite: ${ABOUT}`],
            ],
            `${ID}s`,
            "Mites",
          ),
        };
  const checked = (
    kind: Kind,
    page: Kind = kind,
    over: Partial<World> = {},
  ): Promise<Run> => {
    const { id, blocks } = itemOf(kind);
    return run({
      blocks: [...blocks, ...tables("manual", { Lamps: kind.table })],
      list: [{ id, urls: [GEAR] }],
      pages: { [GEAR]: pageFor(page) },
      files: playerCore(),
      ...over,
    });
  };
  /** What keeps the item from being confirmed. */
  const faults = ({ items }: Run): string[] =>
    items.flatMap((i) =>
      i.results
        .filter(
          (r) =>
            r.blocking || !(isMatch(r) || (r.note && r.result !== "differs")),
        )
        .map((r) =>
          [r.result, r.cell?.column ?? r.note, r.cell?.grade]
            .filter(Boolean)
            .join(" "),
        ),
    );

  it.each(Object.entries(KINDS))(
    "[AON-012] confirms %s when the text, the row and every grade agree",
    async (_, kind) => {
      const r = await checked(kind);
      expect(faults(r)).toEqual([]);
      expectConfirmed(r);
    },
  );

  /** The value with its last number one higher, or another word. */
  const wrong = (value: string): string => {
    if (value === "—") return "1";
    const next = value.replace(/\d+(?=\D*$)/, (n) => String(Number(n) + 1));
    return next === value ? `${value}s` : next;
  };
  it.each(Object.entries(KINDS))(
    "[AON-012] reports a wrong value in every column of %s",
    async (_, kind) => {
      for (const [i, [label, value]] of kind.fields.entries()) {
        const page = {
          ...kind,
          fields: kind.fields.with(i, [label, wrong(value)]),
        };
        const r = await checked(kind, page);
        expectOpen(r);
        expect(faults(r).join()).toMatch(
          label === "HP (BT)" ? /^differs BT/ : `differs ${label}`,
        );
      }
      for (const [i, name] of kind.traits.entries()) {
        const page = { ...kind, traits: kind.traits.with(i, wrong(name)) };
        const r = await checked(kind, page);
        expectOpen(r);
        expect(faults(r).join()).toMatch(/^differs (\w+ )?Traits/);
      }
      if (kind.level !== undefined) {
        const r = await checked(kind, { ...kind, level: wrong(kind.level) });
        expectOpen(r);
        expect(faults(r)).toContain("differs Level");
      }
    },
  );

  it.each(Object.entries(KINDS).filter(([, { grades }]) => grades))(
    "[AON-013] reports a wrong value in every column and grade of the page's grade table for %s",
    async (_, kind) => {
      const [header, ...rows] = kind.grades!;
      for (const [i, cells] of rows.entries())
        for (const [j, cell] of cells.entries()) {
          const changed = rows.with(i, cells.with(j, wrong(cell)));
          const r = await checked(kind, {
            ...kind,
            grades: [header!, ...changed],
          });
          expectOpen(r);
          if (j > 0)
            expect(faults(r).join()).toContain(
              `differs ${header![j]} ${cells[0]!.split(" ")[0]!}`,
            );
        }
    },
  );

  describe("isn't confirmed", () => {
    const gear = KINDS.gear!;
    const weapon = KINDS.weapon!;
    const [names, mite] = gear.table as [string[], string[]];
    const cases: [what: string, kind: Kind, page: Kind, fault: string][] = [
      [
        "with a cell that the page lacks",
        gear,
        { ...gear, fields: gear.fields.slice(0, 2) },
        "book-only Hands",
      ],
      [
        "with a dash in Bulk that the page lacks",
        { ...gear, table: [names, mite.with(3, "—")] },
        { ...gear, fields: gear.fields.toSpliced(1, 1) },
        "book-only Bulk",
      ],
      [
        "with a statistic that the book lacks",
        gear,
        { ...gear, fields: [...gear.fields, ["Reload", "2"]] },
        "differs Reload: no row or matching block of the item has it",
      ],
      [
        "with an empty cell",
        { ...gear, table: [names, mite.with(4, "")] },
        gear,
        "differs Hands",
      ],
      [
        "with an unknown column",
        { ...gear, table: [names.with(4, "Glow"), mite] },
        gear,
        "differs Glow",
      ],
      [
        "with a grade that the book lacks",
        weapon,
        {
          ...weapon,
          grades: [
            ...weapon.grades!,
            weapon.grades![2]!.with(0, "Final Glow Mite"),
          ],
        },
        "differs",
      ],
      [
        "without a grade of the book",
        weapon,
        { ...weapon, grades: weapon.grades!.slice(0, -1) },
        "differs",
      ],
    ];
    it.each(cases)("[AON-012] %s", async (_, kind, page, fault) => {
      const r = await checked(kind, page);
      expectOpen(r);
      expect(faults(r).join("\n")).toContain(fault);
    });

    it("[AON-012] without a row that gives the page's statistics", async () => {
      const r = await checked(
        { ...gear, table: [names, ["Dim Crab", ...mite.slice(1)]] },
        gear,
      );
      expectOpen(r);
      expect(faults(r)).toContain(
        "differs Bulk: no row or matching block of the item has it",
      );
    });
  });

  describe("a paragraph of gear", () => {
    const HEADER = ["Item", "Level", "Price", "Bulk"];
    const ROW = ["Glow Mite", "2", "30", "3"];
    const item = (level: string): string => h1("Glow Mite", `Item ${level}`);
    const cost = (price: string): string =>
      line(field("Price", price), field("Bulk", "3"));
    const PAGE_OF_ROW = item("2") + cost("30") + p(ABOUT);
    const listed = (cells: string[][], body: string): Promise<Run> =>
      run({
        blocks: [
          ...entry(
            [
              ["heading", "MITES"],
              ["rules", `Glow Mite: ${ABOUT}`],
            ],
            `${ID}s`,
            "Mites",
          ),
          ...tables("manual", { Lamps: cells }),
        ],
        list: [{ id: `${ID}s#rules-1`, urls: [GEAR] }],
        pages: { [GEAR]: body },
      });

    it("[AON-012] is confirmed with its row", async () => {
      expectConfirmed(await listed([HEADER, ROW], PAGE_OF_ROW));
    });

    const NO_ROWS = [HEADER, ["Dim Crab", ...ROW.slice(1)]];
    const GRADES_HEADER = ["Item", "Price", "Bulk"];
    const cases: [what: string, cells: string[][], body: string, string[]][] = [
      [
        "a grade's level that no row has",
        [
          GRADES_HEADER,
          ["Glow Mite, commercial", "30", "3"],
          ["Glow Mite, tactical", "70", "3"],
        ],
        h1("Glow Mite", "Item") +
          p(ABOUT) +
          h2("Glow Mite (Commercial)", "Item 2") +
          cost("30") +
          h2("Glow Mite (Tactical)", "Item 5") +
          cost("70"),
        ["Level", "Level"],
      ],
      [
        "a level, Hands and Damage without a row",
        NO_ROWS,
        item("2") +
          line(field("Hands", "2")) +
          line(field("Damage", "1d6")) +
          p(ABOUT),
        ["the heading's level", "Hands", "Damage"],
      ],
      [
        "Hands without a row, below a heading without a type",
        NO_ROWS,
        h1("Glow Mite") + line(field("Hands", "2")) + p(ABOUT),
        ["Hands"],
      ],
      ["a level alone", NO_ROWS, item("2") + p(ABOUT), ["the heading's level"]],
      [
        "statistics below another heading",
        [HEADER, ROW],
        PAGE_OF_ROW +
          h2("Statistics") +
          line(field("Hands", "2"), field("Price", "77")),
        ["Hands", "Price"],
      ],
      [
        "traits below another heading",
        [HEADER, ROW],
        PAGE_OF_ROW + h2("Statistics") + traits("Bright"),
        ["Traits"],
      ],
      [
        "a table of statistics",
        [HEADER, ROW],
        PAGE_OF_ROW + table(["Type", "Level", "Price"], ["Dim", "5", "90"]),
        ["a row of a table"],
      ],
      [
        "a table with one statistic",
        [HEADER, ROW],
        PAGE_OF_ROW + table(["Size", "Price"], ["Small", "90"]),
        ["a row of a table"],
      ],
      [
        "a table with two statistics in one column",
        [HEADER, ROW],
        PAGE_OF_ROW + table(["Form", "HP (BT)"], ["Big", "20 (10)"]),
        ["a row of a table"],
      ],
      [
        "a table with its labels in the first column",
        [HEADER, ROW],
        PAGE_OF_ROW +
          "<table><tr><th>Price</th><td>77</td></tr><tr><th>Hands</th><td>2</td></tr></table>",
        ["a row of a table", "a row of a table"],
      ],
      [
        "a table with the prices of the grades",
        [HEADER, ROW],
        PAGE_OF_ROW +
          table(
            ["Version", "Upgrade Price", "Total Price"],
            ["Tactical", "9", "14"],
          ),
        ["a row of a table"],
      ],
      [
        "a table that says nothing known, below another heading",
        [HEADER, ROW],
        PAGE_OF_ROW + h2("Dim Crab") + table(["Hue", "Glow"], ["Red", "4"]),
        ["a row of a table"],
      ],
    ];
    it.each(cases)(
      "[AON-012] isn't confirmed for %s",
      async (_, cells, body, starts) => {
        const r = await listed(cells, body);
        expectOpen(r);
        expect(faults(r).map((fault) => fault.split(":")[0])).toEqual(
          starts.map((start) => `differs ${start}`),
        );
      },
    );

    it.each<[string, string, number?]>([
      [
        "a table of one row",
        `<table><tr><th>Price</th><th>77</th></tr></table>`,
      ],
      [
        "an unclear table below another heading",
        h2("Dim Crab") + table(["Hue", "Glow"], ["Red", "4", "Price 77"]),
        2,
      ],
      ["a label that isn't known", line(field("Glow", "77"))],
      [
        "a label below another heading",
        h2("Dim Crab") + line(field("Cost", "77")),
      ],
      ["the total price of a grade", line(field("Total Price", "77"))],
    ])("[AON-009] isn't confirmed for %s", async (_, extra, count = 1) => {
      const r = await listed([HEADER, ROW], PAGE_OF_ROW + extra);
      expectOpen(r);
      expect(faults(r)).toHaveLength(count);
    });

    it("[AON-009] isn't confirmed for a table when nothing says what the page is about", async () => {
      const r = await listed(
        NO_ROWS,
        h1("Glow Mite") + p(ABOUT) + table(["Price", "77"], ["Bulk", "2"]),
      );
      expectOpen(r);
      expect(faults(r)).toEqual(["aon-only"]);
    });

    it.each(["Duration", "Frequency", "Requirements", "Targets", "Trigger"])(
      "[AON-009] isn't confirmed for a %s that the book lacks",
      async (label) => {
        const extra = line(field(label, "A crab glows."));
        for (const body of [extra, h2("Dim Crab") + extra]) {
          const r = await listed([HEADER, ROW], PAGE_OF_ROW + body);
          expectOpen(r);
          expect(faults(r)).toEqual(["aon-only"]);
        }
      },
    );

    it("[AON-012] notes the level in a heading with another item's name", async () => {
      const body = PAGE_OF_ROW + h2("Dim Crab", "Item 9");
      expectConfirmed(await listed([HEADER, ROW], body));
    });

    it.each([
      ["a spell", h1("Glow Mite", "Spell 2")],
      ["a rule", h1("Glow Mite")],
    ])("[AON-009] keeps the fields of %s a note", async (_, heading) => {
      const body =
        heading +
        line(field("Range", "30 feet")) +
        line(field("Requirements", "You glow.")) +
        p(ABOUT) +
        h2("Dim Crab") +
        line(field("Damage", "1d6"));
      expectConfirmed(await listed(NO_ROWS, body));
    });
  });

  describe("listed by entry id, with a heading above the page's grade table", () => {
    const weapon = KINDS.weapon!;
    const TITLE = `<h2 class="title">Improvements</h2>`;
    const GRADE_TABLE = TITLE + table(...weapon.grades!);
    const listed = (section: string): Promise<Run> => {
      const page = pageFor(weapon);
      expect(page).toContain(GRADE_TABLE);
      return checked(weapon, weapon, {
        blocks: [
          ...entry([["heading", "GLOW MITE"], rules(ABOUT)]),
          ...tables("manual", { Lamps: weapon.table }),
        ],
        list: [{ id: ID, urls: [GEAR] }],
        pages: { [GEAR]: page.replace(GRADE_TABLE, section) },
      });
    };
    const headingOf = ({ items }: Run, name: string): unknown[] =>
      items[0]!.results
        .filter(({ aon }) => aon === name)
        .map(({ result, note }) => [result, note]);

    it("[AON-013] confirms the item with a note on the heading", async () => {
      const r = await listed(GRADE_TABLE);
      expect(faults(r)).toEqual([]);
      expectConfirmed(r);
      expect(headingOf(r, "Improvements")).toEqual([
        ["aon-only", "the heading of the grade table, which was compared"],
      ]);
    });

    const [names, ...grades] = weapon.grades!;
    const cases: [what: string, section: string, name?: string][] = [
      [
        "with text between it and the table",
        TITLE + p(DIM) + table(...weapon.grades!),
      ],
      ["with text below the table", GRADE_TABLE + p(DIM)],
      [
        "with a section of its own below the table",
        `${GRADE_TABLE}<h3 class="title">Lamps</h3>${p(DIM)}`,
      ],
      [
        "with another word",
        GRADE_TABLE.replace("Improvements", "Upgrades"),
        "Upgrades",
      ],
      [
        "with a further word",
        GRADE_TABLE.replace("Improvements", "Weapon Improvements"),
        "Weapon Improvements",
      ],
      [
        "in other capitals",
        GRADE_TABLE.replace("Improvements", "IMPROVEMENTS"),
        "IMPROVEMENTS",
      ],
      ["without a table", TITLE],
      ["with another table", TITLE + table(["Lamp", "Glow"], ["Dim", "2"])],
      [
        "with another table below the grade table",
        GRADE_TABLE + table(["Lamp", "Glow"], ["Dim", "2"]),
      ],
      [
        "with a row that the book lacks",
        TITLE + table(...weapon.grades!, grades[1]!.with(0, "Final Glow Mite")),
      ],
      [
        "with two rows of one grade",
        TITLE + table(...weapon.grades!, grades[1]!),
      ],
      [
        "with a column that the book lacks",
        TITLE +
          table([...names!, "Glow"], ...grades.map((cells) => [...cells, "1"])),
      ],
    ];
    it.each(cases)(
      "[AON-013] keeps the heading without a note %s",
      async (_, section, name = "Improvements") => {
        const r = await listed(section);
        expectOpen(r);
        expect(headingOf(r, name)).toEqual([["aon-only", undefined]]);
      },
    );
  });

  it("[AON-011] confirms a feat whose name is also in a table of items", async () => {
    const r = await run({
      blocks: [
        ...entry([["heading", "GLOW MITE FEAT 1"], rules(DIM)]),
        ...tables("manual", {
          Lamps: KINDS.gear!.table,
          Feats: [
            ["Feat", "Level", "Traits"],
            ["Glow Mite", "2", "Bright"],
          ],
        }),
      ],
      pages: { [PAGE]: h1("Glow Mite", "Feat 1") + p(DIM) },
    });
    expectConfirmed(r);
    expect(r.items[0]!.results.map((x) => x.cell)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("[AON-012] reports a result as stale when another book's improvement table changes", async () => {
    const kind = KINDS.weapon!;
    const first = await checked(kind);
    expectConfirmed(first);
    const crab = entry(
      [["heading", "DIM CRAB SPELL 1"], rules(DIM)],
      "manual/dim-crab",
      "Dim Crab",
    );
    const again = (better: Record<string, string[][]>): Promise<Run> =>
      run({
        blocks: [
          ...itemOf(kind).blocks,
          ...tables("manual", { Lamps: kind.table }),
          ...crab,
        ],
        list: [{ id: "manual/dim-crab", urls: ["spells/2-dim-crab"] }],
        pages: { "spells/2-dim-crab": h1("Dim Crab", "Spell 1") + p(DIM) },
        files: playerCore(better),
        after: first,
      });
    expect((await again(BETTER)).out).not.toContain("stale");
    const weapons = BETTER["Weapon Improvements"]!;
    const changed = weapons.with(5, weapons[5]!.with(4, "+9"));
    const { out } = await again({ ...BETTER, "Weapon Improvements": changed });
    expect(out).toContain(`stale, no longer confirmed: ${itemOf(kind).id}`);
  });
});
