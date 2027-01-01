// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { escapeForLog, escapeRegExp } from "../../scripts/cli.mjs";
import { testEnv } from "../../test/helpers/env.ts";
import { quoted, wording } from "../../test/helpers/wording.ts";
import { FIXTURE_ROOT } from "../bundle.ts";
import type { loadConfig } from "../extract/config.ts";
import type { ExcerptEntry, ExcerptNames } from "../extract/types.ts";
import { type ValidationError, validateRoot } from "../validate.ts";
import {
  asRoot,
  bodyFor,
  ENTITY,
  HOSTILE_NAME,
  RELEASE,
  RELEASE_OF,
  SOURCE,
  SOURCE_OF,
  tempRoot,
  unreadableLink,
  validTree,
} from "./helpers.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const REPO = join(import.meta.dirname, "..", "..");
/** Entries and names that replace the excerpt books' own lists, while `entries` is set. */
const lists = vi.hoisted(() => ({
  entries: undefined as ExcerptEntry[] | undefined,
  names: undefined as ExcerptNames[] | undefined,
}));
vi.mock("../extract/config.ts", async (original) => {
  const real = await original<{ loadConfig: typeof loadConfig }>();
  return {
    ...real,
    loadConfig: (...args: Parameters<typeof loadConfig>) => {
      const config = real.loadConfig(...args);
      const { entries, names } = lists;
      if (entries === undefined) return config;
      const books = config.books.map((b) =>
        b.entries === undefined ? b : { ...b, entries, names },
      );
      return { ...config, books };
    },
  };
});

const errorsOf = (root: string, fixtures = false): ValidationError[] =>
  validateRoot(root, { fixtures });
const messages = (root: string, fixtures = false): string[] =>
  errorsOf(root, fixtures).map((e) => e.message);
const entityAt = (
  id: string,
  root: string,
  folder = id.split(".")[0]!,
): string => join(root, `demo/2026-01-01/entities/${folder}/${id}.yaml`);
const indent = (text: string): string => text.replace(/^/gm, "  ").trimEnd();
/** A listed entry of an excerpt book, named in `namedIn`. */
const listed = (
  heading: string,
  type: string,
  namedIn: ExcerptEntry["namedIn"] = [{ book: "player-core", page: "1" }],
): ExcerptEntry => ({
  heading,
  type,
  level: "1",
  pdfPages: [1],
  under: ["Hymns"],
  blocks: 1,
  blocksSha: "0".repeat(64),
  namedIn,
});
const override = (target: string, op: string, entity?: string): string =>
  `targetId: ${target}\nop: ${op}\nreason: errata\n${entity ? `entity:\n${indent(entity)}\n` : ""}`;

/** The `reprints` of a source.yaml: an entry per id, with the registered title of the one registered book. */
const reprints = (...ids: string[]): string =>
  `reprints:\n${ids
    .map(
      (id) =>
        `  - { id: ${id}, title: ${id === "pathfinder-player-core" ? "Pathfinder Player Core" : `Title of ${id}`}, printing: First, attribution: Credit of ${id}, trademarkNotice: Marks of ${id}. }\n`,
    )
    .join("")}`;

describe("schema layers per file", () => {
  it("[DATA-007] a source.yaml with an unprefixed kind fails, naming that file", () => {
    const root = tempRoot(
      validTree({
        "demo/source.yaml": SOURCE.replace("SOURCE_KIND_RULEBOOK", "RULEBOOK"),
      }),
    );
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.path === join(root, "demo/source.yaml"))).toBe(
      true,
    );
    expect(errors.map((e) => e.message)).toEqual([
      '/kind must be equal to one of the allowed values: ["SOURCE_KIND_RULEBOOK","SOURCE_KIND_ERRATA","SOURCE_KIND_FAQ","SOURCE_KIND_GUIDE","SOURCE_KIND_SCENARIO","SOURCE_KIND_ADVENTURE"]',
    ]);
  });

  it("[DATA-008] a double-set body is one error, and a valid sibling raises none", () => {
    const body = `${bodyFor("feat.double")}\nitem: {}`;
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.double.yaml": ENTITY(
          "feat.double",
          { body },
        ),
      }),
    );
    const errors = errorsOf(root);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe(entityAt("feat.double", root));
    expect(errors.some((e) => e.path === entityAt("feat.example", root))).toBe(
      false,
    );
  });

  it("[DATA-009] an entity with no body passes per file but fails per release, naming its file", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.nobody.yaml": ENTITY(
          "feat.nobody",
          { body: "" },
        ),
      }),
    );
    const errors = errorsOf(root);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe(entityAt("feat.nobody", root));
    expect(errors[0]!.message).toBe(
      "entities[1]: every entity in a release bundle must set a body [release_bundle.entity_body]",
    );
  });

  it("[DATA-009] a broken CEL rule is reported against its file: two `reprints` with one id", () => {
    const root = tempRoot(
      validTree({ "demo/source.yaml": SOURCE + reprints("tome", "tome") }),
    );
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "demo/source.yaml"),
        message: expect.stringContaining(
          "[source.reprint_ids_unique]",
        ) as string,
      },
    ]);
  });

  it("[DATA-009] a broken CEL rule deep in an entity is reported against its file", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.choosy.yaml": `${ENTITY("feat.choosy")}effects:
  - id: pick
    activation: ACTIVATION_PASSIVE
    choiceSet:
      id: pick
      prompt: Pick a spell
      filter: { kind: ENTITY_KIND_SPELL, prerequisiteSkillId: skill.humming }
`,
      }),
    );
    const errors = errorsOf(root);
    expect(errors.map((e) => e.path)).toEqual([entityAt("feat.choosy", root)]);
    expect(errors[0]?.message).toContain(
      "[choice_filter.prerequisite_skill_needs_feat_kind]",
    );
  });

  it("[DATA-009] a REPLACE override without a body fails protovalidate", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override(
          "feat.example",
          "OVERRIDE_OP_REPLACE",
          ENTITY("feat.example", { date: "2026-06-01", body: "" }),
        ),
      }),
    );
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(
      errors.every(
        (e) =>
          e.path === join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
      ),
    ).toBe(true);
  });

  it("[DATA-009] a per-release failure is skipped when a file already failed per file", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.nobody.yaml": ENTITY(
          "feat.nobody",
          { body: "" },
        ),
        "demo/2026-01-01/entities/feat/feat.bad.yaml":
          "id: feat.bad\nbogus: 1\n",
      }),
    );
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.path === entityAt("feat.bad", root))).toBe(
      true,
    );
  });
});

describe("validation", () => {
  it("[DATA-002] fails on malformed YAML", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.broken.yaml":
          "id: [unclosed\nname: x\n",
      }),
    );
    expect(messages(root).some((m) => m.startsWith("YAML parse error"))).toBe(
      true,
    );
  });

  it("[DATA-002] fails on missing required fields", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace("name: Example\n", ""),
      }),
    );
    expect(messages(root)).toEqual(["entity is missing required field `name`"]);
  });

  it("[DATA-002] fails on empty text and on missing provenance", () => {
    const empty = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace(/text:[\s\S]*?(?=provenance)/, "text: []\n"),
      }),
    );
    expect(
      messages(empty).some((m) => m.includes("missing required field `text`")),
    ).toBe(true);
    const noProv = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace(/provenance:[\s\S]*$/, ""),
      }),
    );
    expect(messages(noProv)).toEqual([
      "entity is missing required field `provenance`",
    ]);
  });

  it("[DATA-002] fails when an entity id does not match its file name", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.other-name.yaml":
          ENTITY("feat.example2"),
      }),
    );
    expect(messages(root)).toEqual([
      "entity id `feat.example2` does not match its file name `feat.other-name.yaml`",
    ]);
  });

  it("[DATA-002] fails on duplicate ids within a release", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/spell/feat.example.yaml":
          ENTITY("feat.example"),
      }),
    );
    expect(
      messages(root).some((m) =>
        m.startsWith("duplicate entity id `feat.example` in release"),
      ),
    ).toBe(true);
  });

  it("[DATA-002] fails when the release folder does not match releaseDate", () => {
    const root = tempRoot(
      validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }),
    );
    expect(messages(root)).toEqual([
      "releaseDate `2026-02-02` does not match its folder name `2026-01-01`",
    ]);
  });

  it("[DATA-002] fails on two overrides of the same target in one release", () => {
    const remove = override("feat.example", "OVERRIDE_OP_REMOVE");
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": remove,
        "demo/2026-06-01/overrides/zzz.yaml": remove,
      }),
    );
    expect(
      messages(root).some((m) =>
        m.startsWith("duplicate override of `feat.example`"),
      ),
    ).toBe(true);
  });

  it.each([
    ["name", "`name`"],
    ["feat", "`body`"],
    ["text,provenance", "`text`"],
    ["text,provenance", "`provenance`"],
  ])(
    "[DATA-002] a PATCH with mask %s that strips a required field fails on the PATCH file",
    (mask, missing) => {
      const root = tempRoot(
        validTree({
          "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
          "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n  id: feat.example\n`,
        }),
      );
      const errs = errorsOf(root).filter((e) => e.message.includes(missing));
      expect(errs.map((e) => e.path)).toEqual([
        join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
      ]);
    },
  );

  it("[DATA-002] a required field stripped by one PATCH is reported on that PATCH only, not on a later PATCH", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: text\nentity:\n  id: feat.example\n",
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: name\nentity:\n  id: feat.example\n  name: Renamed\n",
      }),
    );
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message: "patched entity is missing required field `text`",
      },
    ]);
  });

  it.each([
    [
      "no origin",
      ENTITY("feat.example").replace(
        "  - origin: TEXT_ORIGIN_ORIGINAL\n    markdown",
        "  - markdown",
      ),
      "entity is missing required field `text[0].origin`",
    ],
    [
      "an unprefixed origin",
      ENTITY("feat.example", { origin: "VERBATIM_ORC" }),
      '/text/0/origin must be equal to one of the allowed values: ["TEXT_ORIGIN_VERBATIM_ORC","TEXT_ORIGIN_PARAPHRASE","TEXT_ORIGIN_ORIGINAL"]',
    ],
  ])("[DATA-003] fails when a text block has %s", (_name, entity, message) => {
    const root = tempRoot(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": entity }),
    );
    expect(errorsOf(root)).toEqual([
      { path: entityAt("feat.example", root), message },
    ]);
  });

  it.each([
    "TEXT_ORIGIN_VERBATIM_ORC",
    "TEXT_ORIGIN_PARAPHRASE",
    "TEXT_ORIGIN_ORIGINAL",
  ])("[DATA-003] accepts the TEXT_ORIGIN value %s", (origin) => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
          { origin },
        ),
      }),
    );
    expect(messages(root)).toEqual([]);
  });

  it("[DATA-003] checks origin inside override entities too", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override(
          "feat.example",
          "OVERRIDE_OP_REPLACE",
          ENTITY("feat.example", { date: "2026-06-01", origin: "NONE" }),
        ),
      }),
    );
    const errors = errorsOf(root);
    expect(errors).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message:
          '/entity/text/0/origin must be equal to one of the allowed values: ["TEXT_ORIGIN_VERBATIM_ORC","TEXT_ORIGIN_PARAPHRASE","TEXT_ORIGIN_ORIGINAL"]',
      },
    ]);
  });
});

describe("required fields", () => {
  const remove = (text: string, ...keys: string[]): string =>
    keys.reduce(
      (t, k) => t.replace(new RegExp(`^${escapeRegExp(k)}:.*\\n`, "m"), ""),
      text,
    );

  it("[DATA-002] an entity, source or release missing its identity fields fails", () => {
    const root = tempRoot(
      validTree({
        "demo/source.yaml": remove(SOURCE, "id"),
        "demo/2026-01-01/release.yaml": remove(
          RELEASE("2026-01-01"),
          "sourceId",
          "releaseDate",
        ),
        "demo/2026-01-01/entities/feat/feat.example.yaml": remove(
          ENTITY("feat.example"),
          "id",
        ),
      }),
    );
    const errors = errorsOf(root);
    expect(errors).toContainEqual({
      path: join(root, "demo/source.yaml"),
      message: "source is missing required field `id`",
    });
    expect(errors).toContainEqual({
      path: join(root, "demo/2026-01-01/release.yaml"),
      message: "release is missing required field `sourceId`",
    });
    expect(errors).toContainEqual({
      path: join(root, "demo/2026-01-01/release.yaml"),
      message: "release is missing required field `releaseDate`",
    });
    expect(errors).toContainEqual({
      path: entityAt("feat.example", root),
      message: "entity is missing required field `id`",
    });
    expect(errors).toHaveLength(4);
  });

  it("[DATA-002] a source missing title, kind, publisher or license fails, one error each", () => {
    const root = tempRoot(
      validTree({
        "demo/source.yaml": remove(
          SOURCE,
          "title",
          "kind",
          "publisher",
          "license",
        ),
      }),
    );
    expect(messages(root).sort()).toEqual([
      "source is missing required field `kind`",
      "source is missing required field `license`",
      "source is missing required field `publisher`",
      "source is missing required field `title`",
    ]);
  });

  it("[DATA-002] a supersedes entry missing its releaseDate fails", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": `${RELEASE("2026-06-01")}supersedes:\n  - sourceId: demo\n`,
      }),
    );
    expect(messages(root)).toEqual([
      "release is missing required field `supersedes[0].releaseDate`",
    ]);
  });

  it("[DATA-002] nested required fields are enforced (effect activation, modifier bonusType, selector target)", () => {
    const effects =
      "effects:\n  - modifier:\n      selector: {}\n      value: { constant: 1 }\n";
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": `${ENTITY("feat.example")}${effects}`,
      }),
    );
    expect(messages(root).sort()).toEqual([
      "entity is missing required field `effects[0].activation`",
      "entity is missing required field `effects[0].modifier.bonusType`",
      "entity is missing required field `effects[0].modifier.selector.target`",
    ]);
  });

  it("[DATA-012] an override missing `op` or `targetId` fails", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": remove(
          override("feat.example", "OVERRIDE_OP_REMOVE"),
          "op",
        ),
        "demo/2026-06-01/overrides/trait.general.yaml": remove(
          override("trait.general", "OVERRIDE_OP_REMOVE"),
          "targetId",
        ),
      }),
    );
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message: "override is missing required field `op`",
      },
      {
        path: join(root, "demo/2026-06-01/overrides/trait.general.yaml"),
        message: "override is missing required field `targetId`",
      },
    ]);
  });

  it("[DATA-012] a PATCH partial must carry `entity.id`; fields outside its mask are not required", () => {
    const patch =
      "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: name\nentity:\n  name: Renamed\n";
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": patch,
      }),
    );
    expect(messages(root)).toEqual([
      "override is missing required field `entity.id`",
    ]);
    const ok = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": patch.replace(
          "entity:\n",
          "entity:\n  id: feat.example\n",
        ),
      }),
    );
    expect(messages(ok)).toEqual([]);
  });

  it.each([
    ["name", (e: string) => e.replace(/^name:.*\n/m, ""), "name"],
    ["text", (e: string) => e.replace(/^text:\n(?:  .*\n)*/m, ""), "text"],
    [
      "provenance",
      (e: string) => e.replace(/^provenance:\n(?:  .*\n)*/m, ""),
      "provenance",
    ],
    [
      "provenance.releaseDate",
      (e: string) => e.replace(/^ {2}releaseDate:.*\n/m, ""),
      "provenance_release_date",
    ],
    ["body", (e: string) => e.replace(/^feat:.*\n/m, ""), "body"],
    [
      "feat.category",
      (e: string) => e.replace(", category: FEAT_CATEGORY_GENERAL", ""),
      "feat_category",
    ],
  ] as const)(
    "[DATA-002] a REPLACE entity without %s is one error on its file",
    (_, drop, rule) => {
      const whole = ENTITY("feat.example").replaceAll(
        "2026-01-01",
        "2026-06-01",
      );
      const tree = (entity: string): string =>
        tempRoot(
          validTree({
            "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
            "demo/2026-06-01/overrides/feat.example.yaml": override(
              "feat.example",
              "OVERRIDE_OP_REPLACE",
              entity,
            ),
          }),
        );
      expect(messages(tree(whole))).toEqual([]);
      expect(drop(whole)).not.toBe(whole);
      const root = tree(drop(whole));
      expect(errorsOf(root)).toEqual([
        {
          path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
          message: expect.stringContaining(`[override.replace_entity_${rule}]`),
        },
      ]);
    },
  );

  it.each([
    [
      "source",
      "demo/source.yaml",
      remove(SOURCE, "attribution", "trademarkNotice"),
      "source is missing required field `attribution`",
    ],
    [
      "release",
      "demo/2026-01-01/release.yaml",
      remove(RELEASE("2026-02-02"), "sourceId"),
      "release is missing required field `sourceId`",
    ],
    [
      "entity",
      "demo/2026-01-01/entities/feat/feat.other.yaml",
      `${ENTITY("feat.example").replace("sourceId: demo", "sourceId: elsewhere")}effects:\n  - note: { selector: { target: SELECTOR_TARGET_INITIATIVE }, text: { origin: TEXT_ORIGIN_ORIGINAL, markdown: x } }\n`,
      "entity is missing required field `effects[0].activation`",
    ],
    [
      "override",
      "demo/2026-06-01/overrides/feat.other.yaml",
      "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: name\nreason: errata\nentity:\n  name: Renamed\n",
      "override is missing required field `entity.id`",
    ],
  ])(
    "[DATA-002] a %s that fails the schema layers skips its other checks",
    (_, file, contents, message) => {
      const root = tempRoot(
        validTree({
          "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
          [file]: contents,
        }),
      );
      expect(errorsOf(root)).toEqual([{ path: join(root, file), message }]);
    },
  );

  it("[DATA-012] a REMOVE that carries `entity` or `fieldMask` gets only that error", () => {
    const run = (extra: string): string[] =>
      messages(
        tempRoot(
          validTree({
            "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
            "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: errata\n${extra}`,
          }),
        ),
      );
    expect(run("entity: {}\n")).toEqual([
      "`OVERRIDE_OP_REMOVE` override must not carry `entity`",
    ]);
    expect(run("entity: { feat: { actionCost: {} } }\n")).toEqual([
      "`OVERRIDE_OP_REMOVE` override must not carry `entity`",
    ]);
    expect(run("fieldMask: name\n")).toEqual([
      "`OVERRIDE_OP_REMOVE` override must not carry `fieldMask`",
    ]);
    expect(run("fieldMask: 5\n")).toEqual([
      "`OVERRIDE_OP_REMOVE` override must not carry `fieldMask`",
    ]);
  });

  it("[DATA-007] an empty string is reported once, under the file's own label", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01").replace(
          /^releaseDate:.*$/m,
          'releaseDate: ""',
        ),
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace(/^id:.*$/m, 'id: ""'),
      }),
    );
    expect(errorsOf(root)).toHaveLength(2);
    expect(messages(root)).toEqual([
      "entity field `id` must not be empty",
      "release field `releaseDate` must not be empty",
    ]);
  });

  it.each(["name", "provenance", "provenance.page"])(
    "[DATA-007] an empty `provenance.sourceId` in a PATCH partial is one error (mask `%s`)",
    (mask) => {
      const root = tempRoot(
        validTree({
          "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
          "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: ${mask}\nreason: errata\nentity:\n  id: feat.example\n  name: Renamed\n  provenance: { sourceId: "", page: 3 }\n`,
        }),
      );
      expect(messages(root)).toEqual([
        "override field `entity.provenance.sourceId` must not be empty",
      ]);
    },
  );

  it("[DATA-012] a deeper message a PATCH partial sets must be complete, whatever its mask", () => {
    const run = (mask: string, entity: string): string[] =>
      messages(
        tempRoot(
          validTree({
            "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
            "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: ${mask}\nreason: errata\nentity:\n  id: feat.example\n${entity}`,
          }),
        ),
      );
    const missing = [
      "override is missing required field `entity.feat.actionCost.kind`",
    ];
    expect(
      run("name", "  name: Renamed\n  feat: { actionCost: { actions: 2 } }\n"),
    ).toEqual(missing);
    expect(
      run(
        "feat.actionCost.actions",
        "  feat: { actionCost: { actions: 2 } }\n",
      ),
    ).toEqual(missing);
    expect(run("name", "  name: Renamed\n  provenance: { page: 5 }\n")).toEqual(
      [],
    );
  });
});

describe("attribution", () => {
  it.each(["attribution", "trademarkNotice"])(
    "[DATA-004] fails validation when a non-fixture source lacks %s",
    (field) => {
      const root = tempRoot(
        validTree({
          "demo/source.yaml": SOURCE.replace(
            new RegExp(`^${escapeRegExp(field)}:.*\\n`, "m"),
            "",
          ),
        }),
      );
      expect(messages(root)).toEqual([
        `source is missing required field \`${field}\``,
      ]);
    },
  );

  it("[DATA-004] fixture mode comes only from the explicit flag, never from the path", () => {
    const original = SOURCE.replace("LICENSE_ORC", "LICENSE_ORIGINAL").replace(
      /^trademarkNotice:.*\n/m,
      "",
    );
    const files = validTree({ "demo/source.yaml": original });
    const root = tempRoot(
      Object.fromEntries(
        Object.entries(files).map(([k, v]) => [
          k.startsWith("../")
            ? `../fixtures/${k.slice(3)}`
            : `../fixtures/sources/${k}`,
          v,
        ]),
      ),
    );
    const fixtureLike = join(root, "..", "fixtures", "sources");
    expect(validateRoot(fixtureLike).map((e) => e.message)).toEqual([
      "source is missing required field `trademarkNotice`",
    ]);
    expect(validateRoot(fixtureLike, { fixtures: true })).toEqual([]);
  });

  it("[DATA-004] exempts only LICENSE_ORIGINAL fixture sources from trademarkNotice", () => {
    const original = SOURCE.replace("LICENSE_ORC", "LICENSE_ORIGINAL").replace(
      /^trademarkNotice:.*\n/m,
      "",
    );
    const root = tempRoot(validTree({ "demo/source.yaml": original }));
    expect(messages(root, true)).toEqual([]);
    expect(messages(root, false)).toEqual([
      "source is missing required field `trademarkNotice`",
    ]);
    const orc = tempRoot(
      validTree({
        "demo/source.yaml": SOURCE.replace(/^trademarkNotice:.*\n/m, ""),
      }),
    );
    expect(messages(orc, true)).toEqual([
      "source is missing required field `trademarkNotice`",
    ]);
  });
});

describe("ids, folders and provenance", () => {
  it("[DATA-001] the id prefix must equal the body member", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.wrong.yaml": ENTITY("feat.wrong", {
          body: "item: { level: 0 }",
        }),
      }),
    );
    expect(
      messages(root).some((m) => m.includes("body member is `item`")),
    ).toBe(true);
  });

  it("[DATA-001] class-feature.x passes in entities/class-feature/", () => {
    const file = ENTITY("class-feature.x");
    const ok = tempRoot(
      validTree({
        "demo/2026-01-01/entities/class-feature/class-feature.x.yaml": file,
      }),
    );
    expect(messages(ok)).toEqual([]);
  });

  it.each(["classFeature", "class_feature"])(
    "[DATA-001] class-feature.x under the %s folder fails",
    (folder) => {
      const root = tempRoot(
        validTree({
          [`demo/2026-01-01/entities/${folder}/class-feature.x.yaml`]:
            ENTITY("class-feature.x"),
        }),
      );
      expect(messages(root)).toEqual([
        `entity folder \`entities/${folder}/\` does not match its id prefix \`class-feature\``,
      ]);
    },
  );

  it("[DATA-019] a misnamed source folder is one error, not one per file", () => {
    const renamed = Object.fromEntries(
      Object.entries(validTree()).map(([k, v]) => [
        k.replace(/^demo\//, "demo-typo/"),
        v,
      ]),
    );
    const root = tempRoot(renamed);
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "demo-typo/source.yaml"),
        message: "source id `demo` does not match its folder name `demo-typo`",
      },
    ]);
  });

  it("[DATA-002] a misnamed release folder is one error, not one per file", () => {
    const renamed = Object.fromEntries(
      Object.entries(validTree()).map(([k, v]) => [
        k.replace(/^demo\/2026-01-01\//, "demo/2026-01-02/"),
        v,
      ]),
    );
    const root = tempRoot(renamed);
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "demo/2026-01-02/release.yaml"),
        message:
          "releaseDate `2026-01-01` does not match its folder name `2026-01-02`",
      },
    ]);
  });

  it("[DATA-019] a file value matching either the folder or the declared id is not blamed again; one matching neither is", () => {
    // source.yaml declares `other` in folder `demo`: one error there; files saying `demo` (the folder) are not re-reported.
    const root = tempRoot(
      validTree({
        "demo/source.yaml": SOURCE.replace("id: demo", "id: other"),
      }),
    );
    expect(messages(root)).toEqual([
      "source id `other` does not match its folder name `demo`",
    ]);
    const third = tempRoot(
      validTree({
        "demo/source.yaml": SOURCE.replace("id: demo", "id: other"),
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace("sourceId: demo", "sourceId: third"),
      }),
    );
    expect(messages(third)).toEqual([
      "source id `other` does not match its folder name `demo`",
      "provenance.sourceId `third` does not match source `other`",
    ]);
  });

  it("[DATA-019] provenance must name the containing source and release", () => {
    const wrongSource = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace("sourceId: demo", "sourceId: other"),
      }),
    );
    expect(messages(wrongSource)).toEqual([
      "provenance.sourceId `other` does not match source `demo`",
    ]);
    const wrongDate = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
          { date: "2026-03-03" },
        ),
      }),
    );
    expect(messages(wrongDate)).toEqual([
      "provenance.releaseDate `2026-03-03` does not match release `2026-01-01`",
    ]);
  });

  it("[DATA-019] a REPLACE override entity is checked too", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override(
          "feat.example",
          "OVERRIDE_OP_REPLACE",
          ENTITY("feat.example", { date: "2026-01-01" }),
        ),
      }),
    );
    expect(messages(root)).toEqual([
      "provenance.releaseDate `2026-01-01` does not match release `2026-06-01`",
    ]);
  });

  const strip = (text: string, prov: string): string =>
    text.replace(/^provenance:\n(?:  .*\n)*/m, `provenance: ${prov}\n`);

  it.each(["{ page: 2 }", "{}"])(
    "[DATA-019] provenance %s must carry sourceId and releaseDate",
    (prov) => {
      const root = tempRoot(
        validTree({
          "demo/2026-01-01/entities/feat/feat.example.yaml": strip(
            ENTITY("feat.example"),
            prov,
          ),
        }),
      );
      expect(errorsOf(root)).toEqual([
        {
          path: entityAt("feat.example", root),
          message: "entity is missing required field `provenance.sourceId`",
        },
        {
          path: entityAt("feat.example", root),
          message: "entity is missing required field `provenance.releaseDate`",
        },
      ]);
    },
  );

  it("[DATA-019] a replacing override's provenance must carry sourceId and releaseDate", () => {
    const replace = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override(
          "feat.example",
          "OVERRIDE_OP_REPLACE",
          strip(ENTITY("feat.example"), "{ page: 2 }"),
        ),
      }),
    );
    expect(messages(replace)).toEqual([
      "a REPLACE override's entity must set provenance.sourceId [override.replace_entity_provenance_source_id]",
      "a REPLACE override's entity must set provenance.releaseDate [override.replace_entity_provenance_release_date]",
    ]);
  });

  it("[DATA-001] loads the committed fixture source cleanly", () => {
    expect(validateRoot(FIXTURE_ROOT, { fixtures: true })).toEqual([]);
  });
});

describe("validate CLI", () => {
  /** A tree whose file name holds a line break and `##[`, and whose override's fieldMask holds `\n::error::`. */
  const probe = (): string =>
    tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.x\n##[error]y.yaml": "id: x\n",
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          'targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: "name\\n::error::x"\nentity:\n  id: feat.example\n',
      }),
    );

  it("[DATA-021] prints each error's path and message through escapeForLog", () => {
    const root = probe();
    const base = dirname(root);
    const errors = errorsOf(root);
    expect(errors.some((e) => e.path.includes("\n##[error]"))).toBe(true);
    expect(errors.some((e) => e.message.includes("\n::error::"))).toBe(true);
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", join(REPO, "tools", "validate.ts"), "sources"],
      { cwd: base, encoding: "utf8", env: testEnv() },
    );
    const lines = errors.map(
      (e) =>
        `ERROR ${escapeForLog(relative(base, e.path))}: ${escapeForLog(e.message)}`,
    );
    expect(r.stdout).toBe(
      `${lines.join("\n")}\nvalidate sources: 1 source(s), 2 release(s), 3 entities, ${errors.length} error(s)\n`,
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(1);
  });

  it.skipIf(asRoot)(
    "[DATA-021] prints an error it didn't expect through errorForLog and exits 1",
    () => {
      // Kills dropping main's catch: Bun's own report prints the path's line break and `::error::` as they are.
      const root = tempRoot(validTree());
      unreadableLink(root);
      const r = spawnSync(
        process.execPath,
        ["--no-env-file", join(REPO, "tools", "validate.ts"), "sources"],
        { cwd: dirname(root), encoding: "utf8", env: testEnv() },
      );
      expect(r).toMatchObject({ status: 1, stdout: "" });
      expect(r.stderr).toMatch(
        wording('validate: "', `'${quoted(join("sources", HOSTILE_NAME))}'"`),
      );
    },
  );
});

describe("text origin against source license", () => {
  const VERBATIM = "TEXT_ORIGIN_VERBATIM_ORC";
  const withLicense = (
    license: string,
    extra: Record<string, string> = {},
  ): Record<string, string> =>
    validTree({
      "demo/source.yaml": SOURCE.replace("LICENSE_ORC", license),
      ...extra,
    });
  const entityWith = (origin: string): string =>
    ENTITY("feat.example", { origin });
  const later = (name: string, content: string): Record<string, string> => ({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    [`demo/2026-06-01/overrides/${name}.yaml`]: content,
  });
  const patchText = (origin: string): string =>
    `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: text\nentity:\n  id: feat.example\n  text:\n    - origin: ${origin}\n      markdown: Invented.\n`;
  const message = (origin: string, field: string, license: string): string =>
    `Text origin \`${origin}\` in ${field} is not allowed for a ${license} source`;

  it("[DATA-030] a CUP_REFERENCE source rejects VERBATIM_ORC entity text", () => {
    const root = tempRoot(
      withLicense("LICENSE_CUP_REFERENCE", {
        "demo/2026-01-01/entities/feat/feat.example.yaml": entityWith(VERBATIM),
      }),
    );
    expect(errorsOf(root)).toEqual([
      {
        path: entityAt("feat.example", root),
        message: message(VERBATIM, "Entity.text", "LICENSE_CUP_REFERENCE"),
      },
    ]);
  });

  it("[DATA-030] an ORIGINAL source rejects PARAPHRASE in FeatBody.trigger", () => {
    const trigger =
      "feat: { level: 1, category: FEAT_CATEGORY_GENERAL, trigger: { origin: TEXT_ORIGIN_PARAPHRASE, markdown: Invented trigger. } }";
    const root = tempRoot(
      withLicense("LICENSE_ORIGINAL", {
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
          { body: trigger },
        ),
      }),
    );
    expect(
      errorsOf(root, true).filter((e) => e.message.startsWith("Text origin")),
    ).toEqual([
      {
        path: entityAt("feat.example", root),
        message: message(
          "TEXT_ORIGIN_PARAPHRASE",
          "FeatBody.trigger",
          "LICENSE_ORIGINAL",
        ),
      },
    ]);
  });

  it.each([
    "TEXT_ORIGIN_VERBATIM_ORC",
    "TEXT_ORIGIN_PARAPHRASE",
    "TEXT_ORIGIN_ORIGINAL",
  ])("[DATA-030] an ORC source accepts %s", (origin) => {
    const root = tempRoot(
      withLicense("LICENSE_ORC", {
        "demo/2026-01-01/entities/feat/feat.example.yaml": entityWith(origin),
      }),
    );
    expect(errorsOf(root)).toEqual([]);
  });

  it.each(["TEXT_ORIGIN_PARAPHRASE", "TEXT_ORIGIN_ORIGINAL"])(
    "[DATA-030] a CUP_REFERENCE source accepts %s",
    (origin) => {
      const root = tempRoot(
        withLicense("LICENSE_CUP_REFERENCE", {
          "demo/2026-01-01/entities/feat/feat.example.yaml": entityWith(origin),
        }),
      );
      expect(errorsOf(root)).toEqual([]);
    },
  );

  it("[DATA-030] a disallowed origin in an override's PATCH partial is reported against the override file", () => {
    const root = tempRoot(
      withLicense(
        "LICENSE_CUP_REFERENCE",
        later("feat.example", patchText(VERBATIM)),
      ),
    );
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message: message(VERBATIM, "Entity.text", "LICENSE_CUP_REFERENCE"),
      },
    ]);
  });

  it("[DATA-030] a disallowed origin in a REPLACE override entity is reported", () => {
    const root = tempRoot(
      withLicense(
        "LICENSE_CUP_REFERENCE",
        later(
          "feat.example",
          override(
            "feat.example",
            "OVERRIDE_OP_REPLACE",
            ENTITY("feat.example", { origin: VERBATIM, date: "2026-06-01" }),
          ),
        ),
      ),
    );
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message: message(VERBATIM, "Entity.text", "LICENSE_CUP_REFERENCE"),
      },
    ]);
  });

  const crossSource = (coreLicense: string, errataLicense: string): string =>
    tempRoot({
      "core/source.yaml": SOURCE_OF("core", "SOURCE_KIND_RULEBOOK", {
        core: true,
      }).replace("LICENSE_ORC", coreLicense),
      "core/2026-01-01/release.yaml": RELEASE_OF("core", "2026-01-01"),
      "core/2026-01-01/entities/trait/trait.general.yaml": ENTITY(
        "trait.general",
      ).replace("sourceId: demo", "sourceId: core"),
      "core/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
        "feat.example",
        { origin: "TEXT_ORIGIN_ORIGINAL" },
      ).replace("sourceId: demo", "sourceId: core"),
      "errata/source.yaml": SOURCE_OF("errata", "SOURCE_KIND_ERRATA", {
        amends: "core",
      }).replace("LICENSE_ORC", errataLicense),
      "errata/2026-06-01/release.yaml": RELEASE_OF("errata", "2026-06-01"),
      "errata/2026-06-01/overrides/feat.example.yaml": patchText(VERBATIM),
      "../reserved-terms.yaml": "[]\n",
    });

  it("[DATA-030] an override is checked against the license of the source that holds its file, not its target's", () => {
    const root = crossSource("LICENSE_ORC", "LICENSE_CUP_REFERENCE");
    expect(errorsOf(root)).toEqual([
      {
        path: join(root, "errata/2026-06-01/overrides/feat.example.yaml"),
        message: message(VERBATIM, "Entity.text", "LICENSE_CUP_REFERENCE"),
      },
    ]);
  });

  it("[DATA-030] an ORC override of a CUP_REFERENCE entity accepts VERBATIM_ORC", () => {
    expect(
      errorsOf(crossSource("LICENSE_CUP_REFERENCE", "LICENSE_ORC")),
    ).toEqual([]);
  });

  it("[DATA-030] a document that fails the schema is not walked", () => {
    const broken = entityWith(VERBATIM).replace(
      "provenance:",
      "bogus: 1\nprovenance:",
    );
    const root = tempRoot(
      withLicense("LICENSE_CUP_REFERENCE", {
        "demo/2026-01-01/entities/feat/feat.example.yaml": broken,
      }),
    );
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.message.startsWith("Text origin"))).toBe(false);
  });

  it.each([
    [
      "an invalid source.yaml",
      { "demo/source.yaml": SOURCE.replace("LICENSE_ORC", "LICENSE_BOGUS") },
    ],
    ["no source.yaml", { "demo/source.yaml": null }],
  ])(
    "[DATA-030] a source with %s is skipped, its own error is reported once (DATA-001)",
    (_name, files) => {
      const tree = validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": entityWith(VERBATIM),
      });
      for (const [k, v] of Object.entries(files)) {
        if (v === null) delete tree[k];
        else tree[k] = v;
      }
      const errors = errorsOf(tempRoot(tree));
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.message.startsWith("Text origin"))).toBe(
        false,
      );
    },
  );

  it("[DATA-030] a misshapen REMOVE override gets only its shape error", () => {
    const misshapen = `targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: errata\nentity:\n  id: feat.example\n  text:\n    - origin: ${VERBATIM}\n      markdown: Invented.\n`;
    const root = tempRoot(
      withLicense("LICENSE_CUP_REFERENCE", later("feat.example", misshapen)),
    );
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.message.startsWith("Text origin"))).toBe(false);
  });
});

describe("sources of an excerpt book", () => {
  const LISTED = /list of entries|listed heading/;
  const errors = (
    id: string,
    files: Record<string, string>,
    source = SOURCE_OF(id),
  ): ValidationError[] =>
    errorsOf(
      tempRoot(
        validTree({
          [`${id}/source.yaml`]: source,
          [`${id}/2026-01-01/release.yaml`]: RELEASE_OF(id, "2026-01-01"),
          ...Object.fromEntries(
            Object.entries(files).map(([k, v]) => [
              `${id}/2026-01-01/${k}`,
              v.replace("sourceId: demo", `sourceId: ${id}`),
            ]),
          ),
        }),
      ),
    ).filter((e) => LISTED.test(e.message));
  const BOOK = "pathfinder-player-core";
  const named = (id: string, name: string): string =>
    ENTITY(id).replace("name: Example", `name: ${name}`);

  it("[DATA-042] listed entries are allowed", () => {
    expect(
      errors(BOOK, {
        "entities/feat/feat.forager.yaml": named("feat.forager", "Forager"),
        "entities/spell/spell.goblin-pox.yaml": named(
          "spell.goblin-pox",
          "Goblin Pox",
        ),
      }),
    ).toEqual([]);
  });

  it("[DATA-042] an entity that isn't listed is refused, by the source's id or its title", () => {
    const files = {
      "entities/feat/feat.other.yaml": ENTITY("feat.other"),
      "entities/feat/feat.goblin-pox.yaml": named(
        "feat.goblin-pox",
        "Goblin Pox",
      ),
    };
    const byId = errors(BOOK, files);
    expect(byId.map((e) => e.path.split("/").at(-1) ?? "").sort()).toEqual([
      "feat.goblin-pox.yaml",
      "feat.other.yaml",
    ]);
    expect(byId[0]?.message).toContain("tools/extract/books.yaml");
    const titled = SOURCE_OF("borrowed").replace(
      "title: Demo Source",
      "title: PATHFINDER player core",
    );
    expect(errors("borrowed", files, titled)).toHaveLength(2);
    expect(errors("borrowed", files)).toEqual([]);
  });

  it("[DATA-042] a listed cantrip or focus spell is a spell, and a type without a prefix is refused", () => {
    lists.entries = [
      listed("Moon Jar", "CANTRIP"),
      listed("Night Hum", "FOCUS"),
      listed("Tin Key", "ITEM"),
    ];
    try {
      const found = errors(BOOK, {
        "entities/spell/spell.moon-jar.yaml": named(
          "spell.moon-jar",
          "Moon Jar",
        ),
        "entities/spell/spell.night-hum.yaml": named(
          "spell.night-hum",
          "Night Hum",
        ),
        "entities/item/item.tin-key.yaml": named("item.tin-key", "Tin Key"),
      });
      expect(found.map((e) => e.path.split("/").at(-1))).toEqual([
        "item.tin-key.yaml",
      ]);
    } finally {
      lists.entries = undefined;
    }
  });

  it.each(["Moon's Jar", "Moon’s Jar"])(
    "[DATA-042] the id of the listed heading %s has no apostrophe",
    (heading) => {
      lists.entries = [listed(heading, "SPELL")];
      try {
        const found = errors(BOOK, {
          "entities/spell/spell.moons-jar.yaml": named(
            "spell.moons-jar",
            heading,
          ),
          "entities/spell/spell.moon-s-jar.yaml": named(
            "spell.moon-s-jar",
            heading,
          ),
          "entities/spell/spell.moons-jar-envoy.yaml": named(
            "spell.moons-jar-envoy",
            heading,
          ),
        });
        expect(
          found
            .map((e) => e.path.split("/").at(-1) ?? "")
            .sort((a, b) => (a < b ? -1 : 1)),
        ).toEqual(["spell.moon-s-jar.yaml", "spell.moons-jar-envoy.yaml"]);
      } finally {
        lists.entries = undefined;
      }
    },
  );

  it("[DATA-042] a listed entry keeps its printed name", () => {
    const found = errors(BOOK, {
      "entities/feat/feat.forager.yaml": named("feat.forager", "Gatherer"),
    });
    expect(found.map((e) => e.message)).toEqual([
      "name `Gatherer` is not the listed heading `Forager`",
    ]);
  });

  it("[DATA-042] a PATCH or REPLACE needs a listed target, a REMOVE doesn't", () => {
    const patch = (target: string, name: string): string =>
      `${override(target, "OVERRIDE_OP_PATCH", `name: ${name}`)}fieldMask: name\n`;
    expect(
      errors(BOOK, {
        "overrides/feat.other.yaml": patch("feat.other", "Other"),
        "overrides/feat.forager.yaml": patch("feat.forager", "Gatherer"),
        "overrides/feat.gone.yaml": override("feat.gone", "OVERRIDE_OP_REMOVE"),
        "overrides/feat.swapped.yaml": override(
          "feat.swapped",
          "OVERRIDE_OP_REPLACE",
          ENTITY("feat.swapped"),
        ),
      })
        .map((e) => e.path.split("/").at(-1) ?? "")
        .sort(),
    ).toEqual(["feat.forager.yaml", "feat.other.yaml", "feat.swapped.yaml"]);
  });
});

describe("entities that only another book prints", () => {
  const BOOK = "pathfinder-player-core";
  const SELF = "player-core";
  const DAY = "2026-01-01";
  beforeEach(() => {
    lists.entries = [
      listed("Moon Jar", "SPELL"),
      listed("Night Hum", "FOCUS", [
        { book: "galaxy-guide", page: "3" },
        { book: "tech-core", page: "9", errata: "player-core-errata" },
      ]),
    ];
    lists.names = [
      {
        kind: "language",
        page: "7",
        names: ["Oldtongue", "Reedspeak"],
        namedIn: [{ book: SELF, page: "51" }],
      },
      {
        kind: "language",
        page: "8",
        names: ["Hillcant"],
        namedIn: [{ book: "galaxy-guide", page: "3" }],
      },
    ];
  });
  afterEach(() => {
    lists.entries = undefined;
    lists.names = undefined;
  });

  const entity = (
    id: string,
    name: string,
    { source = SELF, printedIn = BOOK, date = DAY } = {},
  ): string =>
    `${ENTITY(id, { date }).replace("name: Example", `name: ${name}`).replace("sourceId: demo", `sourceId: ${source}`)}${printedIn && `  printedIn: ${printedIn}\n`}`;
  /** A tree of `validTree` plus one source with a release that holds `files`. */
  const treeOf = (
    files: Record<string, string>,
    source = SELF,
    yaml = SOURCE_OF(source) + reprints(BOOK),
  ): string =>
    tempRoot(
      validTree({
        [`${source}/source.yaml`]: yaml,
        [`${source}/${DAY}/release.yaml`]: RELEASE_OF(source, DAY),
        ...Object.fromEntries(
          Object.entries(files).map(([k, v]) => [
            k.includes("/source.yaml") ||
            k.includes("/release.yaml") ||
            /^\S+\/\d{4}-/.test(k)
              ? k
              : `${source}/${DAY}/${k}`,
            v,
          ]),
        ),
      }),
    );
  /** `<path under the root>: <message>` of each error. */
  const found = (root: string): string[] =>
    errorsOf(root).map((e) => `${relative(root, e.path)}: ${e.message}`);
  const at = (id: string, source = SELF): string =>
    `${source}/${DAY}/entities/${id.split(".")[0]}/${id}.yaml`;
  const one = (id: string, text: string): Record<string, string> => ({
    [`entities/${id.split(".")[0]}/${id}.yaml`]: text,
  });
  const unlisted = (id: string, name: string, title: string): string =>
    `\`${id}\` (${name}) is not on the list of entries that may come from ${title} (tools/extract/books.yaml)`;
  const PATHFINDER = "Pathfinder Player Core";

  it("[DATA-042] listed entries and names of the reprinted book are allowed", () => {
    expect(
      found(
        treeOf({
          ...one("spell.moon-jar", entity("spell.moon-jar", "Moon Jar")),
          ...one("language.old", entity("language.old", "Oldtongue")),
          ...one("language.reed", entity("language.reed", "Reedspeak")),
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    ["a name the list lacks", "spell.sun-jar", "Sun Jar"],
    ["a listed heading in other case", "spell.moon-jar", "Moon jar"],
    ["a listed heading of another type", "trait.moon-jar", "Moon Jar"],
    ["a listed name of another kind", "spell.old", "Oldtongue"],
    ["a listed entry's name on a language", "language.moon", "Moon Jar"],
  ])("[DATA-042] `printedIn` with %s is refused", (_, id, name) => {
    expect(found(treeOf(one(id, entity(id, name))))).toEqual([
      `${at(id)}: ${unlisted(id, name, PATHFINDER)}`,
    ]);
  });

  it("[DATA-042] an entity without `printedIn` is not compared with the list", () => {
    expect(
      found(
        treeOf({
          ...one("spell.moon-jar", entity("spell.moon-jar", "Moon Jar")),
          ...one("spell.own", entity("spell.own", "Own", { printedIn: "" })),
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "an entry",
      "spell.night-hum",
      "Night Hum",
      "galaxy-guide, player-core-errata",
    ],
    ["a name", "language.hill", "Hillcant", "galaxy-guide"],
  ])(
    "[DATA-042] %s is refused in a source that its `namedIn` doesn't name",
    (_, id, name, books) => {
      expect(found(treeOf(one(id, entity(id, name))))).toEqual([
        `${at(id)}: \`${id}\` (${name}) may come from ${PATHFINDER} only in a source of a book that names it (${books}), not in \`${SELF}\` (tools/extract/books.yaml)`,
      ]);
    },
  );

  it.each(["galaxy-guide", "player-core-errata"])(
    "[DATA-042] an entry is allowed in a source of any book or errata that names it: %s",
    (source) => {
      const files = one(
        "spell.night-hum",
        entity("spell.night-hum", "Night Hum", { source }),
      );
      expect(found(treeOf(files, source))).toEqual([]);
    },
  );

  it("[DATA-042] an entry that an errata names is refused in the source of the book", () => {
    const source = "tech-core";
    const files = one(
      "spell.night-hum",
      entity("spell.night-hum", "Night Hum", { source }),
    );
    expect(found(treeOf(files, source))).toEqual([
      expect.stringContaining("not in `tech-core`"),
    ]);
  });

  it("[DATA-042] a source is of the naming book by its title too, compared without case", () => {
    const files = one(
      "spell.moon-jar",
      entity("spell.moon-jar", "Moon Jar", { source: "borrowed" }),
    );
    const yaml = SOURCE_OF("borrowed") + reprints(BOOK);
    const titled = yaml.replace(
      "title: Demo Source",
      "title: STARFINDER player core",
    );
    expect(found(treeOf(files, "borrowed", titled))).toEqual([]);
    expect(found(treeOf(files, "borrowed", yaml))).toEqual([
      expect.stringContaining("not in `borrowed`"),
    ]);
  });

  it("[DATA-042] the reprinted book is found by title, and one without a list allows nothing", () => {
    const files = one(
      "spell.moon-jar",
      entity("spell.moon-jar", "Moon Jar", { printedIn: "tome" }),
    );
    const yaml = SOURCE_OF(SELF) + reprints("tome");
    expect(
      found(
        treeOf(
          files,
          SELF,
          yaml.replace("Title of tome", "PATHFINDER player core"),
        ),
      ),
    ).toEqual([]);
    for (const title of ["Title of tome", "Starfinder Player Core"])
      expect(
        found(treeOf(files, SELF, yaml.replace("Title of tome", title))),
      ).toEqual([
        `${at("spell.moon-jar")}: ${unlisted("spell.moon-jar", "Moon Jar", title)}`,
      ]);
  });

  it("[DATA-046] `printedIn` names one of the source's own `reprints`", () => {
    const id = "spell.moon-jar";
    const stray = entity(id, "Moon Jar", { printedIn: "tome" });
    const message = `${at(id)}: provenance.printedIn \`tome\` is not the id of one of the \`reprints\` of source \`${SELF}\``;
    expect(found(treeOf(one(id, stray), SELF, SOURCE_OF(SELF)))).toEqual([
      message,
    ]);
    // Another source's reprints don't count.
    const other = entity("spell.moon-pot", "Moon Jar", {
      source: "galaxy-guide",
      printedIn: "tome",
    });
    expect(
      found(
        treeOf(
          {
            ...one(id, stray),
            "galaxy-guide/source.yaml":
              SOURCE_OF("galaxy-guide") + reprints("tome"),
            [`galaxy-guide/${DAY}/release.yaml`]: RELEASE_OF(
              "galaxy-guide",
              DAY,
            ),
            [at("spell.moon-pot", "galaxy-guide")]: other,
          },
          SELF,
          SOURCE_OF(SELF),
        ),
      ),
    ).toContain(message);
  });

  it("[DATA-046] a `reprints` entry that no entity names is an error on source.yaml", () => {
    const files = one("spell.moon-jar", entity("spell.moon-jar", "Moon Jar"));
    const yaml = SOURCE_OF(SELF) + reprints(BOOK, "tome");
    const message = `${SELF}/source.yaml: \`reprints\` entry \`tome\` is named by no entity's provenance.printedIn`;
    expect(found(treeOf(files, SELF, yaml))).toEqual([message]);
    // A file of the source that fails may be the one that names it.
    const bad = { ...files, "entities/feat/feat.bad.yaml": "id: feat.bad\n" };
    expect(found(treeOf(bad, SELF, yaml))).not.toContain(message);
  });

  const LATER = "2026-06-01";
  const patched = (entityLines: string, mask: string): string =>
    `${override("spell.moon-jar", "OVERRIDE_OP_PATCH", `id: spell.moon-jar\n${entityLines}`)}fieldMask: ${mask}\n`;
  const later = (text: string, printedIn: string = BOOK): string =>
    treeOf({
      ...one(
        "spell.moon-jar",
        entity("spell.moon-jar", "Moon Jar", { printedIn }),
      ),
      ...one("language.old", entity("language.old", "Oldtongue")),
      [`${SELF}/${LATER}/release.yaml`]: RELEASE_OF(SELF, LATER, [[SELF, DAY]]),
      [`${SELF}/${LATER}/overrides/spell.moon-jar.yaml`]: text,
    });
  const overridePath = `${SELF}/${LATER}/overrides/spell.moon-jar.yaml`;

  it("[DATA-042] a REPLACE and a PATCH are checked, on the override's file", () => {
    const id = "spell.moon-jar";
    const refused = [`${overridePath}: ${unlisted(id, "Sun Jar", PATHFINDER)}`];
    const swap = (name: string): string =>
      override(id, "OVERRIDE_OP_REPLACE", entity(id, name, { date: LATER }));
    expect(found(later(swap("Moon Jar")))).toEqual([]);
    expect(found(later(swap("Sun Jar")))).toEqual(refused);
    // The PATCH changes the name of an entity that has `printedIn` already.
    expect(found(later(patched("name: Sun Jar", "name")))).toEqual(refused);
    expect(found(later(patched("rarity: RARITY_RARE", "rarity")))).toEqual([]);
  });

  it("[DATA-046] a mistake that an entity had before a PATCH is reported once, on the entity", () => {
    const files = {
      ...one(
        "spell.moon-jar",
        entity("spell.moon-jar", "Moon Jar", { printedIn: "tome" }),
      ),
      ...one("language.old", entity("language.old", "Oldtongue")),
      [`${SELF}/${LATER}/release.yaml`]: RELEASE_OF(SELF, LATER, [[SELF, DAY]]),
      [overridePath]: patched("rarity: RARITY_RARE", "rarity"),
    };
    expect(found(treeOf(files))).toEqual([
      expect.stringContaining(`${at("spell.moon-jar")}: provenance.printedIn`),
    ]);
  });

  it("[DATA-046] a mistake that an entity had before a REPLACE is reported once, on the entity", () => {
    const stray = (date: string): string =>
      entity("spell.moon-jar", "Moon Jar", { printedIn: "tome", date });
    const files = {
      ...one("spell.moon-jar", stray(DAY)),
      ...one("language.old", entity("language.old", "Oldtongue")),
      [`${SELF}/${LATER}/release.yaml`]: RELEASE_OF(SELF, LATER, [[SELF, DAY]]),
      [overridePath]: override(
        "spell.moon-jar",
        "OVERRIDE_OP_REPLACE",
        stray(LATER),
      ),
    };
    expect(found(treeOf(files))).toEqual([
      expect.stringContaining(`${at("spell.moon-jar")}: provenance.printedIn`),
    ]);
  });

  it.each([
    ["Pathfinder Player Core", true],
    ["Pathfinder player core", false],
    ["Other Book", false],
  ])(
    "[DATA-046] a `reprints` entry with a registered book's id and the title %s",
    (title, ok) => {
      const files = one("spell.moon-jar", entity("spell.moon-jar", "Moon Jar"));
      const yaml = (SOURCE_OF(SELF) + reprints(BOOK)).replace(
        `title: ${PATHFINDER}`,
        `title: ${title}`,
      );
      expect(found(treeOf(files, SELF, yaml))).toEqual(
        ok
          ? []
          : [
              `${SELF}/source.yaml: \`reprints\` entry \`${BOOK}\` has the title \`${title}\`; give it that book's title, \`${PATHFINDER}\` (tools/extract/books.yaml)`,
            ],
      );
    },
  );

  describe("overrides by an errata of a source that reprints", () => {
    const ERRATA = "errata";
    const id = "spell.moon-jar";
    const file = (source: string, date: string): string =>
      `${source}/${date}/overrides/${id}.yaml`;
    const errata = (source: string, date: string, extra = "") => ({
      [`${source}/source.yaml`]:
        SOURCE_OF(source, "SOURCE_KIND_ERRATA", { amends: SELF }) + extra,
      [`${source}/${date}/release.yaml`]: RELEASE_OF(source, date),
    });
    const base = one(id, entity(id, "Moon Jar"));
    const overridden = (text: string, extra = "", files = base): string[] =>
      found(
        treeOf({
          ...files,
          ...errata(ERRATA, LATER, extra),
          [file(ERRATA, LATER)]: text,
        }),
      );
    const whole = (
      name: string,
      printedIn: string,
      source = ERRATA,
      date = LATER,
    ): string =>
      override(
        id,
        "OVERRIDE_OP_REPLACE",
        entity(id, name, { source, printedIn, date }),
      );
    const part = (lines: string, mask: string): string =>
      `${override(id, "OVERRIDE_OP_PATCH", `id: ${id}\n${lines}`)}fieldMask: ${mask}\n`;
    const provenance = (printedIn: string): string =>
      part(
        `provenance: { sourceId: ${ERRATA}, releaseDate: "${LATER}"${printedIn && `, printedIn: ${printedIn}`} }`,
        "provenance",
      );
    const here = file(ERRATA, LATER);
    const dropped = `${here}: this override drops the provenance.printedIn \`${BOOK}\` of \`${id}\`; keep \`printedIn: ${BOOK}\``;
    const changed = `${here}: this override changes the provenance.printedIn \`${BOOK}\` of \`${id}\` to \`tome\`; keep \`printedIn: ${BOOK}\``;

    it.each([
      ["a REPLACE that keeps it", whole("Moon Jar", BOOK), []],
      ["a REPLACE that drops it", whole("Moon Jar", ""), [dropped]],
      ["a REPLACE that changes it", whole("Moon Jar", "tome"), [changed]],
      ["a PATCH of another field", part("rarity: RARITY_RARE", "rarity"), []],
      ["a PATCH that keeps it", provenance(BOOK), []],
      ["a PATCH that drops it", provenance(""), [dropped]],
      ["a PATCH that changes it", provenance("tome"), [changed]],
    ])(
      "[DATA-046] `printedIn` of the overridden entity: %s",
      (_, text, errors) => {
        expect(overridden(text)).toEqual(errors);
      },
    );

    it("[DATA-042] a new name must be on the list, also when the override drops `printedIn`", () => {
      const refused = `${here}: ${unlisted(id, "Sun Jar", PATHFINDER)}`;
      expect(overridden(whole("Sun Jar", BOOK))).toEqual([refused]);
      expect(overridden(part("name: Sun Jar", "name"))).toEqual([refused]);
      expect(overridden(whole("Sun Jar", ""))).toEqual([dropped, refused]);
    });

    it("[DATA-042] `namedIn` is compared with the overridden entity's source, not the errata's", () => {
      lists.entries = [
        listed("Moon Jar", "SPELL"),
        listed("Sun Jar", "SPELL", [{ book: ERRATA, page: "2" }]),
      ];
      expect(overridden(whole("Sun Jar", BOOK))).toEqual([
        expect.stringContaining(`not in \`${SELF}\``),
      ]);
    });

    it("[DATA-046] the errata may list the reprinted book itself", () => {
      expect(overridden(whole("Moon Jar", BOOK), reprints(BOOK))).toEqual([]);
      expect(
        overridden(part("rarity: RARITY_RARE", "rarity"), reprints(BOOK)),
      ).toEqual([
        expect.stringContaining(`${ERRATA}/source.yaml: \`reprints\` entry`),
      ]);
    });

    it("[DATA-046] a second override is judged by the source of the first entity too", () => {
      const both = (text: string): string[] =>
        found(
          treeOf({
            ...base,
            ...errata(ERRATA, LATER),
            [file(ERRATA, LATER)]: whole("Moon Jar", BOOK),
            ...errata("errata-two", "2026-07-01"),
            [file("errata-two", "2026-07-01")]: text,
          }),
        );
      const second = (printedIn: string): string =>
        whole("Moon Jar", printedIn, "errata-two", "2026-07-01");
      expect(both(second(BOOK))).toEqual([]);
      expect(both(part("rarity: RARITY_RARE", "rarity"))).toEqual([]);
      expect(both(second(""))).toEqual([
        dropped.replace(here, file("errata-two", "2026-07-01")),
      ]);
    });

    it("[DATA-046] an override in the release that defines the entity keeps `printedIn` too", () => {
      expect(
        found(
          treeOf({
            ...base,
            [file(SELF, DAY)]: whole("Moon Jar", "", SELF, DAY),
          }),
        ),
      ).toEqual([dropped.replace(here, file(SELF, DAY))]);
    });

    it.each([
      ["a REPLACE", whole("Moon Jar", BOOK)],
      ["a PATCH of provenance", provenance(BOOK)],
      [
        "a PATCH of printedIn",
        part(`provenance: { printedIn: ${BOOK} }`, "provenance.printedIn"),
      ],
    ])(
      "[DATA-046] `printedIn` may not be added to an entity without it: %s",
      (_, text) => {
        const files = {
          ...one(id, entity(id, "Moon Jar", { printedIn: "" })),
          ...one("language.old", entity("language.old", "Oldtongue")),
        };
        const added = `${here}: this override adds the provenance.printedIn \`${BOOK}\` to \`${id}\`, which has none; leave it out`;
        expect(overridden(text, "", files)).toEqual([added]);
        expect(overridden(text, reprints(BOOK), files)).toEqual([added]);
      },
    );

    it("[DATA-046] a later definition may leave `printedIn` out", () => {
      const again = "2026-07-01";
      expect(
        found(
          treeOf({
            ...base,
            [`${SELF}/${again}/release.yaml`]: RELEASE_OF(SELF, again, [
              [SELF, DAY],
            ]),
            [`${SELF}/${again}/entities/spell/${id}.yaml`]: entity(
              id,
              "Moon Jar",
              { printedIn: "", date: again },
            ),
            ...errata(ERRATA, "2026-08-01"),
            [file(ERRATA, "2026-08-01")]: whole(
              "Sun Jar",
              "",
              ERRATA,
              "2026-08-01",
            ),
          }),
        ),
      ).toEqual([]);
    });
  });
});
