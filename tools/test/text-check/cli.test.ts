// SPDX-License-Identifier: Apache-2.0
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Block, RunFn } from "../../extract/types.ts";
import { bookOf, main } from "../../text-check/cli.ts";
import { hashOf } from "../../text-check/compare.ts";
import { block } from "../extract/helpers-corpus.ts";
import { RELEASE_OF, SOURCE_OF, sourceTree, tempRoot } from "../helpers.ts";
import { BLOCKS, entryBlocks } from "./fixtures.ts";

// Tests here load modules that start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const BOOKS = [
  { id: "demo", title: "Demo Book" },
  { id: "fix", title: "Demo Fixes" },
  { id: "fix-two", title: "More Demo Fixes" },
  { id: "unbuilt", title: "Unbuilt Book" },
];
const OLD = "You hum at one foe within 30 feet.";
const NEW = "You hum at one foe within 60 feet.";
const DAZED = "The foe is dazed until your next turn.";
const D1 = "2026-01-01";
const D2 = "2026-02-02";
const D3 = "2026-03-03";
const HUM = `demo/${D1}/entities/feat/feat.loud-hum.yaml`;
const DUCK = `demo/${D1}/entities/feat/feat.soft-whisper.yaml`;

const text = (markdown: string, page = "7", origin = "VERBATIM_ORC"): string =>
  `text:\n  - { origin: TEXT_ORIGIN_${origin}, page: ${page}, markdown: "${markdown}" }\n`;

const feat = (
  id: string,
  name: string,
  body: string,
  source = "demo",
  date = D1,
): string => `id: ${id}
name: ${name}
feat: { level: 1, category: FEAT_CATEGORY_GENERAL }
${body}provenance:
  sourceId: ${source}
  releaseDate: "${date}"
`;

const loudHum = (body: string, source?: string, date?: string): string =>
  feat("feat.loud-hum", "Loud Hum", body, source, date);

const replace = (body: string, source: string, date: string): string =>
  `targetId: feat.loud-hum\nop: OVERRIDE_OP_REPLACE\nentity:\n${loudHum(body, source, date).replace(/^(?=.)/gm, "  ")}`;

const patch = (mask: string, body: string): string =>
  `targetId: feat.loud-hum\nop: OVERRIDE_OP_PATCH\nfieldMask: ${mask}\nentity:\n${`id: feat.loud-hum\n${body}`.replace(/^(?=.)/gm, "  ")}`;

const demo = (body: string): Record<string, string> => ({
  ...sourceTree("demo", "SOURCE_KIND_RULEBOOK", [[D1]]),
  [HUM]: loudHum(body),
});

/** An errata source `id` of the demo source, with one override of the feat. */
const errata = (
  id: string,
  date: string,
  override: string,
  before: [string, string] = ["demo", D1],
): Record<string, string> => ({
  [`${id}/source.yaml`]: SOURCE_OF(id, "SOURCE_KIND_ERRATA", {
    amends: "demo",
  }),
  [`${id}/${date}/release.yaml`]: RELEASE_OF(id, date, [before]),
  [`${id}/${date}/overrides/feat.loud-hum.yaml`]: override,
});

/** A movement whose text the book prints under another heading. */
const fly = (body: string, source = "demo", date = D1): string =>
  feat("movement.loud-fly", "Loud Fly", body, source, date).replace(
    /^feat: .*$/m,
    "movement: {}",
  );
const FLY: Record<string, string> = {
  ...sourceTree("demo", "SOURCE_KIND_RULEBOOK", [[D1]]),
  [`demo/${D1}/entities/movement/movement.loud-fly.yaml`]: fly(
    text("You can’t think.", "13"),
  ),
};

const item = (doc: string, markdown: string): Block =>
  block({
    id: `${doc}/doc#errata-item-1`,
    entry: `${doc}/doc`,
    kind: "errata-item",
    page: null,
    text: markdown,
  });

const CORPUS: Record<string, Block[]> = {
  demo: BLOCKS,
  fix: [item("fix", 'Loud Hum: change "within 30 feet" to "within 60 feet".')],
  "fix-two": [
    item("fix-two", 'Loud Hum: change "dazed until" to "stunned until".'),
  ],
};

const ignored: RunFn = async () => ({ code: 0, stdout: "", stderr: "" });

/** Runs the command on a data root with `files`. */
async function check(
  files: Record<string, string>,
  argv: string[] = [],
  books: Record<string, Block[]> = CORPUS,
  reviewed = "[]",
) {
  const root = tempRoot(files);
  const cwd = join(root, "..");
  const corpus = join(cwd, "corpus");
  for (const [book, blocks] of Object.entries(books)) {
    mkdirSync(join(corpus, book), { recursive: true });
    writeFileSync(
      join(corpus, book, "blocks.jsonl"),
      blocks.map((b) => `${JSON.stringify(b)}\n`).join(""),
    );
  }
  const list = join(cwd, "reviewed.yaml");
  writeFileSync(list, reviewed);
  const lines: string[] = [];
  const code = await main(argv, {
    out: (line) => lines.push(...line.split("\n")),
    root,
    corpus,
    cwd,
    books: BOOKS,
    reviewed: list,
    run: ignored,
  });
  const from = lines.findIndex((l) => l.startsWith("summary:"));
  return {
    code,
    out: lines.join("\n"),
    summary: from < 0 ? undefined : lines.slice(from).join("\n"),
    file: (name: string) => join(cwd, "raw", "text-check", name),
  };
}

describe("text:check", () => {
  it("[DATA-044] exits 0 and lists the sentences that aren't stored", async () => {
    const r = await check(demo(text(`${OLD} ${DAZED}`)));
    expect(r.code).toBe(0);
    expect(r.out).toContain("They do it all day long.");
    expect(r.summary).toContain("1 entity, 1 verbatim block, 0 mismatches");
    expect(r.summary).toContain("5 sentences not stored");
    // The details go to the file too.
    expect(readFileSync(r.file("all.txt"), "utf8")).toBe(`${r.out}\n`);
  });

  it("[DATA-044] counts a line whose field is set by its label", async () => {
    const r = await check(demo(text(`${OLD} ${DAZED}`)));
    expect(r.summary).not.toContain("held");
    const set = await check({
      ...demo(""),
      [HUM]: loudHum(text(`${OLD} ${DAZED}`)).replace(
        "category: FEAT_CATEGORY_GENERAL",
        'category: FEAT_CATEGORY_GENERAL, prerequisitesText: { origin: TEXT_ORIGIN_PARAPHRASE, markdown: "trained in Humming" }',
      ),
    });
    expect(set.summary).toContain(
      "  lines that a field holds: Prerequisites 1",
    );
    expect(set.summary).toContain("4 sentences not stored");
  });

  it("[DATA-044] prints no control character of the text", async () => {
    const r = await check(demo(text("One\\u001b[2J hums.")));
    expect(r.code).toBe(1);
    expect(r.out).toContain("One [2J hums.");
  });

  it("[DATA-044] needs no text of the book for an entity without a verbatim block", async () => {
    const r = await check(demo(""), [], { fix: CORPUS.fix! });
    expect(r.code).toBe(0);
    expect(r.summary).toContain("0 entities, 0 verbatim blocks");
  });

  it("[DATA-044] exits 1 on a mismatch and ends with a summary without a word of the text", async () => {
    const files = {
      ...demo(text("You hum at one foe within.")),
      [DUCK]: feat("feat.soft-whisper", "Soft Whisper", text(OLD, "8")),
    };
    const r = await check(files, ["demo"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("cut sentence");
    expect(r.out).toContain("sentence of another entry");
    expect(r.summary).toBe(
      [
        "summary: 2 entities, 2 verbatim blocks, 2 mismatches",
        "  mismatches: feat.loud-hum 1, feat.soft-whisper 1",
        "  0 sentences not stored, 2 entries that no block uses",
      ].join("\n"),
    );
    expect(existsSync(r.file("demo.txt"))).toBe(true);
  });

  it("[DATA-049] names the entity and the entry of a block from another entry", async () => {
    const r = await check(
      demo(
        "text:\n  - origin: TEXT_ORIGIN_VERBATIM_ORC\n    page: 12\n    markdown: Speed 5 feet, fly 30 feet\n",
      ),
    );
    expect(r.code).toBe(0);
    expect(r.summary).toContain(
      "from another entry: feat.loud-hum text[0] (tb/moth)",
    );
  });

  it("[DATA-051] lists text under another heading with its headings, and counts it apart", async () => {
    const r = await check(FLY);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "text under another heading text[0] (page 13): Chapter › Dazed (Con) (tb/dazed)",
    );
    expect(r.summary).toContain("1 verbatim block, 0 mismatches");
    expect(r.summary).toContain(
      "text under another heading: movement.loud-fly text[0] (tb/dazed)",
    );
    expect(r.summary).not.toContain("Chapter");
  });

  const THINK = "You can’t think.";
  /** Two movements, of which only the second has a name that the text has. */
  const two = (body: string): Record<string, string> => ({
    ...FLY,
    [`demo/${D1}/entities/movement/movement.loud-fly.yaml`]: fly(body),
    [`demo/${D1}/entities/movement/movement.think.yaml`]: fly("")
      .replace("movement.loud-fly", "movement.think")
      .replace("Loud Fly", "Think"),
  });
  const reviewedItem = (
    markdown: string,
    { id = "movement.loud-fly", page = "13", reason = "Checked" } = {},
  ): string =>
    `- { id: ${id}, page: ${page}, sha256: ${hashOf(markdown)}, reason: "${reason}" }\n`;

  it("[DATA-055] fails on the text of another entity of the type, and shows what the reviewed list needs", async () => {
    const r = await check(two(text(THINK, "13")));
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      "MISMATCH text[0] (page 13): text of another entity (tb/dazed)",
    );
    expect(r.out).toContain(`sha256: ${hashOf(THINK)}`);
    expect(r.summary).toContain("mismatches: movement.loud-fly 1");
  });

  it("[DATA-055] fails on the text of another entity with the same name", async () => {
    const think = (owner: string, body: string): Record<string, string> => ({
      [`demo/${D1}/entities/movement/movement.think-${owner}.yaml`]: fly(body)
        .replace("movement.loud-fly", `movement.think-${owner}`)
        .replace("Loud Fly", "Think"),
    });
    const body = text(THINK, "13");
    const run = (dazed: string, moth: string) =>
      check({
        ...sourceTree("demo", "SOURCE_KIND_RULEBOOK", [[D1]]),
        ...think("dazed", dazed),
        ...think("moth", moth),
      });
    expect((await run(body, "")).code).toBe(0);
    const swapped = await run("", body);
    expect(swapped.code).toBe(1);
    expect(swapped.summary).toContain("mismatches: movement.think-moth 1");
  });

  it("[DATA-055] passes what the reviewed list names, and fails on a stale entry", async () => {
    const files = two(text(THINK, "13"));
    const run = (list: string, argv: string[] = [], data = files) =>
      check(data, argv, CORPUS, list);
    const good = await run(reviewedItem(THINK));
    expect(good.code).toBe(0);
    expect(good.summary).toContain("text under another heading: movement.loud");
    expect(good.summary).not.toContain("stale");

    const changed = await run(reviewedItem("You can’t sing."));
    expect(changed.code).toBe(1);
    expect(changed.summary).toContain("mismatches: movement.loud-fly 1");
    expect(changed.summary).toContain(
      "stale in the reviewed list: movement.loud-fly",
    );

    for (const extra of [
      reviewedItem(THINK, { page: "14" }),
      reviewedItem(THINK, { id: "movement.gone" }),
      reviewedItem(THINK, { id: "movement.think" }),
    ]) {
      const r = await run(reviewedItem(THINK) + extra);
      expect(r.code).toBe(1);
      expect(r.summary).toContain("0 mismatches");
      expect(r.summary).toContain("stale in the reviewed list: movement.");
    }
    // The text needs no review without another movement.
    expect((await run(reviewedItem(THINK), [], FLY)).code).toBe(1);
  });

  it("[DATA-055] lists a block that only the reviewed list confirms, and fails when it isn't needed", async () => {
    const WRONG = "Nobody whistles after dark.";
    const files = demo(text(WRONG));
    const item = (page = "7") =>
      reviewedItem(WRONG, { id: "feat.loud-hum", page });
    const run = (list: string, data = files) => check(data, [], CORPUS, list);
    const open = await check(files);
    expect(open.code).toBe(1);
    expect(open.out).toContain(`sha256: ${hashOf(WRONG)}`);

    const good = await run(item());
    expect(good.code).toBe(0);
    expect(good.out).toContain("confirmed on the page text[0] (page 7)");
    expect(good.summary).toContain("0 mismatches");
    expect(good.summary).toContain("confirmed on the page: feat.loud-hum 1");
    expect(good.summary).not.toContain(WRONG);

    for (const [list, data] of [
      [item("8"), files],
      [item(), demo("")],
    ] as const) {
      const r = await run(list, data);
      expect(r.code).toBe(1);
      expect(r.summary).toContain("stale in the reviewed list: feat.loud-hum");
    }

    // An errata that repeats the block doesn't list it again.
    const both = (second: string) =>
      `${text(WRONG)}${text(second).replace("text:\n", "")}`;
    const repeated = await check(
      {
        ...demo(both(DAZED)),
        ...errata("fix", D2, patch("text", both(OLD))),
      },
      [],
      { ...CORPUS, fix: [] },
      item(),
    );
    expect(repeated.out.split("confirmed on the page text[0]")).toHaveLength(2);
  });

  it("[DATA-055] judges an entry of the reviewed list only in a run that compares its entity", async () => {
    const stale = reviewedItem("You can’t sing.");
    const files = two("");
    const run = (...argv: string[]) => check(files, argv, CORPUS, stale);
    expect((await run("--id", "movement.think")).code).toBe(0);
    expect((await run("--id", "movement.loud-fly")).code).toBe(1);
    expect((await run()).code).toBe(1);

    const fixed = {
      ...demo(text(`${OLD} ${DAZED}`)),
      ...errata("fix", D2, replace(text(`${NEW} ${DAZED}`), "fix", D2)),
    };
    const hum = reviewedItem("You sing.", { id: "feat.loud-hum" });
    const versions = (...argv: string[]) => check(fixed, argv, CORPUS, hum);
    expect((await versions("demo")).code).toBe(0);
    expect((await versions()).summary).toContain("stale in the reviewed list");
  });

  it.each([
    "{}",
    "- one",
    "-",
    reviewedItem(THINK, { reason: " " }),
    reviewedItem(THINK, { page: "x" }),
    reviewedItem(THINK).replace(/sha256: ./, "sha256: "),
    reviewedItem(THINK).replace("id:", "ids:"),
    reviewedItem(THINK).replace("movement.", "Movement "),
    reviewedItem(THINK).replace(" }", ", text: loud }"),
  ])("[DATA-055] exits 2 on the malformed reviewed list %j", async (list) => {
    const r = await check(FLY, [], CORPUS, list);
    expect(r.code).toBe(2);
    expect(r.out).toContain("isn't a list of `id`");
  });

  it("[DATA-051] fails on a feat with another feat's text, and on a misspelled name", async () => {
    const swapped = await check(demo(text("You whisper to a friend.", "8")));
    expect(swapped.code).toBe(1);
    expect(swapped.summary).toContain("mismatches: feat.loud-hum 1");
    expect(swapped.summary).not.toContain("another heading");
    const files = demo(text(OLD));
    expect((await check(files)).code).toBe(0);
    files[HUM] = files[HUM]!.replace("Loud Hum", "Loud Hun");
    expect((await check(files)).code).toBe(1);
  });

  it("[DATA-044] checks a labelled field by its proto name and skips text that isn't verbatim", async () => {
    const own = await check(
      demo(text("Not the book's words.", "7", "PARAPHRASE")),
    );
    expect(own.code).toBe(0);
    expect(own.summary).toContain("0 entities, 0 verbatim blocks");
    const at = (value: string) =>
      check({
        ...demo(""),
        [HUM]: loudHum("").replace(
          "category: FEAT_CATEGORY_GENERAL",
          `category: FEAT_CATEGORY_GENERAL, prerequisitesText: { origin: TEXT_ORIGIN_VERBATIM_ORC, page: 7, markdown: "${value}" }`,
        ),
      });
    expect((await at("trained in Humming, Wisdom +2")).code).toBe(0);
    const wrong = await at("trained in Humming");
    expect(wrong.code).toBe(1);
    expect(wrong.out).toContain("feat.prerequisitesText");
  });

  it("[DATA-044] compares only the named source and entities", async () => {
    const files = {
      ...demo(text("Not in the book.")),
      [DUCK]: feat(
        "feat.soft-whisper",
        "Soft Whisper",
        text("You whisper to a friend.", "8"),
      ),
    };
    const one = await check(files, ["demo", "--id", "feat.soft-whisper"]);
    expect(one.code).toBe(0);
    expect(one.out).not.toContain("feat.loud-hum");
    for (const ids of [
      ["--id", "feat.soft-whisper", "feat.loud-hum"],
      ["--id", "feat.soft-whisper", "--id", "feat.loud-hum"],
    ])
      expect((await check(files, ids)).summary).toContain("2 entities");
  });

  it("[DATA-044] writes the details of a run with --id to a file of its own", async () => {
    const files = {
      ...demo(text(OLD)),
      [DUCK]: feat(
        "feat.soft-whisper",
        "Soft Whisper",
        text("You whisper to a friend.", "8"),
      ),
    };
    const names = async (...argv: string[]) => {
      const r = await check(files, argv);
      expect(r.code).toBe(0);
      const [name, ...others] = readdirSync(r.file(""));
      expect(others).toEqual([]);
      expect(readFileSync(r.file(name!), "utf8")).toBe(`${r.out}\n`);
      return name;
    };
    expect(await names("demo")).toBe("demo.txt");
    expect(await names("--id", "feat.loud-hum")).toBe("all-feat.loud-hum.txt");
    expect(await names("demo", "--id", "feat.loud-hum")).toBe(
      "demo-feat.loud-hum.txt",
    );
    const two = await names("--id", "feat.loud-hum", "feat.soft-whisper");
    expect(two).toMatch(/^all-feat\.loud-hum-and-1-more-[0-9a-f]{8}\.txt$/);
    expect(await names("--id", "feat.soft-whisper", "feat.loud-hum")).toBe(two);
  });

  it("[DATA-049] names an entity whose owner has none of its candidates in the summary", async () => {
    const twin = BLOCKS.filter((b) => b.entry === "tb/hum").map((b) => ({
      ...b,
      id: `${b.id}-2`,
      entry: "tb/hum-2",
    }));
    const r = await check(
      {
        ...demo(""),
        [`demo/${D1}/entities/feat/feat.loud-hum-envoy.yaml`]: feat(
          "feat.loud-hum-envoy",
          "Loud Hum",
          text(OLD),
        ),
      },
      [],
      { demo: [...BLOCKS, ...twin] },
    );
    expect(r.code).toBe(0);
    expect(r.summary).toContain(
      "candidates of which none is the owner's: feat.loud-hum-envoy 2",
    );
  });

  it.each([
    [["--what"]],
    [["demo", "other"]],
    [["--id"]],
    [["--id", "--id", "feat.loud-hum"]],
    [["other"]],
    [["--id", "feat.unknown"]],
    [["demo", "--id", "feat.loud-hum", "feat.unknown"]],
  ])("[DATA-044] exits 2 on the wrong arguments %j", async (argv) => {
    const r = await check(demo(text(OLD)), argv);
    expect(r.code).toBe(2);
    expect(r.summary).toBeUndefined();
  });

  it("[DATA-044] exits 2 when the corpus or a book isn't built", async () => {
    const none = await check(demo(text(OLD)), [], {});
    expect(none.code).toBe(2);
    expect(none.out).toContain("corpus");
    const other = await check(demo(text(OLD)), [], { fix: CORPUS["fix"]! });
    expect(other.code).toBe(2);
    expect(other.out).toContain("demo");
  });

  it("[DATA-044] exits 2 on files with errors, naming only their paths", async () => {
    const broken = await check(
      demo(`${text("Secret words.")}unknownField: Secret words\n`),
    );
    expect(broken.code).toBe(2);
    expect(broken.out).toContain("feat.loud-hum.yaml");
    expect(broken.out).not.toContain("Secret");
    // An override of an entity that isn't there fails only when the releases are applied.
    const files = {
      ...demo(text(OLD)),
      ...errata("fix", D2, replace(text(OLD), "fix", D2)),
    };
    delete files[HUM];
    const fold = await check(files);
    expect(fold.code).toBe(2);
    expect(fold.out).toContain("overrides/feat.loud-hum.yaml");
  });

  it("[DATA-047] compares a FAQ's override with the FAQ, as with an errata", async () => {
    const files = {
      ...demo(text(OLD)),
      ...errata("fix", D2, replace(text(`${NEW} ${DAZED}`), "fix", D2)),
    };
    const asErrata = await check(files, ["fix"]);
    expect(asErrata.code).toBe(0);
    const source = "fix/source.yaml";
    files[source] = files[source]!.replace("KIND_ERRATA", "KIND_FAQ");
    expect(files[source]).toContain("SOURCE_KIND_FAQ");
    const faq = await check(files, ["fix"]);
    expect([faq.code, faq.summary]).toEqual([0, asErrata.summary]);
  });

  it("[DATA-054] names the entry of a moved sentence, only for the source that moves it", async () => {
    const moved =
      "- origin: TEXT_ORIGIN_VERBATIM_ORC\n    page: 21\n    markdown: A moth joins in.\n";
    const files = {
      ...demo(text(OLD)),
      ...errata("fix", D2, patch("text", `${text(OLD)}  ${moved}`)),
      ...errata("fix-two", D3, patch("feat.level", "feat: { level: 2 }\n"), [
        "fix",
        D2,
      ]),
    };
    const books = {
      ...CORPUS,
      demo: [
        ...BLOCKS,
        ...entryBlocks("tb/end", "Last Moth", "FEAT", "21", [
          "A moth joins in.",
        ]),
      ],
      fix: [
        item("fix", "The sentence at the top of page 21 belongs to Loud Hum."),
      ],
    };
    const r = await check(files, ["fix"], books);
    expect(r.code).toBe(0);
    const note = "moved sentence, check by hand";
    expect(r.summary).toContain(`${note}: feat.loud-hum text[1] (tb/end)`);
    expect(r.out).toContain(`${note} text[1]: tb/end`);
    expect((await check(files, ["fix-two"], books)).summary).not.toContain(
      note,
    );
  });

  it("[DATA-047] compares a REPLACE with the book of its target and the errata", async () => {
    const at = (body: string, books = CORPUS) =>
      check(
        { ...demo(text(OLD)), ...errata("fix", D2, replace(body, "fix", D2)) },
        ["fix"],
        books,
      );
    const good = await at(text(`${NEW} ${DAZED}`));
    expect(good.code).toBe(0);
    expect(good.summary).toContain("1 entity, 1 verbatim block");
    expect(good.summary).toContain("changed: feat.loud-hum 1");
    expect(good.out).toContain("adds: 60");
    expect(good.out).toContain("drops: 30");
    expect(good.out).not.toContain("dropped but");
    expect(good.out).toContain("in no errata item as a whole");
    expect(good.summary).not.toContain("that drop a word");
    expect(good.summary).toContain(
      "changed sentences that no errata item has whole: feat.loud-hum 1",
    );
    const lost = await at(text("You hum at one within 60 feet."));
    expect(lost.code).toBe(0);
    expect(lost.out).toContain("dropped but in no errata item: foe");
    expect(lost.summary).toContain(
      "changed sentences that drop a word that no errata item has: feat.loud-hum 1",
    );
    expect(lost.summary).not.toContain("foe");
    expect((await at(text(`${NEW} The foe is dazed.`))).code).toBe(1);
    expect(good.out).not.toContain("kept beside");
    expect(good.summary).not.toContain("beside");
    const both = await at(text(`${OLD} ${NEW} ${DAZED}`), {
      ...CORPUS,
      fix: [item("fix", `Loud Hum: read "${NEW}"`)],
    });
    expect(both.out).not.toContain("as a whole");
    expect(both.summary).not.toContain("has whole");
    expect(both.out).toContain(`kept beside: ${OLD}`);
    expect(both.summary).toContain(
      "new sentences beside the old one that they are like: feat.loud-hum 1",
    );
    expect(both.summary).not.toContain(OLD);
  });

  it("[DATA-047] compares what a PATCH sets, by the items of the earlier errata too", async () => {
    const both = `${NEW} The foe is stunned until your next turn.`;
    const files = {
      ...demo(text(`${OLD} ${DAZED}`)),
      ...errata("fix", D2, patch("text", text(`${NEW} ${DAZED}`))),
      ...errata("fix-two", D3, patch("text", text(both)), ["fix", D2]),
    };
    const r = await check(files);
    expect(r.code).toBe(0);
    expect(r.summary).toContain("3 verbatim blocks");
    expect((await check(files, ["fix-two"])).code).toBe(0);
    // The first errata doesn't say what the second one does.
    const early = {
      ...files,
      [`fix/${D2}/overrides/feat.loud-hum.yaml`]: patch("text", text(both)),
    };
    expect((await check(early, ["fix"])).code).toBe(1);
  });

  it("[DATA-047] compares all acts of a list of which a PATCH changes one", async () => {
    const acts = (...all: string[]) =>
      all
        .map(
          (act) =>
            `    - { origin: TEXT_ORIGIN_VERBATIM_ORC, page: 14, markdown: "${act}" }\n`,
        )
        .join("");
    const body = (...all: string[]) =>
      `philosophy:\n  edicts:\n${acts(...all)}`;
    const files = (...all: string[]) => ({
      "demo/source.yaml": demo("")["demo/source.yaml"]!,
      [`demo/${D1}/release.yaml`]: demo("")[`demo/${D1}/release.yaml`]!,
      [`demo/${D1}/entities/philosophy/philosophy.humming.yaml`]: `id: philosophy.humming\nname: Humming\n${body("hum daily", "rest", "teach a hymn")}provenance:\n  sourceId: demo\n  releaseDate: "${D1}"\n`,
      "fix/source.yaml": SOURCE_OF("fix", "SOURCE_KIND_ERRATA", {
        amends: "demo",
      }),
      [`fix/${D2}/release.yaml`]: RELEASE_OF("fix", D2, [["demo", D1]]),
      [`fix/${D2}/overrides/philosophy.humming.yaml`]: `targetId: philosophy.humming\nop: OVERRIDE_OP_PATCH\nfieldMask: philosophy.edicts\nentity:\n${`id: philosophy.humming\n${body(...all)}`.replace(/^(?=.)/gm, "  ")}`,
    });
    const books = {
      ...CORPUS,
      demo: [
        ...BLOCKS,
        ...entryBlocks("tb/humming", "Humming", "PHILOSOPHY", "14", [
          "Edicts hum daily, rest, and teach a hymn",
        ]),
      ],
      fix: [
        item("fix", 'Humming: change "teach a hymn" to "teach two hymns".'),
      ],
    };
    const good = await check(
      files("hum daily", "rest", "teach two hymns"),
      [],
      books,
    );
    expect(good.code).toBe(0);
    expect(good.summary).toContain("6 verbatim blocks, 0 mismatches");
    expect(good.summary).toContain("changed: philosophy.humming 1");
    // The separators of the line are no words that the errata drops.
    expect(good.out).toMatch(/drops: a hymn$/m);
    const bad = await check(
      files("hum daily", "rest", "sing two hymns"),
      [],
      books,
    );
    expect(bad.code).toBe(1);
    expect(bad.summary).toContain("mismatches: philosophy.humming 1");
  });

  it("[DATA-047] reports a mismatch that a PATCH leaves as it was only for the release that wrote it", async () => {
    const wrong =
      "  - { origin: TEXT_ORIGIN_VERBATIM_ORC, page: 7, markdown: Not in the book. }\n";
    const files = {
      ...demo(text(OLD) + wrong),
      ...errata("fix", D2, patch("text", text(NEW) + wrong)),
    };
    const r = await check(files, ["fix"]);
    expect(r.code).toBe(0);
    expect(r.summary).toContain("1 verbatim block,");
    expect((await check(files)).code).toBe(1);
    // A patch without text needs no document of its errata.
    const level = await check(
      {
        ...demo(text(OLD)),
        ...errata("fix", D2, patch("name", "name: Hum\n")),
      },
      [],
      { demo: BLOCKS },
    );
    expect(level.code).toBe(0);
  });

  it("[DATA-047] lists text under another heading only for the release that wrote it", async () => {
    const body = text("You can’t think.", "13");
    const files = {
      ...FLY,
      ...errata(
        "fix",
        D2,
        patch("name,text", "name: Loud Flight\n" + body).replaceAll(
          "feat.loud-hum",
          "movement.loud-fly",
        ),
      ),
    };
    const label = "text under another heading";
    expect((await check(files, ["demo"])).summary).toContain(label);
    expect((await check(files, ["fix"])).summary).not.toContain(label);
  });

  it("[DATA-047] gives an override of the same source no errata items", async () => {
    const r = await check({
      ...demo(text(OLD)),
      [`demo/${D2}/release.yaml`]: RELEASE_OF("demo", D2, [["demo", D1]]),
      [`demo/${D2}/overrides/feat.loud-hum.yaml`]: replace(
        text("You hum at one friend within 30 feet."),
        "demo",
        D2,
      ),
    });
    expect(r.code).toBe(1);
  });

  it("[DATA-047] compares each verbatim block of a REPLACE, one that it keeps included", async () => {
    const wrong = "Not in the book.";
    const at = (last: string) =>
      check(
        {
          ...demo(text(`${OLD} ${last}`)),
          ...errata("fix", D2, replace(text(`${OLD} ${last}`), "fix", D2)),
        },
        ["fix"],
      );
    expect((await at(DAZED)).code).toBe(0);
    const r = await at(wrong);
    expect(r.code).toBe(1);
    expect(r.summary).toContain("1 verbatim block, 1 mismatch");
  });

  it("[DATA-049] compares an override by a source that revises a book with the target's book, without errata items", async () => {
    const at = (body: string, kind: "patch" | "replace") => {
      const files = errata(
        "fix",
        D2,
        kind === "patch" ? patch("text", body) : replace(body, "fix", D2),
      );
      return check(
        {
          ...demo(text(OLD)),
          ...files,
          "fix/source.yaml": SOURCE_OF("fix", "SOURCE_KIND_RULEBOOK", {
            revises: ["demo"],
          }),
          [`fix/${D2}/release.yaml`]: RELEASE_OF("fix", D2),
        },
        ["fix"],
        { demo: BLOCKS },
      );
    };
    for (const kind of ["patch", "replace"] as const) {
      expect((await at(text(`${OLD} ${DAZED}`), kind)).code).toBe(0);
      const r = await at(text(NEW), kind);
      expect(r.code).toBe(1);
      expect(r.summary).not.toContain("changed");
    }
  });

  it("[DATA-049] compares an entity with the book that its printedIn names", async () => {
    const at = async (body: string, printedIn: string) => {
      const files = demo(body);
      const source = "demo/source.yaml";
      return check(
        {
          ...files,
          [source]: `${files[source]}reprints:\n  - { id: fix, title: Demo Fixes, printing: First, attribution: Credit, trademarkNotice: Marks }\n`,
          [HUM]: `${files[HUM]}${printedIn}`,
        },
        [],
        {
          demo: BLOCKS,
          fix: entryBlocks("fix/hum", "Loud Hum", "FEAT", "3", [
            "You hum quietly.",
          ]),
        },
      );
    };
    const there = "  printedIn: fix\n";
    expect((await at(text("You hum quietly.", "3"), there)).code).toBe(0);
    expect((await at(text("You hum quietly.", "3"), "")).code).toBe(1);
    expect((await at(text(OLD), there)).code).toBe(1);
  });

  it("[DATA-046] finds the book that printedIn names by its id or title", () => {
    const source = {
      id: "demo",
      reprints: [
        { id: "fix", title: "Else" },
        { id: "short", title: "MORE demo fixes" },
        { id: "nowhere", title: "No Book" },
      ],
    };
    expect(bookOf(source, undefined, BOOKS)).toBe("demo");
    expect(bookOf(source, "fix", BOOKS)).toBe("fix");
    expect(bookOf(source, "short", BOOKS)).toBe("fix-two");
    expect(() => bookOf(source, "nowhere", BOOKS)).toThrow("nowhere");
    expect(() => bookOf(source, "missing", BOOKS)).toThrow("missing");
    expect(bookOf({ id: "own", title: "Unbuilt book" }, "", BOOKS)).toBe(
      "unbuilt",
    );
  });
});
