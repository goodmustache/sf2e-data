// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../bundle.ts";
import { type ValidationError, validateRoot } from "../validate.ts";
import { bodyFor, ENTITY, RELEASE, SOURCE, tempRoot, validTree } from "./helpers.ts";

const errorsOf = (root: string, fixtures = false): ValidationError[] => validateRoot(root, { fixtures });
const messages = (root: string, fixtures = false): string[] => errorsOf(root, fixtures).map((e) => e.message);
const entityAt = (id: string, root: string, folder = id.split(".")[0]!): string => join(root, `demo/2026-01-01/entities/${folder}/${id}.yaml`);
const indent = (text: string): string => text.replace(/^/gm, "  ").trimEnd();
const override = (target: string, op: string, entity?: string): string =>
  `targetId: ${target}\nop: ${op}\nreason: errata\n${entity ? `entity:\n${indent(entity)}\n` : ""}`;

describe("schema layers per file", () => {
  it("[DATA-007] a source.yaml with an unprefixed kind fails, naming that file", () => {
    const root = tempRoot(validTree({ "demo/source.yaml": SOURCE.replace("SOURCE_KIND_RULEBOOK", "RULEBOOK") }));
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.path === join(root, "demo/source.yaml"))).toBe(true);
    expect(errors.map((e) => e.message).join("\n")).toContain("SOURCE_KIND_RULEBOOK");
  });

  it("[DATA-008] a double-set body is one error, and a valid sibling raises none", () => {
    const body = `${bodyFor("feat.double")}\nitem: {}`;
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.double.yaml": ENTITY("feat.double", { body }) }));
    const errors = errorsOf(root);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe(entityAt("feat.double", root));
    expect(errors.some((e) => e.path === entityAt("feat.example", root))).toBe(false);
  });

  it("[DATA-009] an entity with no body passes per file but fails per release, naming its file", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.nobody.yaml": ENTITY("feat.nobody", { body: "" }) }));
    const errors = errorsOf(root);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe(entityAt("feat.nobody", root));
    expect(errors[0]!.message).toContain("body");
  });

  it("[DATA-009] a REPLACE override without a body fails protovalidate", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override("feat.example", "OVERRIDE_OP_REPLACE", ENTITY("feat.example", { date: "2026-06-01", body: "" })),
      }),
    );
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.path === join(root, "demo/2026-06-01/overrides/feat.example.yaml"))).toBe(true);
  });

  it("[DATA-009] a per-release failure is skipped when a file already failed per file", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.nobody.yaml": ENTITY("feat.nobody", { body: "" }),
        "demo/2026-01-01/entities/feat/feat.bad.yaml": "id: feat.bad\nbogus: 1\n",
      }),
    );
    expect(errorsOf(root).every((e) => e.path === entityAt("feat.bad", root))).toBe(true);
  });
});

describe("validation", () => {
  it("[DATA-002] fails on malformed YAML", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.broken.yaml": "id: [unclosed\nname: x\n" }));
    expect(messages(root).some((m) => m.startsWith("YAML parse error"))).toBe(true);
  });

  it("[DATA-002] fails on missing required fields", () => {
    const root = tempRoot(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("name: Example\n", "") }),
    );
    expect(messages(root)).toContain("entity is missing required field `name`");
  });

  it("[DATA-002] fails on empty text and on missing provenance", () => {
    const empty = tempRoot(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace(/text:[\s\S]*?(?=provenance)/, "text: []\n") }),
    );
    expect(messages(empty).some((m) => m.includes("missing required field `text`"))).toBe(true);
    const noProv = tempRoot(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace(/provenance:[\s\S]*$/, "") }),
    );
    expect(messages(noProv)).toContain("entity is missing required field `provenance`");
  });

  it("[DATA-002] fails when an entity id does not match its file name", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.other-name.yaml": ENTITY("feat.example2") }));
    expect(messages(root)).toContain("entity id `feat.example2` does not match its file name `feat.other-name.yaml`");
  });

  it("[DATA-002] fails on duplicate ids within a release", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/spell/feat.example.yaml": ENTITY("feat.example") }));
    expect(messages(root).some((m) => m.startsWith("duplicate entity id `feat.example` in release"))).toBe(true);
  });

  it("[DATA-002] fails when the release folder does not match releaseDate", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }));
    expect(messages(root)).toContain("releaseDate `2026-02-02` does not match its folder name `2026-01-01`");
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
    expect(messages(root).some((m) => m.startsWith("duplicate override of `feat.example`"))).toBe(true);
  });

  it.each([
    ["name", "`name`"],
    ["feat", "`body`"],
    ["text,provenance", "`text`"],
    ["text,provenance", "`provenance`"],
  ])("[DATA-002] a PATCH with mask %s that strips a required field fails on the PATCH file", (mask, missing) => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n  id: feat.example\n`,
      }),
    );
    const errs = errorsOf(root).filter((e) => e.message.includes(missing));
    expect(errs.map((e) => e.path)).toContain(join(root, "demo/2026-06-01/overrides/feat.example.yaml"));
  });

  it("[DATA-002] a required field stripped by one PATCH is reported on that PATCH only, not on a later PATCH", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: text\nentity:\n  id: feat.example\n",
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/overrides/feat.example.yaml": "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: name\nentity:\n  id: feat.example\n  name: Renamed\n",
      }),
    );
    expect(errorsOf(root)).toEqual([
      { path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"), message: "patched entity is missing required field `text`" },
    ]);
  });

  it("[DATA-003] fails when a text block has no origin or an unprefixed origin", () => {
    const missing = tempRoot(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("  - origin: TEXT_ORIGIN_ORIGINAL\n    markdown", "  - markdown") }),
    );
    const unprefixed = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example", { origin: "VERBATIM_ORC" }) }));
    for (const root of [missing, unprefixed]) {
      const errors = errorsOf(root);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.every((e) => e.path === entityAt("feat.example", root))).toBe(true);
      expect(errors.map((e) => e.message).join("\n")).toMatch(/origin|TEXT_ORIGIN/);
    }
  });

  it("[DATA-003] accepts every TEXT_ORIGIN value", () => {
    for (const origin of ["TEXT_ORIGIN_VERBATIM_ORC", "TEXT_ORIGIN_PARAPHRASE", "TEXT_ORIGIN_ORIGINAL"]) {
      const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example", { origin }) }));
      expect(messages(root)).toEqual([]);
    }
  });

  it("[DATA-003] checks origin inside override entities too", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override("feat.example", "OVERRIDE_OP_REPLACE", ENTITY("feat.example", { date: "2026-06-01", origin: "NONE" })),
      }),
    );
    const errors = errorsOf(root);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.path === join(root, "demo/2026-06-01/overrides/feat.example.yaml"))).toBe(true);
    expect(errors.map((e) => e.message).join("\n")).toMatch(/origin|TEXT_ORIGIN/);
  });
});

describe("required fields (presence table)", () => {
  const remove = (text: string, ...keys: string[]): string => keys.reduce((t, k) => t.replace(new RegExp(`^${k}:.*\\n`, "m"), ""), text);

  it("[DATA-002] an entity, source or release missing its identity fields fails", () => {
    const root = tempRoot(
      validTree({
        "demo/source.yaml": remove(SOURCE, "id"),
        "demo/2026-01-01/release.yaml": remove(RELEASE("2026-01-01"), "sourceId", "releaseDate"),
        "demo/2026-01-01/entities/feat/feat.example.yaml": remove(ENTITY("feat.example"), "id"),
      }),
    );
    const errors = errorsOf(root);
    expect(errors).toContainEqual({ path: join(root, "demo/source.yaml"), message: "source is missing required field `id`" });
    expect(errors).toContainEqual({ path: join(root, "demo/2026-01-01/release.yaml"), message: "release is missing required field `sourceId`" });
    expect(errors).toContainEqual({ path: join(root, "demo/2026-01-01/release.yaml"), message: "release is missing required field `releaseDate`" });
    expect(errors).toContainEqual({ path: entityAt("feat.example", root), message: "entity is missing required field `id`" });
    expect(errors).toHaveLength(4);
  });

  it("[DATA-002] a source missing title, kind, publisher or license fails, one error each", () => {
    const root = tempRoot(validTree({ "demo/source.yaml": remove(SOURCE, "title", "kind", "publisher", "license") }));
    expect(messages(root)).toEqual([
      "source is missing required field `title`",
      "source is missing required field `kind`",
      "source is missing required field `publisher`",
      "source is missing required field `license`",
    ]);
  });

  it("[DATA-002] a supersedes entry missing its releaseDate fails", () => {
    const root = tempRoot(
      validTree({ "demo/2026-06-01/release.yaml": `${RELEASE("2026-06-01")}supersedes:\n  - sourceId: demo\n` }),
    );
    expect(messages(root)).toEqual(["release is missing required field `supersedes[0].releaseDate`"]);
  });

  it("[DATA-002] nested required fields are enforced (effect activation, modifier bonusType, selector target)", () => {
    const effects = "effects:\n  - modifier:\n      selector: {}\n      value: { constant: 1 }\n";
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": `${ENTITY("feat.example")}${effects}` }));
    expect(messages(root)).toEqual([
      "entity is missing required field `effects[0].activation`",
      "entity is missing required field `effects[0].modifier.bonusType`",
      "entity is missing required field `effects[0].modifier.selector.target`",
    ]);
  });

  it("[DATA-012] an override missing `op` or `targetId` fails", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": remove(override("feat.example", "OVERRIDE_OP_REMOVE"), "op"),
        "demo/2026-06-01/overrides/trait.general.yaml": remove(override("trait.general", "OVERRIDE_OP_REMOVE"), "targetId"),
      }),
    );
    expect(errorsOf(root)).toEqual([
      { path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"), message: "override is missing required field `op`" },
      { path: join(root, "demo/2026-06-01/overrides/trait.general.yaml"), message: "override is missing required field `targetId`" },
    ]);
  });

  it("[DATA-012] a PATCH partial must carry `entity.id`; fields outside its mask are not required", () => {
    const patch = "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: name\nentity:\n  name: Renamed\n";
    const root = tempRoot(validTree({ "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"), "demo/2026-06-01/overrides/feat.example.yaml": patch }));
    expect(messages(root)).toEqual(["override is missing required field `entity.id`"]);
    const ok = tempRoot(
      validTree({ "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"), "demo/2026-06-01/overrides/feat.example.yaml": patch.replace("entity:\n", "entity:\n  id: feat.example\n") }),
    );
    expect(messages(ok)).toEqual([]);
  });
});

describe("attribution", () => {
  it("[DATA-004] fails validation when a non-fixture source lacks attribution or trademarkNotice", () => {
    const root = tempRoot(
      validTree({ "demo/source.yaml": SOURCE.replace(/^attribution:.*\n/m, "").replace(/^trademarkNotice:.*\n/m, "") }),
    );
    const msgs = messages(root);
    expect(msgs).toContain("source is missing required field `attribution`");
    expect(msgs).toContain("source is missing required field `trademarkNotice`");
  });

  it("[DATA-004] fixture mode comes only from the explicit flag, never from the path", () => {
    const original = SOURCE.replace("LICENSE_ORC", "LICENSE_ORIGINAL").replace(/^trademarkNotice:.*\n/m, "");
    const files = validTree({ "demo/source.yaml": original });
    const root = tempRoot(Object.fromEntries(Object.entries(files).map(([k, v]) => [k.startsWith("../") ? `../fixtures/${k.slice(3)}` : `../fixtures/sources/${k}`, v])));
    const fixtureLike = join(root, "..", "fixtures", "sources");
    expect(validateRoot(fixtureLike).map((e) => e.message)).toContain("source is missing required field `trademarkNotice`");
    expect(validateRoot(fixtureLike, { fixtures: true })).toEqual([]);
  });

  it("[DATA-004] exempts only LICENSE_ORIGINAL fixture sources from trademarkNotice", () => {
    const original = SOURCE.replace("LICENSE_ORC", "LICENSE_ORIGINAL").replace(/^trademarkNotice:.*\n/m, "");
    const root = tempRoot(validTree({ "demo/source.yaml": original }));
    expect(messages(root, true)).toEqual([]);
    expect(messages(root, false)).toContain("source is missing required field `trademarkNotice`");
    const orc = tempRoot(validTree({ "demo/source.yaml": SOURCE.replace(/^trademarkNotice:.*\n/m, "") }));
    expect(messages(orc, true)).toContain("source is missing required field `trademarkNotice`");
  });
});

describe("ids, folders and provenance", () => {
  it("[DATA-001] the id prefix must equal the body member", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.wrong.yaml": ENTITY("feat.wrong", { body: "item: { level: 0 }" }) }));
    expect(messages(root).some((m) => m.includes("body member is `item`"))).toBe(true);
  });

  it("[DATA-001] class-feature.x passes in entities/class-feature/ but not under camelCase or snake_case folders", () => {
    const file = ENTITY("class-feature.x");
    const ok = tempRoot(validTree({ "demo/2026-01-01/entities/class-feature/class-feature.x.yaml": file }));
    expect(messages(ok)).toEqual([]);
    for (const folder of ["classFeature", "class_feature"]) {
      const root = tempRoot(validTree({ [`demo/2026-01-01/entities/${folder}/class-feature.x.yaml`]: file }));
      expect(messages(root).some((m) => m.includes(`entities/${folder}/`) && m.includes("`class-feature`"))).toBe(true);
    }
  });

  it("[DATA-019] a misnamed source folder is one error, not one per file", () => {
    const renamed = Object.fromEntries(Object.entries(validTree()).map(([k, v]) => [k.replace(/^demo\//, "demo-typo/"), v]));
    const root = tempRoot(renamed);
    expect(errorsOf(root)).toEqual([{ path: join(root, "demo-typo/source.yaml"), message: "source id `demo` does not match its folder name `demo-typo`" }]);
  });

  it("[DATA-002] a misnamed release folder is one error, not one per file", () => {
    const renamed = Object.fromEntries(Object.entries(validTree()).map(([k, v]) => [k.replace(/^demo\/2026-01-01\//, "demo/2026-01-02/"), v]));
    const root = tempRoot(renamed);
    expect(errorsOf(root)).toEqual([
      { path: join(root, "demo/2026-01-02/release.yaml"), message: "releaseDate `2026-01-01` does not match its folder name `2026-01-02`" },
    ]);
  });

  it("[DATA-019] a file value matching either the folder or the declared id is not blamed again; one matching neither is", () => {
    // source.yaml declares `other` in folder `demo`: one error there; files saying `demo` (the folder) are not re-reported.
    const root = tempRoot(validTree({ "demo/source.yaml": SOURCE.replace("id: demo", "id: other") }));
    expect(messages(root)).toEqual(["source id `other` does not match its folder name `demo`"]);
    const third = tempRoot(
      validTree({
        "demo/source.yaml": SOURCE.replace("id: demo", "id: other"),
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("sourceId: demo", "sourceId: third"),
      }),
    );
    expect(messages(third)).toEqual([
      "source id `other` does not match its folder name `demo`",
      "provenance.sourceId `third` does not match source `other`",
    ]);
  });

  it("[DATA-019] provenance must name the containing source and release", () => {
    const wrongSource = tempRoot(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("sourceId: demo", "sourceId: other") }),
    );
    expect(messages(wrongSource)).toContain("provenance.sourceId `other` does not match source `demo`");
    const wrongDate = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example", { date: "2026-03-03" }) }));
    expect(messages(wrongDate)).toContain("provenance.releaseDate `2026-03-03` does not match release `2026-01-01`");
  });

  it("[DATA-019] a REPLACE override entity is checked too", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override("feat.example", "OVERRIDE_OP_REPLACE", ENTITY("feat.example", { date: "2026-01-01" })),
      }),
    );
    expect(messages(root)).toContain("provenance.releaseDate `2026-01-01` does not match release `2026-06-01`");
  });

  it("[DATA-019] provenance must carry sourceId and releaseDate", () => {
    const strip = (text: string, prov: string): string => text.replace(/^provenance:\n(?:  .*\n)*/m, `provenance: ${prov}\n`);
    for (const prov of ["{ page: 2 }", "{}"]) {
      const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": strip(ENTITY("feat.example"), prov) }));
      const errors = errorsOf(root);
      expect(errors.map((e) => e.message), prov).toEqual([
        "entity is missing required field `provenance.sourceId`",
        "entity is missing required field `provenance.releaseDate`",
      ]);
      expect(errors.every((e) => e.path === entityAt("feat.example", root)), prov).toBe(true);
    }
    const replace = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override("feat.example", "OVERRIDE_OP_REPLACE", strip(ENTITY("feat.example"), "{ page: 2 }")),
      }),
    );
    expect(messages(replace)).toContain("override is missing required field `entity.provenance.sourceId`");
  });

  it("[DATA-001] loads the committed fixture source cleanly", () => {
    expect(validateRoot(FIXTURE_ROOT, { fixtures: true })).toEqual([]);
  });
});
