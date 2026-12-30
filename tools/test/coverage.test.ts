// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../../scripts/cli.mjs";
import { testEnv } from "../../test/helpers/env.ts";
import { coverageOf, type ReleaseCoverage } from "../coverage.ts";
import { loadRoot, rel } from "../load.ts";
import {
  ENTITY,
  HOSTILE_NAME,
  RELEASE,
  RELEASE_OF,
  SOURCE,
  sourceTree,
  tempRoot,
  validTree,
} from "./helpers.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const ORC = "TEXT_ORIGIN_VERBATIM_ORC";
const PARAPHRASE = "TEXT_ORIGIN_PARAPHRASE";
const ORIGINAL = "TEXT_ORIGIN_ORIGINAL";
const NEXT = "demo/2026-02-02";

const block = (origin: string, extra = ""): string =>
  `{ origin: ${origin}, markdown: Zorblax hums softly.${extra} }`;

const report = (files: Record<string, string>): ReleaseCoverage[] =>
  coverageOf(loadRoot(tempRoot(files)));

/** The coverage of a second release that holds only `override`. */
const ofOverride = (
  override: string,
  target = "feat.example",
): ReleaseCoverage =>
  report(
    validTree({
      [`${NEXT}/release.yaml`]: RELEASE("2026-02-02"),
      [`${NEXT}/overrides/${target}.yaml`]: override,
    }),
  )[1]!;

const patch = (mask: string, entity: string): string =>
  `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: ${mask}\nentity:\n  id: feat.example\n${entity}`;

const replace = (id: string, origin: string): string =>
  `targetId: ${id}\nop: OVERRIDE_OP_REPLACE\nentity:\n${ENTITY(id, { date: "2026-02-02", origin }).replace(/^(?=.)/gm, "  ")}`;

const where = (r: ReleaseCoverage): string[] => r.others.map((b) => b.path);

describe("coverageOf", () => {
  it("[DATA-043] counts blocks by origin and entity type and lists those that are not verbatim", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
          { origin: ORC },
        ),
        "demo/2026-01-01/entities/feat/feat.other.yaml": ENTITY("feat.other", {
          origin: PARAPHRASE,
        }),
      }),
    );
    expect(coverageOf(loadRoot(root))).toEqual([
      {
        key: "demo@2026-01-01",
        counts: {
          [ORC]: { feat: 1 },
          [PARAPHRASE]: { feat: 1 },
          [ORIGINAL]: { trait: 1 },
        },
        share: 1 / 3,
        others: [
          {
            file: rel(
              join(root, "demo/2026-01-01/entities/feat/feat.other.yaml"),
            ),
            path: "text[0]",
            origin: PARAPHRASE,
            entityType: "feat",
          },
          {
            file: rel(
              join(root, "demo/2026-01-01/entities/trait/trait.general.yaml"),
            ),
            path: "text[0]",
            origin: ORIGINAL,
            entityType: "trait",
          },
        ],
        repeats: 0,
      },
    ]);
  });

  it("[DATA-043] counts nested blocks with their path", () => {
    const note = `{ activation: ACTIVATION_PASSIVE, note: { selector: { target: SELECTOR_TARGET_AC }, text: ${block(PARAPHRASE)} } }`;
    const [r] = report(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
          {
            origin: ORC,
            body: `feat: { level: 1, category: FEAT_CATEGORY_GENERAL, trigger: ${block(PARAPHRASE)} }\neffects: [${note}]`,
          },
        ),
        "demo/2026-01-01/entities/trait/trait.general.yaml": ENTITY(
          "trait.general",
          { origin: ORC },
        ),
        "demo/2026-01-01/entities/item/item.lamp.yaml": ENTITY("item.lamp", {
          origin: ORC,
          body: `item:\n  bulk: { kind: BULK_KIND_LIGHT }\n  variants:\n    - { grade: ITEM_GRADE_COMMERCIAL }\n    - grade: ITEM_GRADE_TACTICAL\n      effects: [${note}]`,
        }),
      }),
    );
    expect(where(r!).sort()).toEqual([
      "effects[0].note.text",
      "feat.trigger",
      "item.variants[1].effects[0].note.text",
    ]);
    expect(r!.counts).toEqual({
      [ORC]: { feat: 1, item: 1, trait: 1 },
      [PARAPHRASE]: { feat: 2, item: 1 },
    });
    expect(r!.share).toBe(0.5);
  });

  const TRIGGER = `  feat:\n    trigger: ${block(PARAPHRASE, "")}\n    requirements: ${block(ORIGINAL)}\n`;

  it.each(["feat.trigger", "feat.trigger.markdown"])(
    "[DATA-043] a PATCH counts the block its mask %s names, with the override's origin",
    (mask) => {
      const r = ofOverride(patch(mask, TRIGGER));
      expect(r.counts).toEqual({ [PARAPHRASE]: { feat: 1 } });
      expect(where(r)).toEqual(["entity.feat.trigger"]);
      expect(r).toMatchObject({ share: 0, repeats: 0 });
    },
  );

  it("[DATA-043] a PATCH counts every block under a field its mask names, once, as repeated", () => {
    const r = ofOverride(patch("feat,feat.trigger", TRIGGER));
    expect(r.counts).toEqual({
      [PARAPHRASE]: { feat: 1 },
      [ORIGINAL]: { feat: 1 },
    });
    expect(r.repeats).toBe(2);
  });

  it.each(["feat.trigger.page", "feat.trigger.origin", "name", "feat.level"])(
    "[DATA-043] a PATCH whose mask names only %s applies no text",
    (mask) => {
      const r = ofOverride(patch(mask, TRIGGER));
      expect(r).toMatchObject({ counts: {}, others: [], repeats: 0 });
      expect(r.share).toBeUndefined();
    },
  );

  it("[DATA-043] a PATCH of a list counts all its text as repeated", () => {
    const r = ofOverride(
      patch(
        "text,feat.trigger",
        `  text: [${block(ORC)}, ${block(ORIGINAL)}]\n${TRIGGER}`,
      ),
    );
    expect(r.counts).toEqual({
      [ORC]: { feat: 1 },
      [ORIGINAL]: { feat: 1 },
      [PARAPHRASE]: { feat: 1 },
    });
    expect(r.repeats).toBe(2);
  });

  it("[DATA-043] a PATCH doesn't count a block whose field name only starts with a masked name", () => {
    const r = ofOverride(
      patch(
        "feat.prerequisites",
        `  feat:\n    prerequisitesText: ${block(ORC)}\n`,
      ),
    );
    expect(r.counts).toEqual({});
  });

  it("[DATA-043] a REPLACE counts all its text as repeated, under its target's type", () => {
    const r = ofOverride(replace("trait.general", ORC), "trait.general");
    expect(r).toEqual({
      key: "demo@2026-02-02",
      counts: { [ORC]: { trait: 1 } },
      share: 1,
      others: [],
      repeats: 1,
    });
  });

  it("[DATA-043] a REPLACE counts every block of its entity", () => {
    const entity = ENTITY("feat.example", {
      date: "2026-02-02",
      origin: ORC,
      body: `feat: { level: 1, category: FEAT_CATEGORY_GENERAL, trigger: ${block(PARAPHRASE)}, requirements: ${block(ORIGINAL)} }`,
    });
    const r = ofOverride(
      `targetId: feat.example\nop: OVERRIDE_OP_REPLACE\nentity:\n${entity.replace(/^(?=.)/gm, "  ")}`,
    );
    expect(r.counts).toEqual({
      [ORC]: { feat: 1 },
      [PARAPHRASE]: { feat: 1 },
      [ORIGINAL]: { feat: 1 },
    });
    expect(r.repeats).toBe(3);
  });

  it("[DATA-043] an override's type is its target's id prefix", () => {
    const r = ofOverride(
      `targetId: class-feature.spin\nop: OVERRIDE_OP_PATCH\nfieldMask: text\nentity:\n  id: class-feature.spin\n  text: [${block(ORC)}]\n`,
      "class-feature.spin",
    );
    expect(r.counts).toEqual({ [ORC]: { "class-feature": 1 } });
  });

  it("[DATA-043] a REMOVE counts nothing, and a release without text has no share", () => {
    const r = ofOverride("targetId: feat.example\nop: OVERRIDE_OP_REMOVE\n");
    expect(r).toMatchObject({ counts: {}, others: [], repeats: 0 });
    expect(r.share).toBeUndefined();
  });

  it("[DATA-043] a REMOVE that carries an entity and a mask counts nothing", () => {
    const r = ofOverride(
      patch("feat.trigger", TRIGGER).replace("_PATCH", "_REMOVE"),
    );
    expect(r.counts).toEqual({});
  });

  it("[DATA-043] releases come in release order", () => {
    // By folder: alpha first. By order: beta's earlier date, then its errata between two printings.
    const releases = report({
      ...sourceTree("alpha", "SOURCE_KIND_RULEBOOK", [["2026-03-01"]]),
      ...sourceTree("beta", "SOURCE_KIND_RULEBOOK", [
        ["2026-01-01"],
        ["2026-04-01", [["beta", "2026-01-01"]]],
      ]),
    });
    expect(releases.map((r) => r.key)).toEqual([
      "beta@2026-01-01",
      "alpha@2026-03-01",
      "beta@2026-04-01",
    ]);
  });

  it("[DATA-043] throws on a document that doesn't fit the schema", () => {
    expect(() =>
      report(validTree({ "demo/source.yaml": SOURCE.replace("title:", "x:") })),
    ).toThrow("source.yaml");
  });
});

describe("bun run coverage", () => {
  const run = (...args: string[]) => {
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "tools/coverage.ts", ...args],
      {
        cwd: join(import.meta.dirname, "..", ".."),
        encoding: "utf8",
        env: testEnv(),
      },
    );
    return { status: r.status, out: r.stdout, err: r.stderr };
  };

  it("[DATA-043] exits 2 and names a missing root", () => {
    const root = join(tempRoot({}), "nowhere");
    const r = run(root);
    expect(r).toMatchObject({ status: 2, out: "" });
    expect(r.err).toContain(escapeForLog(rel(root)));
  });

  it("[DATA-043] exits 2 for a root that is a file", () => {
    const root = tempRoot({ "README.md": "x" });
    expect(run(join(root, "README.md")).status).toBe(2);
  });

  it.each([["--jsn"], ["a", "b"]])(
    "[DATA-043] exits 2 with the usage for the arguments %s %s",
    (...args) => {
      const r = run(...args.filter((a) => a !== undefined));
      expect(r.status).toBe(2);
      expect(r.err).toContain("usage:");
    },
  );

  it.each<[string, string, string]>([
    ["a YAML error", "demo/source.yaml", "id: [demo\n"],
    ["a stray file", "demo/stray.txt", "x"],
    [
      "a schema error in a source",
      "demo/source.yaml",
      SOURCE.replace("title:", "x:"),
    ],
    [
      "a schema error in a release",
      "demo/2026-01-01/release.yaml",
      `${RELEASE("2026-01-01")}x: 1\n`,
    ],
    [
      "a schema error in an entity",
      "demo/2026-01-01/entities/feat/feat.example.yaml",
      ENTITY("feat.example", { origin: "TEXT_ORIGIN_NONE" }),
    ],
    [
      "a schema error in an override",
      "demo/2026-01-01/overrides/feat.example.yaml",
      "targetId: feat.example\n",
    ],
    [
      "a field mask path that doesn't exist",
      "demo/2026-01-01/overrides/feat.example.yaml",
      patch("feat.triger", `  feat: { trigger: ${block(ORC)} }\n`),
    ],
    [
      "a field mask that names the id",
      "demo/2026-01-01/overrides/feat.example.yaml",
      patch("id", ""),
    ],
    [
      "an unquoted date",
      "demo/2026-01-01/release.yaml",
      RELEASE("2026-01-01").replace(/(releaseDate: )"([\d-]+)"/, "$1$2"),
    ],
    [
      "an alias that can't be resolved",
      "demo/2026-01-01/entities/feat/feat.example.yaml",
      "title: *Zorblax\n",
    ],
    [
      "text on the line of a block scalar indicator",
      "demo/2026-01-01/entities/feat/feat.example.yaml",
      ENTITY("feat.example").replace(
        "markdown: ",
        "markdown: | Zorblax hums. ",
      ),
    ],
    [
      "a line of a block that reads as a key",
      "demo/2026-01-01/entities/feat/feat.example.yaml",
      ENTITY("feat.example").replace(
        /markdown: .*/,
        "markdown: Trigger\n    Zorblax hums at the start of your turn, then something else: more",
      ),
    ],
    [
      "a hostile key",
      "demo/2026-01-01/release.yaml",
      `${RELEASE("2026-01-01")}"Zorblax\\n::error::pwn": 1\n`,
    ],
    [
      "a release order error",
      "demo/2026-01-01/release.yaml",
      RELEASE_OF("demo", "2026-01-01", [["demo", "2025-01-01"]]),
    ],
  ])("[DATA-043] exits 2 and names the file of %s", (_what, file, contents) => {
    const root = tempRoot(validTree({ [file]: contents }));
    const r = run(root);
    expect(r).toMatchObject({ status: 2, out: "" });
    expect(r.err).toBe(
      `coverage: cannot count the text, because these files have errors:
  ${escapeForLog(rel(join(root, file)))}
\`bun tools/validate.ts ${escapeForLog(rel(root))}\` shows the reasons.
`,
    );
  });

  it("[DATA-043] names every broken file once, escaped", () => {
    const hostile = `demo/2026-01-01/${HOSTILE_NAME}`;
    const root = tempRoot(
      validTree({ "demo/source.yaml": "x: 1\ny: 2\n", [hostile]: "x" }),
    );
    const { status, err } = run(root);
    expect(status).toBe(2);
    expect(err.split("\n").slice(1, -2).sort()).toEqual(
      [hostile, "demo/source.yaml"]
        .map((f) => `  ${escapeForLog(rel(join(root, f)))}`)
        .sort(),
    );
  });

  it("[DATA-043] an empty root reports no releases and exits 0", () => {
    const r = run(tempRoot({}));
    expect(r).toMatchObject({ status: 0, err: "" });
    expect(r.out).toContain("no releases");
  });

  const mixed = (): string =>
    tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
          { origin: ORC },
        ),
        [`${NEXT}/release.yaml`]: RELEASE("2026-02-02"),
        [`${NEXT}/overrides/feat.example.yaml`]: replace("feat.example", ORC),
        "demo/2026-03-03/release.yaml": RELEASE("2026-03-03"),
      }),
    );

  it("[DATA-043] prints the counts, the share and the notes, and no text", () => {
    const root = mixed();
    const { status, out } = run(root);
    expect(status).toBe(0);
    expect(out).toContain(
      '"demo@2026-01-01": 1 of 2 text blocks verbatim (50%)',
    );
    expect(out).toContain(`  ${ORC}: "feat" 1\n`);
    expect(out).toContain(`  ${ORIGINAL}: "trait" 1\n`);
    expect(out).toContain('"demo@2026-03-03": no text blocks');
    expect(out).toContain(
      `${escapeForLog(rel(join(root, "demo/2026-01-01/entities/trait/trait.general.yaml")))} text[0] ${ORIGINAL}`,
    );
    expect(out).toContain("1 of these blocks");
    expect(out).toContain("counts in both releases");
    expect(out).toContain("paraphrased Reserved Material is correct");
    expect(out).toContain("100% is not the goal");
    expect(out).not.toContain("invented");
  });

  it("[DATA-043] without a root reports on sources/", () => {
    const byDefault = run();
    expect(byDefault.status).toBe(0);
    expect(byDefault.out).toBe(run("sources").out);
    expect(byDefault.out).toContain("sources");
  });

  it("[DATA-043] without repeated text prints no line about repeated blocks", () => {
    const { status, out } = run(tempRoot(validTree()));
    expect(status).toBe(0);
    expect(out).toContain("0 of 2 text blocks verbatim");
    expect(out).not.toContain("of these blocks");
  });

  it("[DATA-043] rounds the share down, so 100% means every block is verbatim", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
          { origin: ORC },
        ).replace(
          /text:\n[^]*?(?=provenance)/,
          `text:\n${`  - ${block(ORC)}\n`.repeat(1999)}`,
        ),
      }),
    );
    expect(run(root).out).toContain(
      "1999 of 2000 text blocks verbatim (99.9%)",
    );
  });

  it("[DATA-043] --json prints the releases and the notes, and no text", () => {
    const root = mixed();
    const { status, out } = run("--json", root);
    expect(status).toBe(0);
    const parsed = JSON.parse(out) as { notes: string[]; releases: unknown };
    expect(parsed.releases).toEqual(
      JSON.parse(JSON.stringify(coverageOf(loadRoot(root)))),
    );
    expect(parsed.notes.join(" ")).toContain("100% is not the goal");
    expect(out).not.toContain("invented");
  });

  it("[DATA-043] escapes a hostile folder name in both outputs", () => {
    const name = "##[error]x\u2028\u2029\u007f";
    const root = tempRoot(
      Object.fromEntries(
        Object.entries(validTree()).map(([k, v]) => [
          k.replace(/^demo/, name),
          v,
        ]),
      ),
    );
    for (const args of [[root], ["--json", root]]) {
      const r = run(...args);
      expect(r.status).toBe(0);
      expect(r.out).toContain("[error]x");
      expect(r.out).not.toMatch(/[#\u2028\u2029\u007f]/);
    }
  });
});
