// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  closureErrors,
  collectRefs,
  entityLocalErrors,
  itemSlotErrors,
  latestContributor,
  loreTopicErrors,
  spellcastingErrors,
  spellEntryErrors,
} from "../refs.ts";
import type { Json } from "../load.ts";
import type { Contributor, Resolved } from "../state.ts";
import { validateRoot } from "../validate.ts";
import {
  ENTITY,
  RELEASE,
  SOURCE_OF,
  RELEASE_OF,
  sourceTree,
  tempRoot,
  validTree,
} from "./helpers.ts";

const written = (path: string, json: Json): Contributor => ({
  path,
  json,
  after: json,
});
const indent = (text: string): string => text.replace(/^/gm, "  ").trimEnd();
const messages = (files: Record<string, string>): string[] =>
  validateRoot(tempRoot(files)).map((e) => e.message);

describe("collectRefs [DATA-011]", () => {
  it("resolves a trait by name, never by value", () => {
    const { refs } = collectRefs({ traits: [{ name: "tech", value: "x" }] });
    expect([...refs]).toEqual(["trait.tech"]);
  });
  it("collects term values and selector keys", () => {
    const { refs } = collectRefs({
      a: { kind: "TERM_KIND_HAS_ENTITY", value: "feat.x" },
      b: { target: "SELECTOR_TARGET_SKILL", key: "skill.y" },
    });
    expect([...refs].sort()).toEqual(["feat.x", "skill.y"]);
  });
  it("reports an unknown id-like key", () => {
    expect(collectRefs({ fooId: "x" }).stray).toEqual(["fooId"]);
  });
});

describe("collectRefs closure keys [DATA-011]", () => {
  it("divineSkillIds are entity ids", () => {
    const { refs, stray } = collectRefs({
      deity: { divineSkillIds: ["skill.religion"] },
    });
    expect([...refs]).toEqual(["skill.religion"]);
    expect(stray).toEqual([]);
  });
  it("an armor's groupId and prerequisiteSkillId are entity ids", () => {
    const { refs, stray } = collectRefs({
      item: { armor: { groupId: "armor-group.reed" } },
      effects: [
        {
          choiceSet: { filter: { prerequisiteSkillId: "skill.humming" } },
        },
      ],
    });
    expect([...refs].sort()).toEqual(["armor-group.reed", "skill.humming"]);
    expect(stray).toEqual([]);
  });
  it("an action's skillIds are entity ids", () => {
    const { refs, stray } = collectRefs({
      action: { skillIds: ["skill.humming", "skill.reeds"] },
    });
    expect([...refs].sort()).toEqual(["skill.humming", "skill.reeds"]);
    expect(stray).toEqual([]);
  });
  it("featTraits, lineageTrait and classTrait are trait names", () => {
    const { refs } = collectRefs({
      ancestry: { featTraits: ["a"] },
      heritage: { featTraits: ["b"] },
      progression: { lineageTrait: "c" },
      class: { classTrait: "d" },
      grantFeatPool: { traits: ["e"] },
    });
    expect([...refs].sort()).toEqual([
      "trait.a",
      "trait.b",
      "trait.c",
      "trait.d",
      "trait.e",
    ]);
  });
  it("grantSanctification needs trait.holy and trait.unholy", () => {
    expect(
      [...collectRefs({ effects: [{ grantSanctification: {} }] }).refs].sort(),
    ).toEqual(["trait.holy", "trait.unholy"]);
    expect(collectRefs({ effects: [{ note: {} }] }).refs.size).toBe(0);
  });
});

describe("reference closure [DATA-011]", () => {
  it("a trait name with no trait entity fails", () => {
    const m = messages(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace("name: general", "name: tech\n    value: x"),
      }),
    );
    expect(m).toEqual(["references unknown id `trait.tech`"]);
    expect(m.some((x) => x.includes("`trait.x`"))).toBe(false);
  });

  it("a grantLanguage.fixed id with no entity fails", () => {
    const m = messages(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml":
          ENTITY("feat.example") +
          "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantLanguage:\n      fixed: [language.elven]\n      choiceCount: { constant: 1 }\n",
      }),
    );
    expect(m).toEqual(["references unknown id `language.elven`"]);
  });

  it("a TERM_KIND_HAS_ENTITY value and a SELECTOR_TARGET_SKILL key are checked", () => {
    const m = messages(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml":
          ENTITY("feat.example") +
          "effects:\n  - activation: ACTIVATION_PASSIVE\n    when:\n      term: { kind: TERM_KIND_HAS_ENTITY, value: feat.nope }\n    modifier:\n      selector: { target: SELECTOR_TARGET_SKILL, key: skill.nope }\n      bonusType: BONUS_TYPE_CIRCUMSTANCE\n      value: { constant: 1 }\n      label: Example\n",
      }),
    );
    expect(m).toEqual([
      "references unknown id `feat.nope`",
      "references unknown id `skill.nope`",
    ]);
  });

  it("an unknown id-like key is an error on that file", () => {
    const e = { json: { id: "feat.a", x: { fooId: "a" } }, path: "/f.yaml" };
    expect(closureErrors([e, e], new Map([["feat.a", e]]))).toEqual([
      {
        path: "/f.yaml",
        message: "unknown id-like key `fooId`; closure list out of date",
      },
    ]);
  });

  it("a final-state id-like key is reported on the contributor that holds it, once per file", () => {
    const json = { id: "feat.a", x: { fooId: "a" } };
    const after = { ...json, name: "Renamed" };
    const defining = { path: "/a.yaml", json };
    const final = {
      json: after,
      path: "/b.yaml",
      contributors: [
        written("/a.yaml", json),
        { path: "/b.yaml", json: { name: "Renamed" }, after },
      ],
    };
    const available = new Map([["feat.a", final]]);
    const stray = {
      path: "/a.yaml",
      message: "unknown id-like key `fooId`; closure list out of date",
    };
    expect(
      closureErrors([final], available, { everDefined: new Set() }),
    ).toEqual([stray]);
    const reported = new Set<string>();
    expect(closureErrors([defining], available, { reported })).toEqual([stray]);
    expect(
      closureErrors([final], available, { everDefined: new Set(), reported }),
    ).toEqual([]);
  });

  const TWO = (refDate: string, defDate: string): Record<string, string> => ({
    ...sourceTree("base", "SOURCE_KIND_RULEBOOK", [[defDate]]),
    ...sourceTree("later", "SOURCE_KIND_RULEBOOK", [[refDate]], {
      requires: ["base"],
    }),
    [`base/${defDate}/entities/trait/trait.general.yaml`]: ENTITY(
      "trait.general",
      { date: defDate },
    ).replace("sourceId: demo", "sourceId: base"),
    [`later/${refDate}/entities/feat/feat.example.yaml`]: ENTITY(
      "feat.example",
      { date: refDate },
    ).replace("sourceId: demo", "sourceId: later"),
    "../reserved-terms.yaml": "[]\n",
  });
  const closure = (
    files: Record<string, string>,
  ): { path: string; message: string }[] =>
    validateRoot(tempRoot(files)).filter((e) =>
      e.message.includes("unknown id"),
    );

  it("a reference to an earlier release of a required source passes", () => {
    expect(closure(TWO("2026-02-01", "2026-01-01"))).toEqual([]);
  });

  it("a reference to a later release of a required source fails at the referencing release", () => {
    const root = tempRoot(TWO("2026-01-01", "2026-02-01"));
    const errs = validateRoot(root).filter((e) =>
      e.message.includes("unknown id"),
    );
    expect(errs).toEqual([
      {
        path: join(root, "later/2026-01-01/entities/feat/feat.example.yaml"),
        message: "references unknown id `trait.general`",
      },
    ]);
  });

  it("a REMOVE that strands an earlier reference fails on the final state, naming the referencing file", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/trait.general.yaml":
          "targetId: trait.general\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
      }),
    );
    const errs = validateRoot(root).filter((e) =>
      e.message.includes("no longer exists"),
    );
    expect(errs).toEqual([
      {
        path: join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
        message:
          "references `trait.general`, which no longer exists after all releases apply",
      },
    ]);
  });

  const removeGeneral = {
    "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
    "demo/2026-09-01/overrides/trait.general.yaml":
      "targetId: trait.general\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
  };
  const patchOverride = (
    mask: string,
    partial: string,
  ): Record<string, string> => ({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n${indent(partial)}\n`,
  });
  const dangling = (root: string): { path: string; message: string }[] =>
    validateRoot(root).filter((e) => e.message.includes("no longer exists"));

  it("a final-state dangling ref in a field a later PATCH never set is reported on the defining file", () => {
    const root = tempRoot(
      validTree({
        ...patchOverride("name", "id: feat.example\nname: Renamed\n"),
        ...removeGeneral,
      }),
    );
    expect(dangling(root).map((e) => e.path)).toEqual([
      join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
    ]);
  });

  it("a final-state dangling ref set by a PATCH's masked field is reported on the PATCH file", () => {
    const patch = "id: feat.example\ntraits:\n  - name: general\n";
    const root = tempRoot(
      validTree({ ...patchOverride("traits", patch), ...removeGeneral }),
    );
    expect(dangling(root).map((e) => e.path)).toEqual([
      join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
    ]);
  });

  const grants = (id: string): string =>
    `effects:\n  - activation: ACTIVATION_PASSIVE\n    grantEntity: { entityId: ${id} }\n`;

  it("a never-defined id is reported once, on the file that holds it, not again on a later PATCH that only renames", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml":
          ENTITY("feat.example") + grants("feat.nope"),
        ...patchOverride("name", "id: feat.example\nname: Renamed\n"),
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
        message: "references unknown id `feat.nope`",
      },
    ]);
  });

  it("an id REMOVEd and then referenced in the same release is reported once, as unknown", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
        "demo/2026-06-01/entities/feat/feat.y.yaml":
          ENTITY("feat.y", { date: "2026-06-01" }) + grants("feat.example"),
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/entities/feat/feat.y.yaml"),
        message: "references unknown id `feat.example`",
      },
    ]);
  });

  it("an id REMOVEd and then referenced in a later release is reported once, as unknown", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/entities/feat/feat.y.yaml":
          ENTITY("feat.y", { date: "2026-09-01" }) + grants("feat.example"),
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-09-01/entities/feat/feat.y.yaml"),
        message: "references unknown id `feat.example`",
      },
    ]);
  });

  it("a REPLACE override entity is checked at its release", () => {
    const entity = ENTITY("feat.example", { date: "2026-06-01" }).replace(
      "name: general",
      "name: tech",
    );
    const m = messages(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_REPLACE\nreason: errata\nentity:\n${indent(entity)}\n`,
      }),
    );
    expect(m).toEqual(["references unknown id `trait.tech`"]);
  });

  const patchTree = (mask: string, partial: string): Record<string, string> =>
    validTree({
      "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
      "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n${indent(partial)}\n`,
    });
  const partial =
    "id: feat.example\nname: Renamed\ntraits:\n  - name: nonexistent\n";

  it("a PATCH partial's unmasked fields are not closure-checked", () => {
    const m = messages(patchTree("name", partial));
    expect(m.filter((x) => x.includes("nonexistent"))).toEqual([]);
  });

  it("a PATCH partial's masked field with a dangling reference still fails", () => {
    const m = messages(patchTree("traits", partial));
    expect(m).toEqual(["references unknown id `trait.nonexistent`"]);
  });

  it("tolerates references to ids in a release skipped for a failed file", () => {
    const m = messages(
      validTree({
        "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
        "demo/2026-02-01/entities/trait/trait.broken.yaml":
          "id: trait.broken\n",
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace("name: general", "name: broken"),
      }),
    );
    expect(
      m.some((x) => x.includes("trait.broken") && x.includes("references")),
    ).toBe(false);
  });

  it("tolerates references to the id of an entity file that fails YAML parsing", () => {
    const m = messages(
      validTree({
        "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
        "demo/2026-02-01/entities/trait/trait.broken.yaml": "id: [unclosed\n",
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace("name: general", "name: broken"),
      }),
    );
    expect(
      m.some((x) => x.includes("trait.broken") && x.includes("references")),
    ).toBe(false);
    expect(m.length).toBeGreaterThan(0);
  });

  it("tolerates references to ids in releases excluded by a supersedes cycle", () => {
    const a = [["demo", "2026-02-01"]] as [string, string][];
    const b = [["demo", "2026-03-01"]] as [string, string][];
    const root = tempRoot({
      "demo/source.yaml": SOURCE_OF("demo"),
      "demo/2026-01-01/release.yaml": RELEASE_OF("demo", "2026-01-01"),
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
        "feat.example",
      ).replace("name: general", "name: cyc"),
      "demo/2026-02-01/release.yaml": RELEASE_OF("demo", "2026-02-01", b),
      "demo/2026-03-01/release.yaml": RELEASE_OF("demo", "2026-03-01", a),
      "demo/2026-03-01/entities/trait/trait.cyc.yaml": ENTITY("trait.cyc", {
        date: "2026-03-01",
      }),
      "../reserved-terms.yaml": "[]\n",
    });
    const m = validateRoot(root).map((e) => e.message);
    expect(m.some((x) => x.includes("supersedes cycle"))).toBe(true);
    expect(
      m.some((x) => x.includes("trait.cyc") && x.includes("references")),
    ).toBe(false);
  });
  describe("a broken or missing release.yaml or source.yaml is the only error", () => {
    const only = (
      files: Record<string, string | undefined>,
      file: string,
      message: string,
    ): void => {
      const tree = Object.fromEntries(
        Object.entries(files).filter(
          (e): e is [string, string] => e[1] !== undefined,
        ),
      );
      const root = tempRoot(tree);
      const errors = validateRoot(root);
      expect(errors).toEqual([{ path: join(root, file), message }]);
    };

    it.each([
      [
        "broken",
        "releaseDate: [\n",
        "YAML parse error: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:",
      ],
      ["missing", undefined, "missing release.yaml"],
    ] as const)(
      "%s release.yaml: a later release superseding it and using its ids raises nothing more",
      (_name, contents, message) => {
        only(
          {
            ...validTree(),
            "demo/2026-01-01/release.yaml": contents,
            "demo/2026-06-01/release.yaml": RELEASE_OF("demo", "2026-06-01", [
              ["demo", "2026-01-01"],
            ]),
            "demo/2026-06-01/entities/feat/feat.new.yaml": ENTITY("feat.new", {
              date: "2026-06-01",
            }),
            "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_REPLACE\nreason: errata\nentity:\n${indent(ENTITY("feat.example", { date: "2026-06-01" }))}\n`,
          },
          "demo/2026-01-01/release.yaml",
          message,
        );
      },
    );

    it.each([
      [
        "broken",
        "title: [\n",
        "YAML parse error: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:",
      ],
      ["missing", undefined, "missing source.yaml"],
    ] as const)(
      "%s source.yaml: another source using its traits raises nothing more",
      (_name, contents, message) => {
        only(
          {
            ...validTree(),
            "demo/source.yaml": contents,
            "two/source.yaml": SOURCE_OF("two"),
            "two/2026-01-01/release.yaml": RELEASE_OF("two", "2026-01-01"),
            "two/2026-01-01/entities/feat/feat.other.yaml": ENTITY(
              "feat.other",
            ).replace("sourceId: demo", "sourceId: two"),
          },
          "demo/source.yaml",
          message,
        );
      },
    );
  });
});

describe("reference closure blames the file that brings a fault about [DATA-011]", () => {
  /** Three files: the first and second write one field each, the third neither. */
  const patched = (first: Json, second: Json, both: Json): Resolved => ({
    json: both,
    path: "/3.yaml",
    contributors: [
      written("/1.yaml", first),
      { path: "/2.yaml", json: second, after: both },
      { path: "/3.yaml", json: { name: "Renamed" }, after: both },
    ],
  });
  it.each([
    [
      "a selector's target and key",
      patched(
        { a: { target: "SELECTOR_TARGET_SKILL" } },
        { a: { key: "skill.nope" } },
        { a: { target: "SELECTOR_TARGET_SKILL", key: "skill.nope" } },
      ),
      "references unknown id `skill.nope`",
    ],
    [
      "a term's kind and value",
      patched(
        { a: { kind: "TERM_KIND_HAS_ENTITY" } },
        { a: { value: "feat.nope" } },
        { a: { kind: "TERM_KIND_HAS_ENTITY", value: "feat.nope" } },
      ),
      "references unknown id `feat.nope`",
    ],
  ])("%s", (_, entity, message) => {
    expect(closureErrors([entity], new Map())).toEqual([
      { path: "/2.yaml", message },
    ]);
  });
});

describe("latestContributor [DATA-011]", () => {
  it("[DATA-011] names the latest contributor whose own JSON holds the value, else the entity's path", () => {
    const resolved = {
      json: { a: 1, b: 2 },
      path: "patch2.yaml",
      contributors: [
        { path: "entity.yaml", json: { a: 1 } },
        { path: "patch1.yaml", json: { b: 2 } },
        { path: "patch2.yaml", json: { c: 3 } },
      ],
    };
    expect(latestContributor(resolved, (j) => "a" in j)).toBe("entity.yaml");
    expect(latestContributor(resolved, (j) => "b" in j)).toBe("patch1.yaml");
    expect(latestContributor(resolved, (j) => "z" in j)).toBe("patch2.yaml");
    expect(latestContributor({ json: {}, path: "x.yaml" }, () => true)).toBe(
      "x.yaml",
    );
  });
});

const eff = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  activation: "ACTIVATION_PASSIVE",
  ...extra,
});
const choice = (id: string): Record<string, unknown> =>
  eff({ choiceSet: { id, explicit: { ids: ["feat.a"] } } });
const term = (t: Record<string, unknown>): Record<string, unknown> =>
  eff({
    when: { term: t },
    note: { text: { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "x" } },
  });
const sel = (target: string, key?: string): Record<string, unknown> =>
  eff({
    modifier: { selector: key === undefined ? { target } : { target, key } },
  });
const local = (...effects: unknown[]): string[] =>
  entityLocalErrors({ id: "feat.x", effects });

describe("entityLocalErrors ids and choices [DATA-013]", () => {
  it("duplicate effect ids fail", () => {
    expect(local(eff({ id: "a" }), eff({ id: "a" }))).toEqual([
      "duplicate effect id `a`",
    ]);
    expect(local(eff({ id: "a" }), eff({ id: "b" }))).toEqual([]);
  });
  it("duplicate choiceSet ids fail", () => {
    expect(local(choice("c"), choice("c"))).toEqual([
      "duplicate ChoiceSet id `c`",
    ]);
    expect(local(choice("c"), choice("d"))).toEqual([]);
  });
  it("GrantSpellcasting.choiceIds must name a ChoiceSet in the entity", () => {
    const grant = eff({ grantSpellcasting: { id: "s", choiceIds: ["c"] } });
    expect(local(grant)).toEqual([
      "GrantSpellcasting choiceIds entry `c` names no ChoiceSet in this entity",
    ]);
    const spells = eff({
      choiceSet: { id: "c", explicit: { ids: ["spell.a"] } },
    });
    expect(local(grant, spells)).toEqual([]);
  });
  it("Term.choiceId must name a ChoiceSet in the entity", () => {
    const t = term({
      kind: "TERM_KIND_CHOICE_EQUALS",
      choiceId: "c",
      value: "feat.a",
    });
    expect(local(t)).toEqual([
      "Term choiceId `c` names no ChoiceSet in this entity",
    ]);
    expect(local(t, choice("c"))).toEqual([]);
  });
  it("CHOICE_EQUALS value must be an entity id", () => {
    const t = term({
      kind: "TERM_KIND_CHOICE_EQUALS",
      choiceId: "c",
      value: "lore=x",
    });
    expect(local(t, choice("c"))).toEqual([
      "TERM_KIND_CHOICE_EQUALS value `lore=x` is not an entity id",
    ]);
  });
  it("REF_KIND_CHOICE choiceId must resolve", () => {
    const r = eff({
      modifier: { value: { ref: { kind: "REF_KIND_CHOICE", choiceId: "c" } } },
    });
    expect(local(r)).toEqual([
      "REF_KIND_CHOICE choiceId `c` names no ChoiceSet in this entity",
    ]);
    expect(local(r, choice("c"))).toEqual([]);
  });
  it("effects without an activation still get the effect rules (activation itself is the schema layers')", () => {
    const noAct = (
      extra: Record<string, unknown>,
    ): Record<string, unknown> => ({
      note: { text: { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "x" } },
      ...extra,
    });
    const errs = local(
      noAct({ id: "x", label: "L", toggleId: "t" }),
      noAct({ id: "x" }),
    );
    expect(errs).toEqual([
      "`toggleId` is set but activation is unset, not ACTIVATION_TOGGLED",
      "`label` is set but activation is unset, not ACTIVATION_TOGGLED",
      "duplicate effect id `x`",
    ]);
  });
  it("a ChoiceSet on an effect without activation still counts", () => {
    const errs = local(
      { choiceSet: { id: "rep", explicit: { ids: ["spell.a"] } } },
      eff({ grantSpellcasting: { id: "s", choiceIds: ["rep"] } }),
    );
    expect(errs).toEqual([]);
  });
  it("ChoiceFilter.matchesChoice must name a ChoiceSet in an earlier effect", () => {
    const filtered = (id: string): Record<string, unknown> =>
      eff({
        choiceSet: {
          id: "f",
          explicit: { ids: ["feat.a"] },
          filter: { matchesChoice: id },
        },
      });
    expect(local(filtered("f"))).toEqual([
      "ChoiceFilter matchesChoice `f` names no earlier ChoiceSet in this entity",
    ]);
    expect(local(filtered("c"), choice("c"))).toEqual([
      "ChoiceFilter matchesChoice `c` names no earlier ChoiceSet in this entity",
    ]);
    expect(local(choice("c"), filtered("c"))).toEqual([]);
  });
  it("GrantEntity.choiceId must name a ChoiceSet in the entity", () => {
    const g = eff({ grantEntity: { choiceId: "nope" } });
    expect(local(g)).toEqual([
      "GrantEntity choiceId `nope` names no ChoiceSet in this entity",
    ]);
    expect(local(eff({ grantEntity: { choiceId: "c" } }), choice("c"))).toEqual(
      [],
    );
  });
  it("ChoiceFilter.matchesChoice must name a ChoiceSet in the entity (earlier effect)", () => {
    const f = (m: string): Record<string, unknown> =>
      eff({ choiceSet: { id: "d", filter: { matchesChoice: m } } });
    expect(local(f("nope"))).toEqual([
      "ChoiceFilter matchesChoice `nope` names no earlier ChoiceSet in this entity",
    ]);
    expect(local(choice("c"), f("c"))).toEqual([]);
  });
  it("partial mode skips rules that need the whole entity", () => {
    const t = term({
      kind: "TERM_KIND_CHOICE_EQUALS",
      choiceId: "c",
      value: "feat.a",
    });
    expect(entityLocalErrors({ effects: [t] }, { partial: true })).toEqual([]);
    expect(
      entityLocalErrors(
        { effects: [eff({ id: "a" }), eff({ id: "a" })] },
        { partial: true },
      ),
    ).not.toEqual([]);
  });
});

describe("entityLocalErrors slots [DATA-053]", () => {
  const training = (
    onRedundant: string,
    selector: object = { target: "SELECTOR_TARGET_SKILL", key: "skill.x" },
  ) => ({ grantProficiency: { selector, onRedundant } });
  const CHOOSE = training("ON_REDUNDANT_CHOOSE_SKILL");
  const SHARED = "slots share the id `a`, so the builder opens none of them";

  it.each<[string, object]>([
    ["a trained skill", CHOOSE],
    ["any trained skill", training("ON_REDUNDANT_CHOOSE_ANY_SKILL")],
    ["a feat slot", { grantFeatSlot: {} }],
    ["languages to choose", { grantLanguage: { choiceCount: {} } }],
    ["a sanctification", { grantSanctification: {} }],
    ["a boost to choose", { attributeBoosts: { chooseOneOf: [{}] } }],
    ["a free boost", { attributeBoosts: { freeCount: 1 } }],
  ])("[DATA-053] fails when a choice shares its id with %s", (_, body) => {
    expect(local(choice("a"), eff({ id: "a", ...body }))).toEqual([SHARED]);
    expect(local(choice("a"), eff({ id: "b", ...body }))).toEqual([]);
  });

  it.each<[string, object]>([
    ["a training that grants an entity", training("ON_REDUNDANT_GRANT_ENTITY")],
    [
      "another proficiency",
      training("ON_REDUNDANT_CHOOSE_SKILL", {
        target: "SELECTOR_TARGET_FORTITUDE",
      }),
    ],
    ["fixed languages", { grantLanguage: { languageIds: ["language.x"] } }],
    [
      "fixed boosts",
      {
        attributeBoosts: {
          fixed: ["ATTRIBUTE_WISDOM"],
          freeCount: 0,
          chooseOneOf: [],
        },
      },
    ],
    ["a granted feat", { grantEntity: { choiceId: "a" } }],
    [
      "the choice's own effect",
      { choiceSet: { id: "b", explicit: { ids: ["feat.a"] } } },
    ],
  ])("[DATA-053] passes when a choice shares its id with %s", (_, body) => {
    expect(local(choice("a"), eff({ id: "a", ...body }))).toEqual([]);
  });

  it("[DATA-053] reports ids that are twice of one kind only as duplicates", () => {
    expect(local(choice("a"), choice("a"))).toEqual([
      "duplicate ChoiceSet id `a`",
    ]);
    const one = eff({ id: "a", ...CHOOSE });
    expect(local(one, one)).toEqual(["duplicate effect id `a`"]);
    expect(local(eff({ ...CHOOSE }), eff({ ...CHOOSE }))).toEqual([]);
  });

  it("[DATA-053] counts the subclass slots of a class", () => {
    const of = (ids: string[], ...effects: unknown[]) =>
      entityLocalErrors({
        id: "class.x",
        effects,
        class: { subclassSlots: ids.map((id, i) => ({ id, level: i + 1 })) },
      });
    expect(of(["b", "c"], choice("a"))).toEqual([]);
    expect(of(["a"], choice("a"))).toEqual([SHARED]);
    expect(of(["a"], eff({ id: "a", ...CHOOSE }))).toEqual([SHARED]);
    expect(of(["a", "a"])).toEqual([SHARED]);
  });

  it("[DATA-053] looks at each variant's list by itself", () => {
    const of = (...lists: unknown[][]) =>
      entityLocalErrors({
        id: "item.x",
        effects: [choice("a")],
        item: {
          variants: lists.map((effects) => ({
            grade: "ITEM_GRADE_TACTICAL",
            effects,
          })),
        },
      });
    const one = eff({ id: "a", ...CHOOSE });
    expect(of([one])).toEqual([]);
    expect(of([one, choice("a")])).toEqual([
      `${SHARED} in variant ITEM_GRADE_TACTICAL`,
    ]);
  });
});

describe("entityLocalErrors choice references [DATA-013]", () => {
  const optionChoice = (
    id: string,
    ...slugs: string[]
  ): Record<string, unknown> =>
    eff({
      choiceSet: {
        id,
        optionList: { options: slugs.map((s) => ({ id: s, label: s })) },
      },
    });
  const ancestryChoice = (id: string): Record<string, unknown> =>
    eff({ choiceSet: { id, explicit: { ids: ["ancestry.a", "ancestry.b"] } } });
  const grantPool = (fromChoice: string): Record<string, unknown> =>
    eff({ grantFeatPool: { fromChoice } });
  const preset = (fromChoice: string): Record<string, unknown> =>
    eff({
      grantEntity: {
        entityId: "feat.a",
        presets: [{ choiceId: "x", fromChoice }],
      },
    });

  it("GrantProficiency.choiceId must name a ChoiceSet in the entity", () => {
    const g = eff({
      grantProficiency: { choiceId: "c", rank: "PROFICIENCY_RANK_TRAINED" },
    });
    expect(local(g)).toEqual([
      "GrantProficiency choiceId `c` names no ChoiceSet in this entity",
    ]);
    expect(local(g, choice("c"))).toEqual([]);
  });
  it("ChoicePreset.fromChoice must name a ChoiceSet in the granting entity", () => {
    expect(local(preset("c"))).toEqual([
      "ChoicePreset fromChoice `c` names no ChoiceSet in this entity",
    ]);
    expect(local(preset("c"), choice("c"))).toEqual([]);
  });
  it("a preset with picks has no fromChoice to resolve", () => {
    expect(
      local(
        eff({
          grantEntity: {
            entityId: "feat.a",
            presets: [{ choiceId: "x", picks: { picks: [{ lore: "Y" }] } }],
          },
        }),
      ),
    ).toEqual([]);
  });
  it("GrantFeatPool.fromChoice must name a ChoiceSet that picks an ancestry", () => {
    expect(local(grantPool("c"))).toEqual([
      "GrantFeatPool fromChoice `c` names no ChoiceSet in this entity",
    ]);
    expect(local(grantPool("c"), choice("c"))).toEqual([
      "GrantFeatPool fromChoice `c` names a ChoiceSet that does not pick an ancestry",
    ]);
    expect(local(grantPool("c"), ancestryChoice("c"))).toEqual([]);
    const byKind = eff({
      choiceSet: { id: "c", filter: { kind: "ENTITY_KIND_ANCESTRY" } },
    });
    expect(local(grantPool("c"), byKind)).toEqual([]);
    const other = eff({
      choiceSet: { id: "c", filter: { kind: "ENTITY_KIND_FEAT" } },
    });
    expect(local(grantPool("c"), other)).toEqual([
      "GrantFeatPool fromChoice `c` names a ChoiceSet that does not pick an ancestry",
    ]);
  });
  it("CHOICE_OPTION needs a ChoiceSet with an optionList and one of its option slugs", () => {
    const t = (value: string): Record<string, unknown> =>
      term({ kind: "TERM_KIND_CHOICE_OPTION", choiceId: "c", value });
    expect(local(t("reach"))).toEqual([
      "Term choiceId `c` names no ChoiceSet in this entity",
    ]);
    expect(local(t("reach"), choice("c"))).toEqual([
      "Term choiceId `c` names a ChoiceSet with no optionList",
    ]);
    expect(local(t("nope"), optionChoice("c", "reach"))).toEqual([
      "TERM_KIND_CHOICE_OPTION value `nope` is not an option of ChoiceSet `c`",
    ]);
    expect(local(t(""), optionChoice("c", "reach"))).toEqual([
      "TERM_KIND_CHOICE_OPTION value `` is not an option of ChoiceSet `c`",
    ]);
    expect(local(t("reach"), optionChoice("c", "reach"))).toEqual([]);
  });
  it("partial mode skips them", () => {
    const opts = { partial: true };
    const t = term({
      kind: "TERM_KIND_CHOICE_OPTION",
      choiceId: "c",
      value: "x",
    });
    expect(
      entityLocalErrors({ effects: [t, grantPool("c"), preset("c")] }, opts),
    ).toEqual([]);
  });
});

describe("entityLocalErrors conventions [DATA-015]", () => {
  it("toggle fields follow the activation", () => {
    expect(
      local(eff({ activation: "ACTIVATION_TOGGLED", label: "L" })),
    ).toEqual([
      "effect with activation ACTIVATION_TOGGLED requires `toggleId`",
    ]);
    expect(local(eff({ toggleId: "t" }))).toEqual([
      "`toggleId` is set but activation is ACTIVATION_PASSIVE, not ACTIVATION_TOGGLED",
    ]);
    expect(local(eff({ label: "L" }))).toEqual([
      "`label` is set but activation is ACTIVATION_PASSIVE, not ACTIVATION_TOGGLED",
    ]);
    expect(
      local(
        eff({ activation: "ACTIVATION_TOGGLED", toggleId: "t", label: "L" }),
      ),
    ).toEqual([]);
  });
  it("an item's own effects, its variants' included, leave `temporary` unset", () => {
    const gain = {
      activation: "ACTIVATION_PASSIVE",
      grantEntity: { entityId: "item.lamp" },
    };
    const held = { ...gain, temporary: "TEMPORARY_LIMIT_ANY_OPTION" };
    const item = (own: Json[], variant: Json[], partial = false) =>
      entityLocalErrors(
        {
          id: "item.x",
          effects: own,
          item: {
            variants: [{ grade: "ITEM_GRADE_TACTICAL", effects: variant }],
          },
        },
        { partial },
      );
    const problem = (where = "") =>
      `an item's own effect${where} sets \`temporary\`; leave it unset. Where the text calls the gain temporary, a \`grantProficiency\` takes ACTIVATION_WHILE_EQUIPPED, and any other gain stays text only`;
    expect(item([gain], [gain])).toEqual([]);
    expect(item([held], [])).toEqual([problem()]);
    expect(item([], [held])).toEqual([
      problem(" in variant ITEM_GRADE_TACTICAL"),
    ]);
    expect(item([held], [], true)).toEqual([problem()]);
    expect(
      entityLocalErrors({ id: "feat.x", feat: {}, effects: [held] }),
    ).toEqual([]);
  });
  it("an effect without activation is not toggled", () => {
    const errs = local({
      id: "x",
      label: "L",
      toggleId: "t",
      note: { text: { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "x" } },
    });
    expect(errs).toEqual([
      "`toggleId` is set but activation is unset, not ACTIVATION_TOGGLED",
      "`label` is set but activation is unset, not ACTIVATION_TOGGLED",
    ]);
  });
  it("TOGGLE_ACTIVE must name a toggle in the entity", () => {
    const t = term({ kind: "TERM_KIND_TOGGLE_ACTIVE", value: "t" });
    const tog = eff({
      activation: "ACTIVATION_TOGGLED",
      toggleId: "t",
      label: "L",
    });
    expect(local(t)).toEqual([
      "TERM_KIND_TOGGLE_ACTIVE names toggle `t`, which no effect in this entity declares",
    ]);
    expect(local(t, tog)).toEqual([]);
  });
  it.each([
    [
      "SELECTOR_TARGET_SAVE",
      "fort",
      "fortitude",
      "selector SELECTOR_TARGET_SAVE has key `fort`; expected `fortitude`, `reflex` or `will`",
    ],
    [
      "SELECTOR_TARGET_SKILL",
      "athletics",
      "skill.athletics",
      "selector SELECTOR_TARGET_SKILL has key `athletics`; expected a `skill.<x>` entity id",
    ],
    [
      "SELECTOR_TARGET_SPEED",
      "land",
      "movement.land",
      "selector SELECTOR_TARGET_SPEED has key `land`; expected a `movement.<x>` entity id",
    ],
    [
      "SELECTOR_TARGET_WEAPON_PROFICIENCY",
      "SIMPLE",
      "WEAPON_CATEGORY_SIMPLE",
      "selector SELECTOR_TARGET_WEAPON_PROFICIENCY has key `SIMPLE`; expected a `WeaponCategory` enum name",
    ],
    [
      "SELECTOR_TARGET_ARMOR_PROFICIENCY",
      "LIGHT",
      "ARMOR_CATEGORY_LIGHT",
      "selector SELECTOR_TARGET_ARMOR_PROFICIENCY has key `LIGHT`; expected an `ArmorCategory` enum name",
    ],
    [
      "SELECTOR_TARGET_STRIKE_ATTACK",
      "sword",
      "item.sword",
      "selector SELECTOR_TARGET_STRIKE_ATTACK has key `sword`; expected a `item.<x>` entity id",
    ],
    [
      "SELECTOR_TARGET_ATTRIBUTE_CHECK",
      "STR",
      "ATTRIBUTE_STRENGTH",
      "selector SELECTOR_TARGET_ATTRIBUTE_CHECK has key `STR`; expected an `Attribute` enum name",
    ],
  ])("%s key %s fails and %s passes", (target, bad, good, message) => {
    expect(local(sel(target, bad))).toEqual([message]);
    expect(local(sel(target, good))).toEqual([]);
  });
  it.each([
    "SELECTOR_TARGET_SAVE",
    "SELECTOR_TARGET_SKILL",
    "SELECTOR_TARGET_WEAPON_PROFICIENCY",
    "SELECTOR_TARGET_ARMOR_PROFICIENCY",
  ])("%s requires a key", (target) => {
    const message = `selector ${target} has key \`\`; expected a key (this target requires one)`;
    expect(local(sel(target))).toEqual([message]);
    expect(local(sel(target, ""))).toEqual([message]);
  });
  it("a key on a no-key target fails; an empty key passes", () => {
    expect(local(sel("SELECTOR_TARGET_AC", "x"))).toEqual([
      "selector SELECTOR_TARGET_AC has key `x`; expected no key (this target takes no key)",
    ]);
    expect(local(sel("SELECTOR_TARGET_AC"))).toEqual([]);
    expect(local(sel("SELECTOR_TARGET_SPEED"))).toEqual([]);
  });
  it("term value conventions", () => {
    expect(
      local(term({ kind: "TERM_KIND_WEAPON_CATEGORY", value: "SIMPLE" })),
    ).not.toEqual([]);
    expect(
      local(
        term({
          kind: "TERM_KIND_WEAPON_CATEGORY",
          value: "WEAPON_CATEGORY_SIMPLE",
        }),
      ),
    ).toEqual([]);
    expect(
      local(term({ kind: "TERM_KIND_SELF_CONDITION", value: "feat.x" })),
    ).not.toEqual([]);
    expect(
      local(term({ kind: "TERM_KIND_SELF_CONDITION", value: "condition.x" })),
    ).toEqual([]);
    expect(
      local(term({ kind: "TERM_KIND_WEAPON_GROUP", value: "club" })),
    ).not.toEqual([]);
  });
  it("PROFICIENCY_AT_LEAST needs selector and rank", () => {
    const sk = { target: "SELECTOR_TARGET_SKILL", key: "skill.a" };
    expect(
      local(
        term({
          kind: "TERM_KIND_PROFICIENCY_AT_LEAST",
          rank: "PROFICIENCY_RANK_TRAINED",
        }),
      ),
    ).toEqual(["TERM_KIND_PROFICIENCY_AT_LEAST requires `selector`"]);
    expect(
      local(term({ kind: "TERM_KIND_PROFICIENCY_AT_LEAST", selector: sk })),
    ).toEqual(["TERM_KIND_PROFICIENCY_AT_LEAST requires `rank`"]);
    expect(
      local(
        term({
          kind: "TERM_KIND_PROFICIENCY_AT_LEAST",
          selector: sk,
          rank: "PROFICIENCY_RANK_TRAINED",
        }),
      ),
    ).toEqual([]);
  });
  it("REF_KIND_CONDITION_VALUE needs entityId", () => {
    const ref = (r: Record<string, unknown>): unknown =>
      eff({ modifier: { value: { ref: r } } });
    expect(local(ref({ kind: "REF_KIND_CONDITION_VALUE" }))).toEqual([
      "REF_KIND_CONDITION_VALUE requires `entityId`",
    ]);
    expect(
      local(ref({ kind: "REF_KIND_CONDITION_VALUE", entityId: "condition.x" })),
    ).toEqual([]);
    expect(
      local(ref({ kind: "REF_KIND_CONDITION_VALUE", entityId: "feat.x" })),
    ).toEqual([
      "REF_KIND_CONDITION_VALUE entityId `feat.x` is not a `condition.<x>` entity id",
    ]);
  });
});

describe("entity-local checks in the pipeline [DATA-013] [DATA-015]", () => {
  const withEffects = (id: string, yaml: string, date = "2026-01-01"): string =>
    ENTITY(id, { date }) + `effects:\n${yaml}`;
  const bad =
    "  - activation: ACTIVATION_PASSIVE\n    toggleId: t\n    note: { selector: { target: SELECTOR_TARGET_INITIATIVE }, text: { origin: TEXT_ORIGIN_ORIGINAL, markdown: x } }\n";
  it("a bundle entity is checked and reported on its file", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": withEffects(
          "feat.example",
          bad,
        ),
      }),
    );
    const errs = validateRoot(root).filter((e) =>
      e.message.includes("toggleId"),
    );
    expect(errs.map((e) => e.path)).toEqual([
      join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
    ]);
  });
  const patch = (effects: string): Record<string, string> => ({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: effects\nreason: errata\nentity:\n  id: feat.example\n  feat: { level: 1, category: FEAT_CATEGORY_GENERAL }\n  effects:\n${effects.replace(/^/gm, "  ")}`,
  });
  it("a PATCH partial is checked for self-contained rules", () => {
    const root = tempRoot(validTree(patch(bad)));
    const errs = validateRoot(root).filter((e) =>
      e.message.includes("toggleId"),
    );
    expect(errs.map((e) => e.path)).toEqual([
      join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
    ]);
  });
  it("[DATA-015] a PATCH of only an item's effects can't set `temporary`", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/item/item.lamp.yaml": ENTITY("item.lamp"),
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/item.lamp.yaml":
          "targetId: item.lamp\nop: OVERRIDE_OP_PATCH\nfieldMask: effects\nreason: errata\nentity:\n  id: item.lamp\n  effects:\n    - activation: ACTIVATION_PASSIVE\n      grantEntity: { entityId: feat.example }\n      temporary: TEMPORARY_LIMIT_ANY_OPTION\n",
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/item.lamp.yaml"),
        message: expect.stringContaining("effect sets `temporary`"),
      },
    ]);
  });
  it("an entity-local error introduced by one PATCH is reported on that PATCH only, not on a later PATCH", () => {
    const t =
      "  - activation: ACTIVATION_PASSIVE\n    when: { term: { kind: TERM_KIND_CHOICE_EQUALS, choiceId: c, value: feat.example } }\n    note: { selector: { target: SELECTOR_TARGET_INITIATIVE }, text: { origin: TEXT_ORIGIN_ORIGINAL, markdown: x } }\n";
    const c =
      "  - activation: ACTIVATION_PASSIVE\n    choiceSet: { id: c, explicit: { ids: [feat.example] } }\n";
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": withEffects(
          "feat.example",
          c,
        ),
        ...patch(t),
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: name\nentity:\n  id: feat.example\n  name: Renamed\n",
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message: "Term choiceId `c` names no ChoiceSet in this entity",
      },
    ]);
  });
  it("[DATA-019] a PATCH whose mask copies provenance must leave sourceId and releaseDate set", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: provenance\nreason: errata\nentity:\n  id: feat.example\n  provenance: { page: 5 }\n",
      }),
    );
    const file = join(root, "demo/2026-06-01/overrides/feat.example.yaml");
    // The partial may carry part of `provenance`; the patched result must still be whole, and the
    // error is reported on the PATCH file by the patched-result pass.
    expect(validateRoot(root)).toEqual([
      {
        path: file,
        message:
          "patched entity is missing required field `provenance.sourceId`",
      },
      {
        path: file,
        message:
          "patched entity is missing required field `provenance.releaseDate`",
      },
    ]);
  });
  it("[DATA-002] a PATCH whose mask copies a body message must leave the patched body whole", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nfieldMask: feat\nreason: errata\nentity:\n  id: feat.example\n  feat: { level: 3 }\n",
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message: "patched entity is missing required field `feat.category`",
      },
    ]);
  });
  it("a PATCH adding a Term.choiceId resolves against the patched result, not the partial", () => {
    const t =
      "  - activation: ACTIVATION_PASSIVE\n    when: { term: { kind: TERM_KIND_CHOICE_EQUALS, choiceId: c, value: feat.example } }\n    note: { selector: { target: SELECTOR_TARGET_INITIATIVE }, text: { origin: TEXT_ORIGIN_ORIGINAL, markdown: x } }\n";
    const c =
      "  - activation: ACTIVATION_PASSIVE\n    choiceSet: { id: c, explicit: { ids: [feat.example] } }\n";
    const okRoot = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": withEffects(
          "feat.example",
          c,
        ),
        ...patch(t),
      }),
    );
    // The patch replaces effects, dropping the ChoiceSet: the patched result is broken.
    const errs = validateRoot(okRoot).filter((e) =>
      e.message.includes("choiceId"),
    );
    expect(errs.map((e) => e.path)).toEqual([
      join(okRoot, "demo/2026-06-01/overrides/feat.example.yaml"),
    ]);
    const goodRoot = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": withEffects(
          "feat.example",
          c,
        ),
        ...patch(c + t),
      }),
    );
    expect(
      validateRoot(goodRoot).filter((e) => e.message.includes("choiceId")),
    ).toEqual([]);
  });
});

describe("PATCH results and partials", () => {
  const prereq =
    "  prerequisites:\n    term: { kind: TERM_KIND_HAS_ENTITY, value: trait.general }\n";
  const featWithPrereq = ENTITY("feat.example").replace(
    "feat: { level: 1, category: FEAT_CATEGORY_GENERAL }",
    `feat:\n  level: 1\n  category: FEAT_CATEGORY_GENERAL\n${prereq}`,
  );
  const patchFile = (mask: string, entity: string): Record<string, string> => ({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n  id: feat.example\n${entity}`,
  });
  const file = (root: string): string =>
    join(root, "demo/2026-06-01/overrides/feat.example.yaml");

  it("[DATA-009] a PATCH that empties a required oneof is schema-checked on the patched result", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": featWithPrereq,
        ...patchFile("feat.prerequisites.term", ""),
      }),
    );
    const errors = validateRoot(root);
    expect(errors.map((e) => e.path)).toEqual([file(root)]);
    expect(errors.map((e) => e.message)).toEqual([
      "patched entity: feat.prerequisites.test: exactly one field is required in oneof [required]",
    ]);
  });

  it("[DATA-009] a PATCH that double-sets a oneof is schema-checked on the patched result", () => {
    const not =
      "  feat:\n    prerequisites:\n      not: { term: { kind: TERM_KIND_HAS_ENTITY, value: trait.general } }\n";
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": featWithPrereq,
        ...patchFile("feat.prerequisites.not", not),
      }),
    );
    const errors = validateRoot(root);
    expect(errors.map((e) => e.path)).toEqual([file(root)]);
    expect(errors.map((e) => e.message)).toEqual([
      "patched entity: cannot decode oneof sf2e.v1.Predicate.test from JSON: oneof set multiple times by term and not",
    ]);
  });

  it("[DATA-009] a schema problem already present before the PATCH is not blamed on it", () => {
    // feat.example carries a broken prerequisites in its base only through an earlier PATCH; a later PATCH of `name` is not blamed.
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": featWithPrereq,
        ...patchFile("feat.prerequisites.term", ""),
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: name\nentity:\n  id: feat.example\n  name: Renamed\n",
      }),
    );
    expect(validateRoot(root).map((e) => e.path)).toEqual([file(root)]);
  });

  describe("a PATCH is checked only if the entity was valid just before it", () => {
    const base = featWithPrereq.replace(
      "  category: FEAT_CATEGORY_GENERAL\n",
      "  category: FEAT_CATEGORY_GENERAL\n  actionCost: { kind: ACTION_KIND_ACTIONS, actions: 1 }\n",
    );
    const override = (
      date: string,
      body: string,
      id = "feat.example",
    ): Record<string, string> => ({
      [`demo/${date}/release.yaml`]: RELEASE(date),
      [`demo/${date}/overrides/${id}.yaml`]: `targetId: ${id}\nreason: errata\n${body}`,
    });
    const patch = (
      date: string,
      mask: string,
      entity = "",
      id = "feat.example",
    ): Record<string, string> =>
      override(
        date,
        `op: OVERRIDE_OP_PATCH\nfieldMask: ${mask}\nentity:\n  id: ${id}\n${entity}`,
        id,
      );
    const replace = (date: string): Record<string, string> =>
      override(
        date,
        `op: OVERRIDE_OP_REPLACE\nentity:\n${base.replaceAll("2026-01-01", date).replace(/^(?=.)/gm, "  ")}`,
      );
    /** `<release>: <message>` per error; the PATCHes are listed in release order. */
    const run = (...files: Record<string, string>[]): string[] => {
      const root = tempRoot(
        validTree({
          "demo/2026-01-01/entities/feat/feat.example.yaml": base,
          ...(Object.assign({}, ...files) as Record<string, string>),
        }),
      );
      return validateRoot(root).map(
        (e) => `${e.path.slice(root.length + 1).split("/")[1]!}: ${e.message}`,
      );
    };
    const repair =
      "  feat: { actionCost: { kind: ACTION_KIND_ACTIONS, actions: 1 } }\n";
    const not =
      "  feat: { prerequisites: { not: { term: { kind: TERM_KIND_HAS_ENTITY, value: trait.general } } } }\n";
    const NAME = "patched entity is missing required field `name`";
    const KIND =
      "patched entity is missing required field `feat.actionCost.kind`";
    const ONEOF =
      "2026-06-01: patched entity: feat.prerequisites.test: exactly one field is required in oneof [required]";

    it("[DATA-009] the base and the repairs are valid", () => {
      expect(
        run(
          patch("2026-06-01", "feat.actionCost", repair),
          replace("2026-09-01"),
        ),
      ).toEqual([]);
    });

    it("[DATA-002] a PATCH that clears a deep field and a whole-entity field, then a partial repair", () => {
      expect(
        run(
          patch("2026-06-01", "name,feat.actionCost.kind"),
          patch("2026-09-01", "feat.actionCost", repair),
        ),
      ).toEqual([`2026-06-01: ${KIND}`]);
    });

    it("[DATA-002] a second PATCH breaks another field, then a third repairs it", () => {
      expect(
        run(
          patch("2026-06-01", "name"),
          patch("2026-09-01", "feat.actionCost.kind"),
          patch("2026-12-01", "feat.actionCost", repair),
        ),
      ).toEqual([`2026-06-01: ${NAME}`]);
    });

    it("[DATA-009] a PATCH that clears a deep field and empties a oneof, then a partial repair", () => {
      expect(
        run(
          patch("2026-06-01", "feat.actionCost.kind,feat.prerequisites.term"),
          patch("2026-09-01", "feat.actionCost", repair),
        ),
      ).toEqual([`2026-06-01: ${KIND}`]);
    });

    it("[DATA-009] a PATCH empties a oneof, a second clears a deep field, then a third repairs it", () => {
      const errors = run(
        patch("2026-06-01", "feat.prerequisites.term"),
        patch("2026-09-01", "feat.actionCost.kind"),
        patch("2026-12-01", "feat.actionCost", repair),
      );
      expect(errors).toEqual([ONEOF]);
    });

    it("[DATA-009] a PATCH that clears a deep field and double-sets a oneof, then a partial repair", () => {
      const errors = run(
        patch("2026-06-01", "feat.actionCost.kind,feat.prerequisites.not", not),
        patch("2026-09-01", "feat.actionCost", repair),
      );
      expect(errors).toEqual([`2026-06-01: ${KIND}`]);
    });

    it("[DATA-009] a PATCH that clears the name and double-sets a oneof, then a partial repair", () => {
      const errors = run(
        patch("2026-06-01", "name,feat.prerequisites.not", not),
        patch("2026-09-01", "feat.prerequisites.not"),
      );
      expect(errors).toEqual([
        "2026-06-01: patched entity: cannot decode oneof sf2e.v1.Predicate.test from JSON: oneof set multiple times by term and not",
      ]);
    });

    it("[DATA-002] a REPLACE makes the entity valid again, so a later bad PATCH is reported", () => {
      expect(
        run(
          patch("2026-06-01", "name"),
          replace("2026-09-01"),
          patch("2026-12-01", "feat.actionCost.kind"),
        ),
      ).toEqual([`2026-06-01: ${NAME}`, `2026-12-01: ${KIND}`]);
    });

    it("[DATA-002] a PATCH that repairs the entity makes a later bad PATCH reported too", () => {
      expect(
        run(
          patch("2026-06-01", "name"),
          patch("2026-09-01", "name", "  name: Renamed\n"),
          patch("2026-12-01", "feat.actionCost.kind"),
        ),
      ).toEqual([`2026-06-01: ${NAME}`, `2026-12-01: ${KIND}`]);
    });

    it("[DATA-002] a bad PATCH of one entity does not hide a bad PATCH of another", () => {
      expect(
        run(
          patch("2026-06-01", "name"),
          patch("2026-09-01", "name", "", "trait.general"),
        ),
      ).toEqual([`2026-06-01: ${NAME}`, `2026-09-01: ${NAME}`]);
    });
  });

  it("[DATA-002] a nested required field a PATCH strips is reported on the patched result", () => {
    const root = tempRoot(
      validTree(patchFile("feat.category", "  feat: { level: 1 }\n")),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: file(root),
        message: "patched entity is missing required field `feat.category`",
      },
    ]);
  });

  it("[DATA-013] a PATCH partial's entity-local rules skip fields outside its mask", () => {
    const dup =
      "  effects:\n    - { id: a, activation: ACTIVATION_PASSIVE, note: { selector: { target: SELECTOR_TARGET_INITIATIVE }, text: { origin: TEXT_ORIGIN_ORIGINAL, markdown: x } } }\n    - { id: a, activation: ACTIVATION_PASSIVE, note: { selector: { target: SELECTOR_TARGET_INITIATIVE }, text: { origin: TEXT_ORIGIN_ORIGINAL, markdown: x } } }\n";
    const root = tempRoot(
      validTree(patchFile("name", `  name: Renamed\n${dup}`)),
    );
    expect(validateRoot(root)).toEqual([]);
    const masked = tempRoot(validTree(patchFile("effects", dup)));
    expect(validateRoot(masked).map((e) => e.message)).toEqual([
      "duplicate effect id `a`",
    ]);
  });

  it("[DATA-014] a spell selector key error is reported on the file that holds the key, not on a later PATCH", () => {
    const dc =
      "effects:\n  - activation: ACTIVATION_PASSIVE\n    modifier:\n      selector: { target: SELECTOR_TARGET_SPELL_DC, key: nope }\n      bonusType: BONUS_TYPE_CIRCUMSTANCE\n      value: { constant: 1 }\n";
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml":
          ENTITY("feat.example") + dc,
        ...patchFile("name", "  name: Renamed\n"),
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
        message: "spell selector key `nope` names no GrantSpellcasting id",
      },
    ]);
  });

  it("[DATA-014] a duplicate GrantSpellcasting id is reported on the file that granted it, not on a later PATCH", () => {
    const g = (id: string): string =>
      ENTITY(id) +
      "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantSpellcasting: { id: s, traditionId: tradition.arcane, kind: SPELLCASTING_KIND_PREPARED }\n";
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": g("feat.example"),
        "demo/2026-01-01/entities/feat/feat.other.yaml": g("feat.other"),
        ...patchFile("name", "  name: Renamed\n"),
      }),
    );
    const paths = validateRoot(root)
      .filter((e) => e.message.includes("GrantSpellcasting id `s`"))
      .map((e) => e.path)
      .sort();
    expect(paths).toEqual(
      [
        join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
        join(root, "demo/2026-01-01/entities/feat/feat.other.yaml"),
      ].sort(),
    );
  });
});

describe("spellcastingErrors [DATA-014]", () => {
  const res = (entities: Record<string, unknown[]>): Map<string, Resolved> =>
    new Map(
      Object.entries(entities).map(([id, effects]) => [
        id,
        { json: { id, effects }, path: `/p/${id}.yaml`, contributors: [] },
      ]),
    );
  const grant = (id: string): Record<string, unknown> =>
    eff({ grantSpellcasting: { id } });
  const dc = (key: string): Record<string, unknown> =>
    sel("SELECTOR_TARGET_SPELL_DC", key);

  it("two different entities granting the same id fail on both files", () => {
    const errs = spellcastingErrors(
      res({ "class-feature.a": [grant("s")], "class-feature.b": [grant("s")] }),
    );
    expect(errs.map((e) => e.path).sort()).toEqual([
      "/p/class-feature.a.yaml",
      "/p/class-feature.b.yaml",
    ]);
  });
  it("a granted id in a tainted entity still resolves keys, and reports land only on clean entities", () => {
    const f = res({ "class-feature.a": [grant("s")], "feat.b": [dc("s")] });
    expect(spellcastingErrors(f, new Set(["class-feature.a"]))).toEqual([]);
    const dup = res({
      "class-feature.a": [grant("s")],
      "class-feature.c": [grant("s")],
    });
    expect(
      spellcastingErrors(dup, new Set(["class-feature.a"])).map((e) => e.path),
    ).toEqual(["/p/class-feature.c.yaml"]);
  });
  it("tolerated ids (grants in skipped releases) resolve keys", () => {
    expect(
      spellcastingErrors(
        res({ "feat.b": [dc("s")] }),
        new Set(),
        new Set(["s"]),
      ),
    ).toEqual([]);
  });
  it("a same-entity duplicate grant id fails per file", () => {
    expect(local(grant("s"), grant("s"))).toEqual([
      "GrantSpellcasting id `s` is granted more than once in this entity",
    ]);
  });
  it("end to end: a key naming a grant in a skipped release is tolerated", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml":
          ENTITY("feat.example") +
          "effects:\n  - activation: ACTIVATION_PASSIVE\n    modifier: { selector: { target: SELECTOR_TARGET_SPELL_DC, key: s } }\n",
        "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
        "demo/2026-02-01/entities/trait/trait.broken.yaml":
          "id: trait.broken\n",
        "demo/2026-02-01/entities/class-feature/class-feature.a.yaml":
          ENTITY("class-feature.a", { date: "2026-02-01" }) +
          "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantSpellcasting: { id: s }\n",
      }),
    );
    expect(
      validateRoot(root).filter((e) => e.message.includes("GrantSpellcasting")),
    ).toEqual([]);
  });
  it("different ids pass, and a single entity's id does not collide with itself", () => {
    expect(
      spellcastingErrors(
        res({
          "class-feature.a": [grant("s")],
          "class-feature.b": [grant("t")],
        }),
      ),
    ).toEqual([]);
  });
  it("a SPELL_DC key naming no granted id fails on the referencing file", () => {
    const errs = spellcastingErrors(
      res({ "class-feature.a": [grant("s")], "feat.b": [dc("nope")] }),
    );
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe("/p/feat.b.yaml");
  });
  it("a SPELL_DC key naming a granted id, or empty, passes", () => {
    expect(
      spellcastingErrors(
        res({ "class-feature.a": [grant("s")], "feat.b": [dc("s"), dc("")] }),
      ),
    ).toEqual([]);
    expect(
      spellcastingErrors(res({ "feat.b": [sel("SELECTOR_TARGET_SPELL_DC")] })),
    ).toEqual([]);
  });
  it("[DATA-014] a selector key error is reported on the PATCH that brings it about, not on a later one", () => {
    const patch = (date: string, mask: string, entity: string) => ({
      [`demo/${date}/release.yaml`]: RELEASE(date),
      [`demo/${date}/overrides/feat.example.yaml`]: `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n  id: feat.example\n${entity}`,
    });
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
          "feat.example",
        ).replace(
          "category: FEAT_CATEGORY_GENERAL }",
          "category: FEAT_CATEGORY_GENERAL, prerequisites: { term: { kind: TERM_KIND_PROFICIENCY_AT_LEAST, rank: PROFICIENCY_RANK_TRAINED, selector: { target: SELECTOR_TARGET_SPELL_DC } } } }",
        ),
        ...patch(
          "2026-06-01",
          "feat.prerequisites.term.selector.key",
          "  feat: { prerequisites: { term: { kind: TERM_KIND_PROFICIENCY_AT_LEAST, selector: { target: SELECTOR_TARGET_SPELL_DC, key: nope } } } }\n",
        ),
        ...patch("2026-09-01", "name", "  name: Renamed\n"),
      }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
        message: "spell selector key `nope` names no GrantSpellcasting id",
      },
    ]);
  });
  it("skips tainted entities", () => {
    expect(
      spellcastingErrors(res({ "feat.b": [dc("nope")] }), new Set(["feat.b"])),
    ).toEqual([]);
  });
  it("end to end: a REPLACE of the granting entity does not collide with its earlier version", () => {
    const g = (d: string): string =>
      ENTITY("class-feature.a", { date: d }) +
      "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantSpellcasting: { id: s, traditionId: tradition.arcane, kind: SPELLCASTING_KIND_PREPARED }\n";
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/class-feature/class-feature.a.yaml":
          g("2026-01-01"),
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/class-feature.a.yaml": `targetId: class-feature.a\nop: OVERRIDE_OP_REPLACE\nreason: errata\nentity:\n${indent(g("2026-06-01"))}\n`,
      }),
    );
    expect(
      validateRoot(root).filter((e) => e.message.includes("GrantSpellcasting")),
    ).toEqual([]);
  });
});

describe("loreTopicErrors [DATA-015]", () => {
  const term = (key: string, loreTopic?: string): Json => ({
    prerequisites: {
      allOf: [
        {
          term: {
            kind: "TERM_KIND_PROFICIENCY_AT_LEAST",
            selector: { target: "SELECTOR_TARGET_SKILL", key },
            loreTopic,
          },
        },
      ],
    },
  });
  const state = (json: Json, contributors: Contributor[] = []) =>
    new Map<string, Resolved>([
      [
        "skill.tale",
        {
          json: { id: "skill.tale", skill: { isLoreTemplate: true } },
          path: "/tale.yaml",
          contributors: [],
        },
      ],
      [
        "skill.hum",
        {
          json: { id: "skill.hum", skill: { isLoreTemplate: false } },
          path: "/hum.yaml",
          contributors: [],
        },
      ],
      ["feat.a", { json, path: "/a.yaml", contributors }],
    ]);
  const refused = (key: string) => ({
    path: "/a.yaml",
    message: `a term with loreTopic has the selector key \`${key}\`; expected the Lore template skill (\`isLoreTemplate\`)`,
  });

  it("[DATA-015] a term with loreTopic has the Lore template as its selector's key", () => {
    expect(loreTopicErrors(state(term("skill.tale", "Kites")))).toEqual([]);
    expect(loreTopicErrors(state(term("skill.hum")))).toEqual([]);
    for (const key of ["skill.hum", ""])
      expect(loreTopicErrors(state(term(key, "Kites")))).toEqual([
        refused(key),
      ]);
  });
  it("[DATA-015] a skill that is missing or in a skipped release is left to the other checks", () => {
    expect(loreTopicErrors(state(term("skill.gone", "Kites")))).toEqual([]);
    for (const id of ["skill.hum", "feat.a"])
      expect(
        loreTopicErrors(state(term("skill.hum", "Kites")), new Set([id])),
      ).toEqual([]);
  });
  it('[DATA-015] a loreTopic is written without its " Lore"', () => {
    for (const topic of ["Kite Lore", "kite lore"])
      expect(loreTopicErrors(state(term("skill.tale", topic)))).toEqual([
        {
          path: "/a.yaml",
          message: `loreTopic \`${topic}\` ends in " Lore"; leave that word out`,
        },
      ]);
    for (const topic of ["Folklore", "Lore Keeping"])
      expect(loreTopicErrors(state(term("skill.tale", topic)))).toEqual([]);
    expect(
      loreTopicErrors(
        state(term("skill.tale", "Kite Lore"), [
          written("/first.yaml", term("skill.tale", "Kite Lore")),
          written("/second.yaml", term("skill.tale", "Kite")),
        ]),
      ).map((e) => e.path),
    ).toEqual(["/first.yaml"]);
  });
  it("[DATA-015] the error names the latest file that holds the term", () => {
    const bad = term("skill.hum", "Kites");
    expect(
      loreTopicErrors(
        state(bad, [
          written("/first.yaml", bad),
          written("/second.yaml", bad),
          written("/third.yaml", term("skill.hum")),
          written("/fourth.yaml", term("skill.tale", "Kites")),
        ]),
      ).map((e) => e.path),
    ).toEqual(["/second.yaml"]);
  });
  describe("through validate", () => {
    const skill = (id: string, more = ""): string =>
      ENTITY(id, {
        body: `skill: { attribute: ATTRIBUTE_INTELLIGENCE${more} }`,
      });
    const tree = (
      key: string,
      topic: string,
      more: Record<string, string> = {},
    ) =>
      messages(
        validTree({
          "demo/2026-01-01/entities/skill/skill.tale.yaml": skill(
            "skill.tale",
            ", isLoreTemplate: true",
          ),
          "demo/2026-01-01/entities/skill/skill.hum.yaml": skill("skill.hum"),
          "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY(
            "feat.example",
            {
              body: `feat:\n  level: 1\n  category: FEAT_CATEGORY_GENERAL\n  prerequisites:\n    term:\n      kind: TERM_KIND_PROFICIENCY_AT_LEAST\n      selector: { target: SELECTOR_TARGET_SKILL, key: ${key} }\n      rank: PROFICIENCY_RANK_TRAINED\n      loreTopic: ${topic}`,
            },
          ),
          ...more,
        }),
      );
    it('[DATA-015] a loreTopic is allowed on the Lore template only, without its " Lore"', () => {
      expect(tree("skill.tale", "Kites")).toEqual([]);
      expect(tree("skill.hum", "Kites")).toEqual([
        refused("skill.hum").message,
      ]);
      expect(tree("skill.tale", "Kite Lore")).toEqual([
        'loreTopic `Kite Lore` ends in " Lore"; leave that word out',
      ]);
    });
    it("[DATA-015] a skill that a skipped release overrides isn't judged", () => {
      const skipped = {
        "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
        "demo/2026-02-01/entities/trait/trait.broken.yaml":
          "id: trait.broken\n",
      };
      const { message } = refused("skill.hum");
      expect(tree("skill.hum", "Kites", skipped)).toContain(message);
      expect(
        tree("skill.hum", "Kites", {
          ...skipped,
          "demo/2026-02-01/overrides/skill.hum.yaml":
            "targetId: skill.hum\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: skill.isLoreTemplate\nentity: { id: skill.hum, skill: { isLoreTemplate: true } }\n",
        }),
      ).not.toContain(message);
    });
  });
});

describe("cross-entity choice references [DATA-013]", () => {
  const grant = (presetChoice: string, entityId = "feat.other"): string =>
    `effects:\n  - activation: ACTIVATION_PASSIVE\n    grantEntity:\n      entityId: ${entityId}\n      presets:\n        - choiceId: ${presetChoice}\n          deityDivineSkill: true\n`;
  const withChoice = (id: string): string =>
    `effects:\n  - activation: ACTIVATION_PASSIVE\n    choiceSet:\n      id: ${id}\n      explicit: { ids: [feat.example] }\n`;
  const tree = (
    presetChoice: string,
    entityId?: string,
    other = withChoice("pick"),
  ): Record<string, string> =>
    validTree({
      "demo/2026-01-01/entities/feat/feat.example.yaml":
        ENTITY("feat.example") + grant(presetChoice, entityId),
      "demo/2026-01-01/entities/feat/feat.other.yaml":
        ENTITY("feat.other") + other,
    });

  it("ChoicePreset.choiceId must name a ChoiceSet of the granted entity", () => {
    const root = tempRoot(tree("nope"));
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
        message:
          "ChoicePreset choiceId `nope` names no ChoiceSet of the granted entity `feat.other`",
      },
    ]);
    expect(messages(tree("pick"))).toEqual([]);
  });
  it("a granted entity that does not exist is left to the closure check", () => {
    expect(messages(tree("pick", "feat.missing"))).toEqual([
      "references unknown id `feat.missing`",
    ]);
  });
  it("a PATCH that removes the granted ChoiceSet is caught on the patched state", () => {
    const patch =
      "targetId: feat.other\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: effects\nentity:\n  id: feat.other\n  effects: []\n";
    const m = messages({
      ...tree("pick"),
      "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
      "demo/2026-06-01/overrides/feat.other.yaml": patch,
    });
    expect(m).toEqual([
      "ChoicePreset choiceId `pick` names no ChoiceSet of the granted entity `feat.other`",
    ]);
  });
});

describe("deity divineAttributes on a patched result [DATA-020]", () => {
  const deity = (attrs: string): string =>
    ENTITY("deity.example", {
      body: `deity: { divineAttributes: ${attrs}, divineSkillIds: [skill.religion] }`,
    });
  const base = (): Record<string, string> => ({
    "demo/2026-01-01/entities/deity/deity.example.yaml": deity(
      "[ATTRIBUTE_STRENGTH, ATTRIBUTE_WISDOM]",
    ),
    "demo/2026-01-01/entities/skill/skill.religion.yaml": ENTITY(
      "skill.religion",
      { body: "skill: { attribute: ATTRIBUTE_WISDOM }" },
    ),
  });
  const patch = (attrs: string): Record<string, string> => ({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    "demo/2026-06-01/overrides/deity.example.yaml": `targetId: deity.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: deity.divineAttributes\nentity:\n  id: deity.example\n  deity:\n    divineAttributes: ${attrs}\n`,
  });
  it("a deity with two attributes validates", () => {
    expect(messages(validTree(base()))).toEqual([]);
  });
  it("a PATCH that leaves one attribute fails on the PATCH file", () => {
    const root = tempRoot(
      validTree({ ...base(), ...patch("[ATTRIBUTE_STRENGTH]") }),
    );
    expect(validateRoot(root)).toEqual([
      {
        path: join(root, "demo/2026-06-01/overrides/deity.example.yaml"),
        message:
          "patched entity needs at least 2 items in `deity.divineAttributes`",
      },
    ]);
  });
  it("a PATCH that keeps two attributes validates", () => {
    expect(
      messages(
        validTree({
          ...base(),
          ...patch("[ATTRIBUTE_DEXTERITY, ATTRIBUTE_WISDOM]"),
        }),
      ),
    ).toEqual([]);
  });
});

describe("reference closure within the selection a release's source implies [DATA-011]", () => {
  const R = "SOURCE_KIND_RULEBOOK";
  const entityIn = (source: string, id: string, date: string): string =>
    ENTITY(id, { date }).replace("sourceId: demo", `sourceId: ${source}`);
  /** `b` defines feat.example (trait `general`); the trait is defined by `holder` at 2026-01-01. */
  const tree = (
    holder: string,
    extra: Record<string, string>,
  ): Record<string, string> => ({
    ...extra,
    [`${holder}/2026-01-01/entities/trait/trait.general.yaml`]: entityIn(
      holder,
      "trait.general",
      "2026-01-01",
    ),
    "../reserved-terms.yaml": "[]\n",
  });
  const errorsOf = (
    files: Record<string, string>,
  ): { path: string; message: string }[] => {
    const root = tempRoot(files);
    return validateRoot(root).map((e) => ({
      path: e.path.slice(root.length + 1),
      message: e.message,
    }));
  };
  const book = (
    relations: Parameters<typeof sourceTree>[3] = {},
    kind = R,
    id = "b",
  ): Record<string, string> => ({
    ...sourceTree(id, kind, [["2026-06-01"]], relations),
    [`${id}/2026-06-01/entities/feat/feat.example.yaml`]: entityIn(
      id,
      "feat.example",
      "2026-06-01",
    ),
  });

  it("a reference to an entity defined only in an unrelated book fails", () => {
    expect(
      errorsOf(
        tree("c", { ...book(), ...sourceTree("c", R, [["2026-01-01"]]) }),
      ),
    ).toEqual([
      {
        path: "b/2026-06-01/entities/feat/feat.example.yaml",
        message:
          "references `trait.general`, which only releases outside those `b` builds on as of its release define",
      },
    ]);
  });

  it("a reference to an entity of a required book passes, directly or transitively", () => {
    expect(
      errorsOf(
        tree("c", {
          ...book({ requires: ["c"] }),
          ...sourceTree("c", R, [["2026-01-01"]]),
        }),
      ),
    ).toEqual([]);
    expect(
      errorsOf(
        tree("d", {
          ...book({ requires: ["c"] }),
          ...sourceTree("c", R, [["2026-01-01"]], { requires: ["d"] }),
          ...sourceTree("d", R, [["2026-01-01"]]),
        }),
      ),
    ).toEqual([]);
  });

  it("a reference to an entity of the core source passes without declaring it", () => {
    expect(
      errorsOf(
        tree("core", {
          ...book(),
          ...sourceTree("core", R, [["2026-01-01"]], { core: true }),
        }),
      ),
    ).toEqual([]);
  });

  it("an errata's reference resolved by its amended source passes, and by what that source requires", () => {
    const errata = (amends: string): Record<string, string> =>
      book({ amends }, "SOURCE_KIND_ERRATA", "e");
    expect(
      errorsOf(
        tree("c", { ...errata("c"), ...sourceTree("c", R, [["2026-01-01"]]) }),
      ),
    ).toEqual([]);
    expect(
      errorsOf(
        tree("c", {
          ...errata("a"),
          ...sourceTree("a", R, [["2026-01-01"]], { requires: ["c"] }),
          ...sourceTree("c", R, [["2026-01-01"]]),
        }),
      ),
    ).toEqual([]);
  });

  it("a release of a required source dated after the release doesn't resolve its references, even when it is ordered first", () => {
    // `c@2026-01-01` supersedes the errata `x@2026-06-01`, which follows `d@2026-06-01`, so `d@2026-06-01` is ordered first.
    const files = tree("d", {
      ...sourceTree("c", R, [["2026-01-01", [["x", "2026-06-01"]]]], {
        requires: ["d"],
      }),
      "c/2026-01-01/entities/feat/feat.example.yaml": entityIn(
        "c",
        "feat.example",
        "2026-01-01",
      ),
      ...sourceTree("x", "SOURCE_KIND_ERRATA", [["2026-06-01"]], {
        amends: "c",
        requires: ["d"],
      }),
      ...sourceTree("d", R, [["2026-06-01"]]),
    });
    delete files["d/2026-01-01/entities/trait/trait.general.yaml"];
    files["d/2026-06-01/entities/trait/trait.general.yaml"] = entityIn(
      "d",
      "trait.general",
      "2026-06-01",
    );
    expect(errorsOf(files)).toEqual([
      {
        path: "c/2026-01-01/entities/feat/feat.example.yaml",
        message:
          "references `trait.general`, which only releases outside those `c` builds on as of its release define",
      },
    ]);
  });

  it("references resolve in each source's whole implied selection after all its releases apply", () => {
    // `base` removes the trait that `later` uses; `remaster`, which `later` doesn't build on, defines it again.
    const files = {
      ...sourceTree("core", R, [["2026-01-01"]], { core: true }),
      ...sourceTree("base", R, [["2026-01-01"], ["2026-03-01"]]),
      "base/2026-01-01/entities/trait/trait.general.yaml": entityIn(
        "base",
        "trait.general",
        "2026-01-01",
      ),
      "base/2026-03-01/overrides/trait.general.yaml":
        "targetId: trait.general\nop: OVERRIDE_OP_REMOVE\nreason: dropped\n",
      ...sourceTree("remaster", R, [["2026-04-01"]], { revises: ["base"] }),
      "remaster/2026-04-01/entities/trait/trait.general.yaml": entityIn(
        "remaster",
        "trait.general",
        "2026-04-01",
      ),
      ...sourceTree("later", R, [["2026-02-01"], ["2026-05-01"]], {
        requires: ["base"],
      }),
      "later/2026-02-01/entities/feat/feat.example.yaml": entityIn(
        "later",
        "feat.example",
        "2026-02-01",
      ),
      "../reserved-terms.yaml": "[]\n",
    };
    expect(errorsOf(files)).toEqual([
      {
        path: "later/2026-02-01/entities/feat/feat.example.yaml",
        message:
          "references `trait.general`, which no longer exists in the releases `later` builds on after they all apply",
      },
    ]);
  });

  it("a REPLACE or PATCH target resolves in the overriding release's implied selection; a REMOVE's needn't", () => {
    const replace = `targetId: trait.general\nop: OVERRIDE_OP_REPLACE\nreason: remastered\nentity:\n${indent(entityIn("remaster", "trait.general", "2026-04-01"))}\n`;
    const files = (op: string): Record<string, string> => ({
      ...sourceTree("core", R, [["2026-01-01"]], { core: true }),
      ...sourceTree("base", R, [["2026-01-01"]]),
      "base/2026-01-01/entities/trait/trait.general.yaml": entityIn(
        "base",
        "trait.general",
        "2026-01-01",
      ),
      ...sourceTree("remaster", R, [["2026-04-01"]], { revises: ["base"] }),
      "remaster/2026-04-01/overrides/trait.general.yaml": op,
      "../reserved-terms.yaml": "[]\n",
    });
    expect(errorsOf(files(replace))).toEqual([
      {
        path: "remaster/2026-04-01/overrides/trait.general.yaml",
        message:
          "override target `trait.general` is not defined in the releases `remaster` builds on as of release `remaster@2026-04-01`",
      },
    ]);
    expect(
      errorsOf(
        files(
          'targetId: trait.general\nop: OVERRIDE_OP_PATCH\nreason: remastered\nfieldMask: "name"\nentity:\n  id: trait.general\n  name: Glow\n',
        ),
      ),
    ).toEqual([
      {
        path: "remaster/2026-04-01/overrides/trait.general.yaml",
        message:
          "override target `trait.general` is not defined in the releases `remaster` builds on as of release `remaster@2026-04-01`",
      },
    ]);
    expect(
      errorsOf(
        files(
          "targetId: trait.general\nop: OVERRIDE_OP_REMOVE\nreason: remastered\n",
        ),
      ),
    ).toEqual([]);
  });

  it("a remaster doesn't build on the source it revises for references", () => {
    expect(
      errorsOf(
        tree("c", {
          ...book({ revises: ["c"] }),
          ...sourceTree("c", R, [["2026-01-01"]]),
        }),
      ).map((e) => e.message),
    ).toEqual([
      "references `trait.general`, which only releases outside those `b` builds on as of its release define",
    ]);
  });
});

describe("gear reference keys [DATA-011]", () => {
  const tree = (extra: string): Record<string, string> =>
    validTree({
      "demo/2026-01-01/entities/item/item.example.yaml":
        ENTITY("item.example", { body: "item: { level: 0 }" }) + extra,
    });
  const unknown = (id: string): string[] => [`references unknown id \`${id}\``];
  const modify = (items: unknown, change: unknown = { die: 8 }) =>
    `effects: ${JSON.stringify([eff({ modifyItem: { items, ...(change as object) } })])}\n`;

  it.each([
    ["groupIds", modify({ weapon: [{ groupIds: ["weapon-group.gone"] }] })],
    [
      "damageTypeIds",
      modify({ weapon: [{ damageTypeIds: ["damage-type.gone"] }] }),
    ],
    ["itemIds", modify({ itemIds: ["item.gone"] })],
    ["hasInstalledIds", modify({ hasInstalledIds: ["item.gone"] })],
  ])("[DATA-011] %s entries are entity ids", (key, extra) => {
    const id = /"((?:weapon-group|damage-type|item)\.gone)"/.exec(extra)![1]!;
    expect(extra).toContain(key);
    expect(messages(tree(extra))).toEqual(unknown(id));
  });
  it.each([
    ["baseItemId", { baseItemId: "item.gone" }],
    ["builtIn itemId", { builtIn: [{ id: "part", itemId: "item.gone" }] }],
  ])("[DATA-011] %s is an entity id", (_, fields) => {
    const files = validTree({
      "demo/2026-01-01/entities/item/item.example.yaml": ENTITY(
        "item.example",
        { body: `item: ${JSON.stringify({ level: 0, ...fields })}` },
      ),
    });
    expect(messages(files)).toEqual(unknown("item.gone"));
  });
  it("[DATA-011] an unknown GrantEntity.place.itemId is one error", () => {
    const grant = eff({
      grantEntity: { entityId: "item.example", place: { itemId: "item.gone" } },
    });
    expect(messages(tree(`effects: ${JSON.stringify([grant])}\n`))).toEqual(
      unknown("item.gone"),
    );
  });
  it("[DATA-011] unarmedAttackIds entries are entity ids", () => {
    const { refs, stray } = collectRefs({
      unarmedAttackIds: ["item.fist", "item.jaws"],
    });
    expect([...refs]).toEqual(["item.fist", "item.jaws"]);
    expect(stray).toEqual([]);
  });
  it("[DATA-011] ChoiceOption.trait is read by name, never by value", () => {
    const pick = eff({
      choiceSet: {
        id: "c",
        optionList: {
          options: [
            { id: "a", label: "A", trait: { name: "gone", value: "d4" } },
          ],
        },
      },
    });
    expect(messages(tree(`effects: ${JSON.stringify([pick])}\n`))).toEqual(
      unknown("trait.gone"),
    );
  });
  it("[DATA-011] occupantTraits, removeTraits and addTraits are trait names", () => {
    const { refs } = collectRefs({
      slots: [{ occupantTraits: [{ name: "a" }] }],
      modifyItem: { removeTraits: [{ name: "b" }], addTraits: [{ name: "c" }] },
    });
    expect([...refs].sort()).toEqual(["trait.a", "trait.b", "trait.c"]);
  });
});

describe("gear choice references [DATA-013]", () => {
  const options = (id: string, ...opts: unknown[]): Record<string, unknown> =>
    eff({ choiceSet: { id, optionList: { options: opts } } });
  const withTrait = { id: "a", label: "A", trait: { name: "agile" } };
  const plain = { id: "a", label: "A" };
  const config = (field: string): Record<string, unknown> =>
    eff({
      grantEntity: { entityId: "item.a", weaponConfig: { [field]: "c" } },
    });
  const missing = (what: string): string[] => [
    `${what} \`c\` names no ChoiceSet in this entity`,
  ];

  it.each([
    [
      "WeaponConfig damageTypeChoice",
      config("damageTypeChoice"),
      options("c", plain),
    ],
    ["WeaponConfig groupChoice", config("groupChoice"), options("c", plain)],
    [
      "WeaponConfig traitsChoice",
      config("traitsChoice"),
      options("c", withTrait),
    ],
    [
      "ModifyItem traitsChoice",
      eff({
        modifyItem: { items: { itemIds: ["item.a"] }, traitsChoice: "c" },
      }),
      options("c", plain, withTrait),
    ],
    [
      "WeaponMatch fromChoice",
      eff({ modifyItem: { items: { weapon: [{ fromChoice: "c" }] } } }),
      choice("c"),
    ],
    [
      "WeaponMatch fromChoice",
      eff({
        modifier: {
          selector: {
            target: "SELECTOR_TARGET_STRIKE_DAMAGE",
            weapon: { fromChoice: "c" },
          },
        },
      }),
      choice("c"),
    ],
    [
      "Term choiceId",
      term({ kind: "TERM_KIND_GEAR", choiceId: "c" }),
      choice("c"),
    ],
    [
      "REF_KIND_TRACKING choiceId",
      eff({
        modifier: {
          value: { ref: { kind: "REF_KIND_TRACKING", choiceId: "c" } },
        },
      }),
      eff({
        choiceSet: {
          id: "c",
          filter: { kind: "ENTITY_KIND_ITEM", owned: true },
        },
      }),
    ],
  ])("[DATA-013] %s must name a ChoiceSet in the entity", (what, ref, set) => {
    expect(local(ref)).toEqual(missing(what));
    expect(local(set, ref)).toEqual([]);
  });
  it("[DATA-013] a redundantGrant is checked like any GrantEntity", () => {
    const redundant = (extra: object): Record<string, unknown> =>
      eff({ grantProficiency: { redundantGrant: extra } });
    expect(local(redundant({ choiceId: "c" }))).toEqual(
      missing("GrantEntity choiceId"),
    );
    expect(
      local(redundant({ entityId: "feat.a", invested: true })),
    ).toHaveLength(1);
  });
  it("[DATA-013] a GEAR term or a TRACKING ref needs no choiceId", () => {
    expect(local(term({ kind: "TERM_KIND_GEAR" }))).toEqual([]);
    expect(
      local(
        eff({ modifier: { value: { ref: { kind: "REF_KIND_TRACKING" } } } }),
      ),
    ).toEqual([]);
  });
  it("[DATA-013] traitsChoice names an optionList with a trait", () => {
    const problem = [
      "WeaponConfig traitsChoice `c` names a ChoiceSet with no option that has a `trait`",
    ];
    expect(local(options("c", plain), config("traitsChoice"))).toEqual(problem);
    expect(local(choice("c"), config("traitsChoice"))).toEqual(problem);
  });
  it("[DATA-013] a TRACKING choiceId names a choice that can pick a weapon", () => {
    const ref = eff({
      modifier: {
        value: { ref: { kind: "REF_KIND_TRACKING", choiceId: "c" } },
      },
    });
    const filter = (f: unknown): Record<string, unknown> =>
      eff({ choiceSet: { id: "c", filter: f } });
    const problem = [
      "REF_KIND_TRACKING choiceId `c` names a ChoiceSet that cannot pick a weapon",
    ];
    expect(local(choice("c"), ref)).toEqual(problem);
    expect(local(options("c", plain), ref)).toEqual(problem);
    expect(local(filter({ kind: "ENTITY_KIND_FEAT" }), ref)).toEqual(problem);
    const ofItems = (match: object): string[] =>
      local(filter({ kind: "ENTITY_KIND_ITEM", item: match }), ref);
    expect(ofItems({ kinds: ["ITEM_KIND_OTHER"] })).toEqual(problem);
    expect(ofItems({ kinds: ["ITEM_KIND_WEAPON"] })).toEqual([]);
    expect(ofItems({ kinds: ["ITEM_KIND_SHIELD"] })).toEqual([]);
    expect(ofItems({ kinds: ["ITEM_KIND_OTHER", "ITEM_KIND_ARMOR"] })).toEqual(
      [],
    );
    expect(
      ofItems({ kinds: ["ITEM_KIND_AUGMENTATION"], weapon: [{}] }),
    ).toEqual([]);
    expect(local(filter({ owned: true }), ref)).toEqual([]);
    const ids = (...list: string[]): Record<string, unknown> =>
      eff({ choiceSet: { id: "c", explicit: { ids: list } } });
    expect(local(ids("feat.a", "item.a"), ref)).toEqual([]);
  });

  const item = (
    effects: unknown[],
    variants: unknown[][],
    extra: Record<string, unknown> = {},
  ): string[] =>
    entityLocalErrors({
      id: "item.x",
      effects,
      item: {
        variants: variants.map((v, i) => ({
          grade: i === 0 ? "ITEM_GRADE_TACTICAL" : "ITEM_GRADE_ADVANCED",
          ...(v.length > 0 && { effects: v }),
          ...(i === 0 && extra),
        })),
      },
    });
  const pickTerm = term({
    kind: "TERM_KIND_CHOICE_EQUALS",
    choiceId: "c",
    value: "feat.a",
  });
  it("[DATA-013] one choice id in two variants passes, twice in one fails", () => {
    expect(item([choice("c")], [[choice("c")], [choice("c")]])).toEqual([]);
    expect(item([], [[choice("c"), choice("c")], [choice("c")]])).toEqual([
      "duplicate ChoiceSet id `c` in variant ITEM_GRADE_TACTICAL",
    ]);
  });
  it("[DATA-013] effect and spellcasting ids are unique within one list", () => {
    const cast = eff({ id: "e", grantSpellcasting: { id: "s" } });
    expect(item([cast], [[cast], [cast]])).toEqual([]);
    expect(item([], [[eff({ id: "e" }), eff({ id: "e" })]])).toEqual([
      "duplicate effect id `e` in variant ITEM_GRADE_TACTICAL",
    ]);
  });
  it("[DATA-013] a variant's effects resolve in the variant's own list", () => {
    expect(item([], [[choice("c"), pickTerm]])).toEqual([]);
    expect(item([choice("c")], [[pickTerm], [choice("c")]])).toEqual([
      "Term choiceId `c` names no ChoiceSet in variant ITEM_GRADE_TACTICAL",
    ]);
    expect(item([pickTerm], [[choice("c")]])).toEqual([
      "Term choiceId `c` names no ChoiceSet in the item's own effects",
    ]);
  });
  it("[DATA-013] another field of a variant without effects resolves in the item's", () => {
    const slots = {
      slots: [{ id: "s", accepts: [{ weapon: [{ fromChoice: "c" }] }] }],
    };
    expect(item([choice("c")], [[]], slots)).toEqual([]);
    expect(item([choice("c")], [[choice("d")]], slots)).toEqual([
      "WeaponMatch fromChoice `c` names no ChoiceSet in variant ITEM_GRADE_TACTICAL",
    ]);
  });
  it("[DATA-013] a field of the item outside effects resolves in any list", () => {
    const entity = (id: string): string[] =>
      entityLocalErrors({
        id: "item.x",
        item: {
          upgradesApplyTo: [{ fromChoice: id }],
          variants: [{ grade: "ITEM_GRADE_TACTICAL", effects: [choice("c")] }],
        },
      });
    expect(entity("c")).toEqual([]);
    expect(entity("d")).toEqual([
      "WeaponMatch fromChoice `d` names no ChoiceSet in this entity",
    ]);
  });
  it("[DATA-013] a bad reference in a variant is one error", () => {
    const bad = { upgradesApplyTo: [{ fromChoice: "d" }] };
    expect(item([], [[]], bad)).toEqual([
      "WeaponMatch fromChoice `d` names no ChoiceSet in this entity",
    ]);
  });
  const toggle = (toggleId: string): Record<string, unknown> =>
    eff({ activation: "ACTIVATION_TOGGLED", toggleId });
  it("[DATA-013] a toggle id is unique within one list", () => {
    expect(local(toggle("glow"), toggle("glow"))).toEqual([
      "duplicate toggle id `glow`",
    ]);
    expect(item([], [[toggle("glow"), toggle("glow")]])).toEqual([
      "duplicate toggle id `glow` in variant ITEM_GRADE_TACTICAL",
    ]);
  });
  it("[DATA-013] one toggle id in two lists passes", () => {
    expect(
      item([toggle("glow")], [[toggle("glow")], [toggle("glow")]]),
    ).toEqual([]);
  });
  it("[DATA-013] a toggle resolves in its own effects list", () => {
    const toggle = eff({ activation: "ACTIVATION_TOGGLED", toggleId: "t" });
    const t = term({ kind: "TERM_KIND_TOGGLE_ACTIVE", value: "t" });
    expect(item([], [[toggle, t]])).toEqual([]);
    expect(item([toggle], [[t]])).toEqual([
      "TERM_KIND_TOGGLE_ACTIVE names toggle `t`, which no effect in variant ITEM_GRADE_TACTICAL declares",
    ]);
  });
});

describe("gear conventions in one entity [DATA-015]", () => {
  it.each([
    ["SELECTOR_TARGET_WEAPON_PROFICIENCY", "weapon"],
    ["SELECTOR_TARGET_ARMOR_PROFICIENCY", "armor"],
  ])("[DATA-015] on %s, `%s` stands in for the key", (target, field) => {
    const selector = (extra: Record<string, unknown>): string[] =>
      local(eff({ grantProficiency: { selector: { target, ...extra } } }));
    expect(selector({})).toEqual([
      `selector ${target} has key \`\`; expected a key (this target requires one)`,
    ]);
    expect(selector({ [field]: {} })).toEqual([]);
  });
  it.each([
    ["choiceId", "c"],
    ["deityDivineSkill", true],
  ])(
    "[DATA-015] a GrantProficiency with %s has a SKILL selector without a key",
    (field, value) => {
      const selector = { target: "SELECTOR_TARGET_SKILL" };
      const skill = eff({ grantProficiency: { selector, [field]: value } });
      expect(local(choice("c"), skill)).toEqual([]);
      const problem = [
        "selector SELECTOR_TARGET_SKILL has key ``; expected a key (this target requires one)",
      ];
      expect(local(eff({ grantProficiency: { selector } }))).toEqual(problem);
      expect(local(choice("c"), skill, sel("SELECTOR_TARGET_SKILL"))).toEqual(
        problem,
      );
      const other = (extra: object): string[] =>
        local(
          choice("c"),
          eff({
            grantProficiency: {
              selector: { ...selector, ...extra },
              [field]: value,
            },
          }),
        );
      expect(other({ key: "athletics" })).toEqual([
        "selector SELECTOR_TARGET_SKILL has key `athletics`; expected a `skill.<x>` entity id",
      ]);
      expect(other({ target: "SELECTOR_TARGET_SAVE" })).toEqual([
        "selector SELECTOR_TARGET_SAVE has key ``; expected a key (this target requires one)",
      ]);
    },
  );
  it("[DATA-015] a BULK_LIMIT selector takes a key", () => {
    expect(local(sel("SELECTOR_TARGET_BULK_LIMIT", "maximum"))).toEqual([]);
  });
  it("[DATA-015] `label` is set with modifyItem.area on a passive effect", () => {
    expect(
      local(eff({ label: "L", modifyItem: { items: {}, area: {} } })),
    ).toEqual([]);
    expect(local(eff({ label: "L", modifyItem: { items: {} } }))).toEqual([
      "`label` is set but activation is ACTIVATION_PASSIVE, not ACTIVATION_TOGGLED",
    ]);
  });

  const fields = {
    state: "ITEM_STATE_WORN",
    grade: "ITEM_GRADE_TACTICAL",
    invested: true,
  };
  it("[DATA-015] item fields on a grant of another kind are one error", () => {
    const grant = (entityId: string): Record<string, unknown> =>
      eff({ grantEntity: { entityId, ...fields } });
    expect(local(grant("item.a"))).toEqual([]);
    expect(local(grant("feat.a"))).toEqual([
      "GrantEntity of `feat.a` sets `state`, `grade`, `invested`, which apply only to an item",
    ]);
  });
  it.each([
    ["state", "ITEM_STATE_WORN"],
    ["grade", "ITEM_GRADE_TACTICAL"],
    ["invested", true],
    ["place", { body: true }],
    ["separate", true],
    ["implantExempt", true],
    ["charge", {}],
    ["weaponConfig", {}],
  ])("[DATA-015] `%s` applies only to a granted item", (field, value) => {
    const grant = (entityId: string): string[] =>
      local(eff({ grantEntity: { entityId, [field]: value } }));
    expect(grant("item.a")).toEqual([]);
    expect(grant("feat.a")).toEqual([
      `GrantEntity of \`feat.a\` sets \`${field}\`, which apply only to an item`,
    ]);
  });
  it("[DATA-015] item fields on a granted choice need a choice that can pick an item", () => {
    const grant = eff({ grantEntity: { choiceId: "c", ...fields } });
    const set = (extra: Record<string, unknown>): Record<string, unknown> =>
      eff({ choiceSet: { id: "c", ...extra } });
    const problem = [
      "GrantEntity of choice `c` sets `state`, `grade`, `invested`, which apply only to an item",
    ];
    expect(local(choice("c"), grant)).toEqual(problem);
    expect(
      local(set({ filter: { kind: "ENTITY_KIND_SPELL" } }), grant),
    ).toEqual(problem);
    expect(local(set({ filter: { kind: "ENTITY_KIND_ITEM" } }), grant)).toEqual(
      [],
    );
    expect(
      local(set({ explicit: { ids: ["feat.a", "item.a"] } }), grant),
    ).toEqual([]);
    expect(local(grant)).toEqual([
      "GrantEntity choiceId `c` names no ChoiceSet in this entity",
    ]);
  });
});

describe("items in slots on the final state [DATA-015]", () => {
  const dir = "demo/2026-01-01/entities";
  const finalOf = (entities: object): Map<string, Resolved> =>
    new Map(
      Object.entries(entities).map(([id, json]) => [
        id,
        { json: { id, ...json }, path: id, contributors: [] },
      ]),
    );
  /** The files of a later release that patches `mask` of `id`. */
  const patch = (
    id: string,
    mask: string,
    body: object,
    date = "2026-06-01",
  ): object => ({
    [`demo/${date}/release.yaml`]: RELEASE(date),
    [`demo/${date}/overrides/${id}.yaml`]: `targetId: ${id}\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity: ${JSON.stringify({ id, ...body })}\n`,
  });
  const item = (id: string, body: object, effects: unknown[] = []): object => ({
    [`${dir}/item/${id}.yaml`]:
      ENTITY(id, {
        body: `item: ${JSON.stringify({ level: 0, bulk: { kind: "BULK_KIND_LIGHT" }, ...body })}`,
      }) + (effects.length > 0 ? `effects: ${JSON.stringify(effects)}\n` : ""),
  });
  const feat = (...effects: unknown[]): object => ({
    [`${dir}/feat/feat.example.yaml`]: `${ENTITY("feat.example")}effects: ${JSON.stringify(effects)}\n`,
  });
  const errors = (...files: object[]): { path: string; message: string }[] => {
    const root = tempRoot(validTree(Object.assign({}, ...files)));
    return validateRoot(root).map((e) => ({
      path: e.path.slice(join(root, dir).length + 1),
      message: e.message,
    }));
  };
  const slot = (kind: string, extra: object = {}): object => ({
    id: "s",
    kind: `SLOT_KIND_${kind}`,
    ...extra,
  });
  const grant = (entityId: string, extra: object = {}): object =>
    eff({ grantEntity: { entityId, ...extra } });
  const host = (...slots: object[]): object => item("item.host", { slots });
  const part = (installsInto?: string[]): object =>
    item("item.part", installsInto ? { installsInto } : {});

  it("[DATA-015] a slot id twice in one list is one error", () => {
    const two = [slot("STORAGE"), slot("STORAGE")];
    const grade = (g: string, slots: object[]): object => ({
      grade: `ITEM_GRADE_${g}`,
      slots,
    });
    expect(errors(host(...two))).toHaveLength(1);
    expect(
      errors(item("item.host", { variants: [grade("TACTICAL", two)] })),
    ).toHaveLength(1);
    expect(
      errors(
        item("item.host", {
          variants: [
            grade("TACTICAL", [slot("STORAGE")]),
            grade("ADVANCED", [slot("STORAGE")]),
          ],
        }),
      ),
    ).toEqual([]);
  });

  const accepts = { accepts: [{ itemIds: ["item.part"] }] };
  /** The error for item.part in a slot of `kinds` that it doesn't list, on the file that claims it. */
  const misfit = (
    path: string,
    claim: string,
    where: string,
    kinds: string,
  ) => ({
    path,
    message: `${claim} \`item.part\` in a ${kinds} slot ${where}, but the item's \`installsInto\` does not list that kind`,
  });
  const FEAT = "feat/feat.example.yaml";
  const HOST = "item/item.host.yaml";
  const STONE = "SLOT_KIND_STONE";
  const put = (place: object): object => grant("item.part", { place });
  const inHost = put({ itemId: "item.host" });

  it("[DATA-015] an item a slot accepts by id lists the slot's kind in installsInto", () => {
    const problem = [misfit(HOST, "`accepts` takes", "of `item.host`", STONE)];
    expect(errors(host(slot("STONE", accepts)), part())).toEqual(problem);
    expect(errors(host(slot("STONE", accepts)), part([STONE]))).toEqual([]);
    const twice = { accepts: [...accepts.accepts, ...accepts.accepts] };
    expect(errors(host(slot("STONE", twice)), part())).toEqual(problem);
    const inVariant = item("item.host", {
      variants: [
        { grade: "ITEM_GRADE_TACTICAL", slots: [slot("STONE", accepts)] },
      ],
    });
    expect(errors(inVariant, part())).toEqual(problem);
  });
  it("[DATA-015] an item a granted slot accepts by id lists its kind", () => {
    const add = feat(
      eff({ grantSlot: { slot: slot("STONE", accepts), body: true } }),
    );
    expect(errors(add, part())).toEqual([
      misfit(FEAT, "`accepts` takes", "that `feat.example` grants", STONE),
    ]);
    expect(errors(add, part([STONE]))).toEqual([]);
  });
  it.each(["STORAGE", "WEAPON_MOUNT", "SHIELD_MOUNT"])(
    "[DATA-015] an item in a %s slot needs no installsInto",
    (kind) => {
      expect(errors(host(slot(kind, accepts)), part())).toEqual([]);
    },
  );
  it("[DATA-015] each entity that puts an item in a slot it doesn't fit has one error", () => {
    const place = put({ itemId: "item.host", slot: "s" });
    const placed = misfit(FEAT, "GrantPlace puts", "of `item.host`", STONE);
    const kit = { ...placed, path: "item/item.kit.yaml" };
    const files = [part(), feat(grant("item.host"), place)];
    expect(errors(host(slot("STONE")), ...files)).toEqual([placed]);
    expect(
      errors(host(slot("STONE")), ...files, item("item.kit", {}, [place])),
    ).toEqual(expect.arrayContaining([placed, kit]));
    expect(
      errors(host(slot("STONE")), ...files, item("item.kit", {}, [place])),
    ).toHaveLength(2);
    const both = errors(host(slot("STONE", accepts)), ...files);
    expect(both.map((e) => e.path).sort()).toEqual([FEAT, HOST]);
  });
  it("[DATA-015] a choice that offers an item twice has one error for its place", () => {
    const pick = eff({
      choiceSet: { id: "c", explicit: { ids: ["item.part", "item.part"] } },
    });
    const place = eff({
      grantEntity: { choiceId: "c", place: { itemId: "item.host", slot: "s" } },
    });
    const grants = finalOf({
      "item.host": { item: { slots: [slot("STONE")] } },
      "item.part": { item: {} },
      "feat.a": { effects: [grant("item.host"), pick, place] },
    });
    expect(itemSlotErrors(grants)).toEqual([
      misfit("feat.a", "GrantPlace puts", "of `item.host`", STONE),
    ]);
  });
  it("[DATA-015] a PATCH that leaves the claim alone isn't blamed", () => {
    const name = (id: string): object => patch(id, "name", { name: "Other" });
    const level = patch("item.part", "item.level", { item: { level: 1 } });
    const claims = [
      part(),
      host(slot("STONE", accepts)),
      feat(
        grant("item.host"),
        inHost,
        eff({ grantSlot: { slot: slot("STONE", accepts), body: true } }),
      ),
    ];
    for (const later of [level, name("item.host"), name("feat.example")])
      expect(
        errors(...claims, later)
          .map((e) => e.path)
          .sort(),
      ).toEqual([FEAT, FEAT, HOST]);
    const slots = patch("item.host", "item.slots", {
      item: { slots: [slot("STONE", accepts)] },
    });
    const root = tempRoot(
      validTree({ ...part(), ...host(slot("STONE")), ...slots }),
    );
    expect(validateRoot(root).map((e) => e.path)).toEqual([
      join(root, "demo/2026-06-01/overrides/item.host.yaml"),
    ]);
  });
  it("[DATA-015] a placed item with no slot named passes when one of the host's slots needs nothing", () => {
    expect(
      errors(
        host(slot("STONE"), { id: "bag", kind: "SLOT_KIND_STORAGE" }),
        part(),
        feat(
          grant("item.host"),
          grant("item.part", { place: { itemId: "item.host" } }),
        ),
      ),
    ).toEqual([]);
  });
  const weapon = {
    hands: 1,
    weapon: {
      category: "WEAPON_CATEGORY_SIMPLE",
      upgradeSlots: 1,
    },
  };
  const armor = {
    armor: { category: "ARMOR_CATEGORY_LIGHT", upgradeSlots: 1 },
  };
  const grants = feat(grant("item.host"), inHost);
  it.each([
    ["weapon", weapon],
    ["armor", armor],
    ["variant", { variants: [{ grade: "ITEM_GRADE_TACTICAL", ...armor }] }],
  ])(
    "[DATA-015] an item placed in the upgrade slots of a host (%s) lists UPGRADE or CHARM",
    (_, body) => {
      const files = [item("item.host", body), grants];
      expect(errors(...files, part())).toEqual([
        misfit(
          FEAT,
          "GrantPlace puts",
          "of `item.host`",
          "SLOT_KIND_UPGRADE or SLOT_KIND_CHARM",
        ),
      ]);
      expect(errors(...files, part(["SLOT_KIND_UPGRADE"]))).toEqual([]);
      expect(errors(...files, part(["SLOT_KIND_CHARM"]))).toEqual([]);
    },
  );
  it("[DATA-015] every item host has a CHARM slot that no data lists", () => {
    const charm = part(["SLOT_KIND_CHARM"]);
    expect(errors(host(slot("STONE")), charm, grants)).toEqual([]);
    expect(errors(host(), charm, grants)).toEqual([]);
    expect(errors(host(), part([STONE]), grants)).toEqual([
      misfit(FEAT, "GrantPlace puts", "of `item.host`", "SLOT_KIND_CHARM"),
    ]);
    const two = host(slot("STONE"), { id: "t", kind: STONE });
    expect(errors(two, part(), grants)).toEqual([
      misfit(
        FEAT,
        "GrantPlace puts",
        "of `item.host`",
        "SLOT_KIND_STONE or SLOT_KIND_CHARM",
      ),
    ]);
    const noUpgrades = item("item.host", {
      hands: 1,
      weapon: { category: "WEAPON_CATEGORY_SIMPLE" },
    });
    expect(errors(noUpgrades, part(["SLOT_KIND_UPGRADE"]), grants)).toEqual([
      misfit(FEAT, "GrantPlace puts", "of `item.host`", "SLOT_KIND_CHARM"),
    ]);
    // A named slot is that slot alone.
    const named = put({ itemId: "item.host", slot: "s" });
    expect(
      errors(host(slot("STONE")), charm, feat(grant("item.host"), named)),
    ).toHaveLength(1);
  });
  it("[DATA-015] an item placed on the body needs no slot, and in a body slot lists its kind", () => {
    const add = eff({ grantSlot: { slot: slot("STONE"), body: true } });
    expect(errors(part(), feat(put({ body: true })))).toEqual([]);
    expect(errors(part(), feat(add, put({ body: true })))).toEqual([]);
    const inSlot = feat(add, put({ body: true, slot: "s" }));
    expect(errors(part(), inSlot)).toEqual([
      misfit(FEAT, "GrantPlace puts", "of the body", STONE),
    ]);
    expect(errors(part([STONE]), inSlot)).toEqual([]);
  });

  it("[DATA-015] GrantPlace.itemId names a granted item", () => {
    const place = grant("item.part", { place: { itemId: "item.host" } });
    const files = [host(slot("STORAGE")), part()];
    expect(errors(...files, feat(place))).toEqual([
      {
        path: "feat/feat.example.yaml",
        message:
          "GrantPlace itemId `item.host` names no item that an entity grants the character",
      },
    ]);
    expect(
      errors(...files, item("item.kit", {}, [grant("item.host")]), feat(place)),
    ).toEqual([]);
    const pick = eff({
      choiceSet: { id: "c", explicit: { ids: ["item.host"] } },
    });
    expect(
      errors(
        ...files,
        feat(pick, eff({ grantEntity: { choiceId: "c" } }), place),
      ),
    ).toEqual([]);
  });
  it("[DATA-015] a host that a filter of the same entity may grant isn't reported", () => {
    const pick = eff({
      choiceSet: { id: "c", filter: { kind: "ENTITY_KIND_ITEM" } },
    });
    const place = grant("item.part", { place: { itemId: "item.host" } });
    const files = [host(slot("STORAGE")), part()];
    expect(
      errors(
        ...files,
        feat(pick, eff({ grantEntity: { choiceId: "c" } }), place),
      ),
    ).toEqual([]);
    expect(errors(...files, feat(pick, place))).toHaveLength(1);
    const choose = (set: object): object =>
      feat(
        eff({ choiceSet: { id: "c", ...set } }),
        eff({ grantEntity: { choiceId: "c" } }),
        place,
      );
    for (const set of [
      { filter: { kind: "ENTITY_KIND_FEAT" } },
      { explicit: { ids: ["item.part"] } },
    ])
      expect(errors(...files, choose(set))).toHaveLength(1);
  });
  it("[DATA-015] a placed choice that also offers another kind of entity checks only its items", () => {
    const pick = eff({
      choiceSet: { id: "c", explicit: { ids: ["item.part", "feat.other"] } },
    });
    const place = eff({
      grantEntity: { choiceId: "c", place: { itemId: "item.host" } },
    });
    const other = { [`${dir}/feat/feat.other.yaml`]: ENTITY("feat.other") };
    const files = [other, host(slot("STONE"))];
    expect(
      errors(...files, part([STONE]), feat(grant("item.host"), pick, place)),
    ).toEqual([]);
  });
  it("[DATA-015] grants and slots of skipped releases count, and tainted entities aren't reported", () => {
    const entity = (id: string, json: object): [string, Resolved] => [
      id,
      { json: { id, ...json }, path: id, contributors: [] },
    ];
    const bay = { id: "bay", kind: "SLOT_KIND_STORAGE" };
    const final = new Map([
      entity("item.host", { item: {} }),
      entity("item.part", { item: {} }),
      entity("feat.a", {
        effects: [
          grant("item.part", { place: { itemId: "item.host", slot: "bay" } }),
        ],
      }),
    ]);
    const skipped = {
      effects: [
        grant("item.host"),
        { grantSlot: { slot: bay, items: { itemIds: ["item.host"] } } },
      ],
    };
    expect(itemSlotErrors(final)).toHaveLength(1);
    expect(itemSlotErrors(final, new Set(), [skipped])).toEqual([]);
    expect(itemSlotErrors(final, new Set(["feat.a"]))).toEqual([]);
    expect(itemSlotErrors(final, new Set(["item.host"]))).toEqual([]);
  });
  it("[DATA-002] [DATA-015] hands and grenades of tainted entities aren't reported", () => {
    const weapon = { category: "WEAPON_CATEGORY_MARTIAL" };
    const entity = (id: string, item: object): [string, Resolved] => [
      id,
      { json: { id, item }, path: id, contributors: [] },
    ];
    const final = new Map([
      entity("item.gun", { weapon }),
      entity("item.bomb", {
        hands: 1,
        weapon: { ...weapon, groupId: "weapon-group.grenade" },
      }),
    ]);
    const paths = (...tainted: string[]): string[] =>
      itemSlotErrors(final, new Set(tainted)).map((e) => e.path);
    expect(paths()).toEqual(["item.gun", "item.bomb"]);
    expect(paths("item.gun")).toEqual(["item.bomb"]);
    expect(paths("item.bomb")).toEqual(["item.gun"]);
  });
  it("[DATA-015] GrantPlace.slot names a slot of the host or a granted one", () => {
    const place = (p: object): object => grant("item.part", { place: p });
    const files = [host(slot("STORAGE")), part()];
    const inBay = place({ itemId: "item.host", slot: "bay" });
    expect(errors(...files, feat(grant("item.host"), inBay))).toEqual([
      {
        path: "feat/feat.example.yaml",
        message: "GrantPlace slot `bay` names no slot of `item.host`",
      },
    ]);
    const bay = { id: "bay", kind: "SLOT_KIND_STORAGE" };
    const add = (target: object): object =>
      eff({ grantSlot: { slot: bay, ...target } });
    expect(
      errors(
        ...files,
        feat(
          add({ items: { itemIds: ["item.host"] } }),
          grant("item.host"),
          inBay,
        ),
      ),
    ).toEqual([]);
    const inBody = place({ body: true, slot: "bay" });
    expect(errors(...files, feat(inBody))).toEqual([
      {
        path: "feat/feat.example.yaml",
        message: "GrantPlace slot `bay` names no slot of the body",
      },
    ]);
    expect(errors(...files, feat(add({ body: true }), inBody))).toEqual([]);
  });

  it("[DATA-015] GrantPlace.itemId names an item, not another entity", () => {
    const toFeat = put({ itemId: "feat.other" });
    const other = {
      [`${dir}/feat/feat.other.yaml`]: ENTITY("feat.other"),
    };
    expect(
      errors(part(), other, feat(grant("feat.other"), toFeat)).map(
        (e) => e.message,
      ),
    ).toEqual([
      "GrantPlace itemId `feat.other` names no item that an entity grants the character",
    ]);
  });
  it("[DATA-015] a variant's slots and the grants in its effects count", () => {
    const variant = (extra: object): object => ({
      variants: [{ grade: "ITEM_GRADE_TACTICAL", ...extra }],
    });
    const bay = put({ itemId: "item.host", slot: "s" });
    const inVariant = item("item.host", variant({ slots: [slot("STORAGE")] }));
    expect(errors(inVariant, part(), feat(grant("item.host"), bay))).toEqual(
      [],
    );
    const kit = (...effects: object[]): object =>
      item("item.kit", variant({ effects }));
    expect(
      errors(host(slot("STORAGE")), part(), kit(grant("item.host")), feat(bay)),
    ).toEqual([]);
    const add = eff({
      grantSlot: { slot: slot("STORAGE"), items: { itemIds: ["item.host"] } },
    });
    expect(
      errors(host(), part(), kit(add), feat(grant("item.host"), bay)),
    ).toEqual([]);
    expect(errors(host(), part(), kit(grant("item.host"), bay))).toEqual([
      {
        path: "item/item.kit.yaml",
        message: "GrantPlace slot `s` names no slot of `item.host`",
      },
    ]);
  });
  const shield = { hands: 1, shield: { acBonus: 2, hardness: 3, hp: 12 } };
  it("[DATA-015] a GrantSlot adds no UPGRADE slot to a shield", () => {
    const add = (target: object, kind = "UPGRADE"): object =>
      feat(eff({ grantSlot: { slot: slot(kind), ...target } }));
    const byId = { items: { itemIds: ["item.host"] } };
    const problem = [
      {
        path: "feat/feat.example.yaml",
        message:
          "GrantSlot adds a SLOT_KIND_UPGRADE slot to a shield, which takes no upgrades",
      },
    ];
    expect(errors(item("item.host", shield), add(byId))).toEqual(problem);
    expect(
      errors(
        item("item.host", {
          hands: 1,
          variants: [{ grade: "ITEM_GRADE_TACTICAL", shield: shield.shield }],
        }),
        add(byId),
      ),
    ).toEqual(problem);
    expect(errors(add({ items: { kinds: ["ITEM_KIND_SHIELD"] } }))).toEqual(
      problem,
    );
    expect(errors(item("item.host", shield), add(byId, "STORAGE"))).toEqual([]);
    expect(errors(part(), add({ items: { itemIds: ["item.part"] } }))).toEqual(
      [],
    );
    const both = { itemIds: ["item.part"], kinds: ["ITEM_KIND_SHIELD"] };
    expect(errors(part(), add({ items: both }))).toEqual([]);
    expect(errors(add({ wornArmor: true }))).toEqual([]);
  });
  it.each<[string, object, object, boolean]>([
    ["a shield, ARMOR", shield, { kinds: ["ARMOR"] }, false],
    ["a shield, WEAPON", shield, { kinds: ["WEAPON"] }, false],
    ["a shield, SHIELD", shield, { kinds: ["SHIELD"] }, true],
    ["a shield, no kinds", shield, {}, true],
    [
      "a shield with weapon statistics, WEAPON",
      { ...shield, weapon: { category: "WEAPON_CATEGORY_MARTIAL" } },
      { kinds: ["WEAPON"] },
      true,
    ],
  ])(
    "[DATA-015] an UPGRADE slot granted by id reaches a shield its kinds allow: %s",
    (_, body, match, reaches) => {
      const { kinds } = match as { kinds?: string[] };
      const items = {
        itemIds: ["item.host"],
        ...(kinds ? { kinds: kinds.map((k) => `ITEM_KIND_${k}`) } : {}),
      };
      const add = feat(eff({ grantSlot: { slot: slot("UPGRADE"), items } }));
      expect(errors(item("item.host", body), add)).toHaveLength(
        reaches ? 1 : 0,
      );
    },
  );
  it.each<[string, object]>([
    ["weapon", { weapon: { categories: ["WEAPON_CATEGORY_SIMPLE"] } }],
    ["armor", { armor: { categories: ["ARMOR_CATEGORY_LIGHT"] } }],
    ["traits", { traits: { values: ["tech"] } }],
    ["kinds of weapon", { kinds: ["ITEM_KIND_WEAPON"] }],
  ])(
    "[DATA-015] an UPGRADE slot granted by %s, naming no item, passes beside a shield",
    (_, items) => {
      const effects = [eff({ grantSlot: { slot: slot("UPGRADE"), items } })];
      const entities = {
        "item.host": { item: shield },
        "feat.a": { effects },
      };
      expect(itemSlotErrors(finalOf(entities))).toEqual([]);
    },
  );

  const gun = { hands: 1, weapon: { category: "WEAPON_CATEGORY_SIMPLE" } };
  const suit = { armor: { category: "ARMOR_CATEGORY_LIGHT" } };
  const only = (kind: string): object => ({
    items: { kinds: [`ITEM_KIND_${kind}`] },
  });
  it.each<[string, object, object, boolean]>([
    ["wornArmor, armor", { wornArmor: true }, suit, true],
    [
      "wornArmor, a variant with armor statistics",
      { wornArmor: true },
      { variants: [{ grade: "ITEM_GRADE_TACTICAL", ...suit }] },
      true,
    ],
    ["wornArmor, a weapon", { wornArmor: true }, gun, false],
    ["body, an item", { body: true }, suit, false],
    ["all items", { items: {} }, {}, true],
    ["items of other ids", { items: { itemIds: ["item.part"] } }, {}, false],
    ["items of its id", { items: { itemIds: ["item.host"] } }, {}, true],
    [
      "items of its base's id",
      { items: { itemIds: ["item.part"] } },
      { baseItemId: "item.part" },
      true,
    ],
    ["ARMOR, armor", only("ARMOR"), suit, true],
    ["ARMOR, a weapon", only("ARMOR"), gun, false],
    ["WEAPON, a weapon", only("WEAPON"), gun, true],
    ["SHIELD, a shield", only("SHIELD"), shield, true],
    ["SHIELD, a weapon", only("SHIELD"), gun, false],
    ["AUGMENTATION, one", only("AUGMENTATION"), { augmentation: true }, true],
    ["AUGMENTATION, a weapon", only("AUGMENTATION"), gun, false],
    ["UPGRADE, one", only("UPGRADE"), { installsInto: [STONE] }, true],
    [
      "UPGRADE, a stowable item",
      only("UPGRADE"),
      { installsInto: ["SLOT_KIND_STORAGE"] },
      false,
    ],
    [
      "CONTAINER, one",
      only("CONTAINER"),
      { slots: [{ id: "own", kind: "SLOT_KIND_STORAGE" }] },
      true,
    ],
    [
      "CONTAINER, an item with another slot",
      only("CONTAINER"),
      { slots: [{ id: "own", kind: STONE }] },
      false,
    ],
    [
      "WEAPON or ARMOR, a weapon",
      { items: { kinds: ["ITEM_KIND_WEAPON", "ITEM_KIND_ARMOR"] } },
      gun,
      true,
    ],
    ["CONTAINER, a weapon", only("CONTAINER"), gun, false],
    ["OTHER, another item", only("OTHER"), {}, true],
    ["OTHER, a weapon", only("OTHER"), gun, false],
    [
      "WEAPON, a variant with weapon statistics",
      only("WEAPON"),
      {
        hands: 1,
        variants: [{ grade: "ITEM_GRADE_TACTICAL", weapon: gun.weapon }],
      },
      true,
    ],
    [
      "other match members",
      { items: { grades: ["ITEM_GRADE_TACTICAL"] } },
      gun,
      true,
    ],
  ])("[DATA-015] a granted slot for %s: %#", (_, target, body, counts) => {
    const add = eff({ grantSlot: { slot: slot("STORAGE"), ...target } });
    const place = put({ itemId: "item.host", slot: "s" });
    expect(
      errors(
        item("item.host", body),
        part(),
        feat(add, grant("item.host"), place),
      ).map((e) => e.message),
    ).toEqual(
      counts ? [] : ["GrantPlace slot `s` names no slot of `item.host`"],
    );
  });
  it("[DATA-015] a slot granted to an item isn't one of the body's", () => {
    const add = eff({ grantSlot: { slot: slot("STORAGE"), items: {} } });
    expect(
      errors(part(), feat(add, put({ body: true, slot: "s" }))),
    ).toHaveLength(1);
  });

  describe("statistics", () => {
    const stats = (category: string): object => ({
      weapon: { category: `WEAPON_CATEGORY_${category}` },
    });
    const martial = stats("MARTIAL");
    const unarmed = stats("UNARMED");
    const guard = { shield: { acBonus: 2, hardness: 3, hp: 12 } };
    const tactical = (extra: object): object => ({
      variants: [{ grade: "ITEM_GRADE_TACTICAL", ...extra }],
    });
    const later = (mask: string, body: object, date?: string): object =>
      patch("item.host", mask, body, date);
    const override = (date: string): string =>
      `demo/${date}/overrides/item.host.yaml`;
    /** The files with an error, each of which must be one of the statistics errors. */
    const paths = (...files: object[]): string[] => {
      const root = tempRoot(validTree(Object.assign({}, ...files)));
      return validateRoot(root).map((e) => {
        expect([unset, zero, traitless]).toContain(e.message);
        return e.path.slice(root.length + 1);
      });
    };
    const DEFINE = `${dir}/item/item.host.yaml`;
    const unset =
      "`item.host` is a weapon or a shield but doesn't set `hands` (0 when it needs no hand)";
    const zero =
      "`item.host` is an unarmed attack with `hands: 0`; leave `hands` unset, or set the hands it needs";
    const traitless =
      "`item.host` is in `weapon-group.grenade` but lacks the `grenade` trait, by which launchers find what they fire";

    it.each<[string, object, string | undefined]>([
      ["a weapon, 0", { hands: 0, ...martial }, undefined],
      ["a weapon, 1", { hands: 1, ...martial }, undefined],
      ["a weapon, 2", { hands: 2, ...martial }, undefined],
      ["a weapon, unset", martial, unset],
      ["a shield, 0", { hands: 0, ...guard }, undefined],
      ["a shield, 1", { hands: 1, ...guard }, undefined],
      ["a shield, 2", { hands: 2, ...guard }, undefined],
      ["a shield, unset", guard, unset],
      ["a shield with weapon statistics", { ...guard, ...martial }, unset],
      [
        "a shield with unarmed weapon statistics, 0",
        { hands: 0, ...guard, ...unarmed },
        undefined,
      ],
      ["an unarmed attack, unset", unarmed, undefined],
      ["an unarmed attack, 1", { hands: 1, ...unarmed }, undefined],
      ["an unarmed attack, 0", { hands: 0, ...unarmed }, zero],
      ["another item, unset", {}, undefined],
      ["another item, 0", { hands: 0 }, undefined],
      ["a weapon variant, unset", tactical(martial), unset],
      ["a weapon variant, 0", { hands: 0, ...tactical(martial) }, undefined],
      ["a shield variant, unset", tactical(guard), unset],
      ["an unarmed variant, 0", { hands: 0, ...tactical(unarmed) }, zero],
      ["a weapon and its variant", { ...martial, ...tactical(martial) }, unset],
    ])("[DATA-002] hands of %s", (_, body, message) => {
      expect(errors(item("item.host", body))).toEqual(
        message === undefined ? [] : [{ path: HOST, message }],
      );
    });
    it("[DATA-002] a hands error is on the latest file that sets the statistics or the 0", () => {
      const name = later("name", { name: "Other" });
      const [june, july] = ["2026-06-01", "2026-07-01"];
      const rename = later("name", { name: "Other" }, july);
      expect(paths(item("item.host", martial), name)).toEqual([DEFINE]);
      const reload = later("item.weapon.reload", {
        item: { weapon: { category: "WEAPON_CATEGORY_MARTIAL", reload: 1 } },
      });
      expect(paths(item("item.host", martial), reload)).toEqual([DEFINE]);
      const toWeapon = later("item.weapon", { item: martial });
      expect(paths(item("item.host", {}), toWeapon, rename)).toEqual([
        override(june),
      ]);
      const cleared = later("item.hands", { item: {} });
      expect(
        paths(item("item.host", { hands: 1, ...martial }), cleared),
      ).toEqual([override(june)]);
      const none = later("item.hands", { item: { hands: 0 } });
      expect(paths(item("item.host", martial), none)).toEqual([]);
      expect(paths(item("item.host", unarmed), none, rename)).toEqual([
        override(june),
      ]);
    });
    it("[DATA-002] a hands error is on the file that clears `hands` or makes a 0 wrong, not a later rename", () => {
      const june = override("2026-06-01");
      const rename = later("name", { name: "Other" }, "2026-07-01");
      const cleared = later("item.hands", { item: {} });
      expect(
        paths(item("item.host", { hands: 1, ...martial }), cleared, rename),
      ).toEqual([june]);
      const zeroHands = item("item.host", { hands: 0, ...martial });
      const toUnarmed = later("item.weapon", { item: unarmed });
      expect(paths(zeroHands, toUnarmed)).toEqual([june]);
      expect(paths(zeroHands, toUnarmed, rename)).toEqual([june]);
      const unshielded = later("item.shield", { item: {} });
      expect(
        paths(
          item("item.host", { hands: 0, ...guard, ...unarmed }),
          unshielded,
          rename,
        ),
      ).toEqual([june]);
    });
    it.each<[string, string, object]>([
      ["category", "item.weapon.category", martial],
      ["shield", "item.shield", guard],
    ])(
      "[DATA-002] an unset `hands` is on a later file that sets the %s again without it",
      (_, mask, body) => {
        expect(
          paths(item("item.host", body), later(mask, { item: body })),
        ).toEqual([override("2026-06-01")]);
      },
    );
    it("[DATA-002] a wrong 0 is on the latest file that sets the 0, not one that sets the unarmed category again", () => {
      const punch = item("item.host", { hands: 0, ...unarmed });
      const again = later("item.hands", { item: { hands: 0 } });
      expect(paths(punch, again)).toEqual([override("2026-06-01")]);
      const category = later("item.weapon", { item: unarmed });
      expect(paths(punch, category)).toEqual([DEFINE]);
    });

    const grenade = {
      hands: 1,
      weapon: {
        category: "WEAPON_CATEGORY_MARTIAL",
        groupId: "weapon-group.grenade",
      },
    };
    const GROUP = {
      [`${dir}/trait/trait.grenade.yaml`]: ENTITY("trait.grenade"),
      [`${dir}/weapon-group/weapon-group.grenade.yaml`]: ENTITY(
        "weapon-group.grenade",
        { body: "weaponGroup: {}" },
      ),
    };
    /** item.host with entity traits. */
    const withTraits = (body: object, ...names: string[]): object => {
      const [[path, text]] = Object.entries(item("item.host", body)) as [
        [string, string],
      ];
      const traits = JSON.stringify(names.map((n) => ({ name: n })));
      return { ...GROUP, [path]: `${text}traits: ${traits}\n` };
    };
    it.each<[string, object, string[], boolean]>([
      ["with the trait", grenade, ["grenade"], true],
      ["with another trait", grenade, ["general"], false],
      ["with no trait", grenade, [], false],
      ["launcher with no group", { hands: 2, ...martial }, ["general"], true],
      [
        "variant that drops the trait",
        { ...grenade, ...tactical({ traits: [{ name: "general" }] }) },
        ["grenade"],
        false,
      ],
      [
        "variant that keeps the trait",
        { ...grenade, ...tactical({ level: 2 }) },
        ["grenade"],
        true,
      ],
      [
        "variant alone in the group",
        { hands: 1, ...martial, ...tactical({ weapon: grenade.weapon }) },
        ["general"],
        false,
      ],
    ])("[DATA-015] a grenade %s", (_, body, names, passes) => {
      expect(errors(withTraits(body, ...names))).toEqual(
        passes ? [] : [{ path: HOST, message: traitless }],
      );
    });
    it("[DATA-015] a grenade error is on the latest file that sets the group or the traits", () => {
      const rename = later("name", { name: "Other" }, "2026-07-01");
      expect(paths(withTraits(grenade, "general"), rename)).toEqual([DEFINE]);
      const traits = later("traits", { traits: [{ name: "general" }] });
      expect(paths(withTraits(grenade, "grenade"), traits, rename)).toEqual([
        override("2026-06-01"),
      ]);
      const cleared = later("traits", {});
      expect(paths(withTraits(grenade, "grenade"), cleared)).toEqual([
        override("2026-06-01"),
      ]);
      const group = later("item.weapon.groupId", {
        item: { weapon: grenade.weapon },
      });
      expect(
        paths(withTraits({ hands: 1, ...martial }, "general"), group),
      ).toEqual([override("2026-06-01")]);
    });
    const general = { traits: [{ name: "general" }] };
    it.each<[string, object, string, string, object]>([
      [
        "group",
        grenade,
        "general",
        "item.weapon.groupId",
        { item: { weapon: grenade.weapon } },
      ],
      ["traits", grenade, "general", "traits", general],
      [
        "traits of a variant",
        { ...grenade, ...tactical(general) },
        "grenade",
        "item.variants",
        { item: tactical(general) },
      ],
    ])(
      "[DATA-015] a grenade error is on a later file that sets the %s again",
      (_, body, trait, mask, partial) => {
        expect(paths(withTraits(body, trait), later(mask, partial))).toEqual([
          override("2026-06-01"),
        ]);
      },
    );
    it("[DATA-015] a grenade error is on the file that clears the traits, not a later rename", () => {
      const rename = later("name", { name: "Other" }, "2026-07-01");
      expect(
        paths(withTraits(grenade, "grenade"), later("traits", {}), rename),
      ).toEqual([override("2026-06-01")]);
    });
  });

  describe("a skipped release", () => {
    const broken = {
      "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
      "demo/2026-02-01/entities/trait/trait.broken.yaml": "id: trait.broken\n",
    };
    const bay = put({ itemId: "item.host", slot: "s" });
    const files = [host(), part(), feat(bay)];
    const claims = [
      grant("item.host"),
      eff({ grantSlot: { slot: slot("STORAGE"), items: {} } }),
    ];
    const slotProblems = (...list: object[]): string[] =>
      errors(...list, broken)
        .map((e) => e.message)
        .filter((m) => m.includes("GrantPlace"));
    it("[DATA-015] has grants and slots that count", () => {
      expect(slotProblems(...files)).toHaveLength(1);
      const entity = ENTITY("feat.late", { date: "2026-02-01" });
      const effects = `effects: ${JSON.stringify(claims)}\n`;
      expect(
        slotProblems(...files, {
          "demo/2026-02-01/entities/feat/feat.late.yaml": entity + effects,
        }),
      ).toEqual([]);
      expect(
        slotProblems(...files, {
          [`${dir}/feat/feat.late.yaml`]: ENTITY("feat.late"),
          "demo/2026-02-01/overrides/feat.late.yaml": `targetId: feat.late\nop: OVERRIDE_OP_REPLACE\nreason: errata\nentity:\n${indent(entity + effects)}\n`,
        }),
      ).toEqual([]);
    });
    it("[DATA-015] has entities that aren't reported", () => {
      expect(
        slotProblems(...files, {
          "demo/2026-02-01/overrides/feat.example.yaml":
            "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: name\nentity: { id: feat.example, name: Other }\n",
        }),
      ).toEqual([]);
    });
  });

  it("[DATA-013] a built-in part's preset names a ChoiceSet of that part", () => {
    const kit = (choiceId: string): object =>
      item("item.host", {
        builtIn: [
          {
            id: "p",
            itemId: "item.part",
            presets: [
              { choiceId, picks: { picks: [{ entityId: "feat.example" }] } },
            ],
          },
        ],
      });
    const chooser = item("item.part", {}, [
      eff({ choiceSet: { id: "c", explicit: { ids: ["feat.example"] } } }),
    ]);
    expect(errors(kit("c"), chooser)).toEqual([]);
    const inVariant = item("item.part", {
      variants: [
        {
          grade: "ITEM_GRADE_TACTICAL",
          effects: [
            eff({
              choiceSet: { id: "c", explicit: { ids: ["feat.example"] } },
            }),
          ],
        },
      ],
    });
    expect(errors(kit("c"), inVariant)).toEqual([]);
    expect(errors(kit("d"), chooser)).toEqual([
      {
        path: "item/item.host.yaml",
        message:
          "ChoicePreset choiceId `d` names no ChoiceSet of the built-in item `item.part`",
      },
    ]);
  });
});

describe("spell references [DATA-041]", () => {
  const at = (effects: unknown[]): Json => ({ id: "feat.b", effects });
  const res = (...entities: unknown[][]): Map<string, Resolved> =>
    new Map(
      entities.map((effects, i) => [
        `feat.e${i}`,
        {
          json: { id: `feat.e${i}`, effects },
          path: `/p/e${i}.yaml`,
          contributors: [],
        },
      ]),
    );
  const grant = eff({ grantSpellcasting: { id: "s" } });
  const spells = (entryId: string): Record<string, unknown> =>
    eff({ grantSpells: { entry: { entryId }, deitySpells: true } });
  const match = (...entryIds: string[]): Record<string, unknown> =>
    eff({ modifySpellcasting: { match: { entryIds } } });
  const noEntry = (id: string): string =>
    `spellcasting entry id \`${id}\` names no GrantSpellcasting id`;

  it("an entryId and each of entryIds name a granted id", () => {
    expect(
      spellEntryErrors(res([grant], [spells("s"), match("s", "t")])),
    ).toEqual([{ path: "/p/e1.yaml", message: noEntry("t") }]);
    expect(spellEntryErrors(res([spells("nope")]))).toEqual([
      { path: "/p/e0.yaml", message: noEntry("nope") },
    ]);
  });

  it("an entry reference in a filter is checked, and classEntry is accepted", () => {
    const filter = (ref: unknown): Record<string, unknown> =>
      eff({ choiceSet: { id: "c", filter: { spell: { traditionOf: ref } } } });
    expect(spellEntryErrors(res([filter({ classEntry: true })]))).toEqual([]);
    expect(spellEntryErrors(res([filter({ entryId: "t" })]))).toEqual([
      { path: "/p/e0.yaml", message: noEntry("t") },
    ]);
  });

  it("a tolerated id and a tainted entity are not reported", () => {
    const f = res([spells("s"), match("t")]);
    expect(spellEntryErrors(f, new Set(["feat.e0"]))).toEqual([]);
    expect(spellEntryErrors(f, new Set(), new Set(["s", "t"]))).toEqual([]);
  });

  it("an error is on the latest contributor that holds the id", () => {
    const holding = at([spells("s")]);
    const later: Json = { id: "feat.b", name: "Renamed" };
    const final = new Map<string, Resolved>([
      [
        "feat.b",
        {
          json: { ...holding, name: "Renamed" },
          path: "/p/later.yaml",
          contributors: [
            written("/p/holding.yaml", holding),
            written("/p/later.yaml", later),
          ],
        },
      ],
    ]);
    expect(spellEntryErrors(final).map((e) => e.path)).toEqual([
      "/p/holding.yaml",
    ]);
  });

  it("entryId and entryIds name no entity", () => {
    expect(collectRefs(at([spells("s"), match("s")])).stray).toEqual([]);
  });

  it("choiceIds, replacesChoice and traditionChoice name a ChoiceSet of the entity", () => {
    const set = eff({
      choiceSet: { id: "c", optionList: { options: [{ id: "a" }] } },
    });
    const users = (cid: string): Record<string, unknown>[] => [
      eff({ grantSpells: { choiceIds: [cid] } }),
      eff({ grantSpells: { replacesChoice: cid } }),
      eff({ grantSpellcasting: { id: "s", traditionChoice: cid } }),
      eff({ modifySpellcasting: { traditionChoice: cid } }),
      eff({
        choiceSet: {
          id: "f",
          filter: { anyOf: [{ spell: { traditionChoice: cid } }] },
        },
      }),
    ];
    expect(entityLocalErrors(at([set, ...users("c")]))).toEqual([]);
    expect(entityLocalErrors(at([set, ...users("d")]))).toEqual(
      [
        "GrantSpells choiceIds entry",
        "GrantSpells replacesChoice",
        "GrantSpellcasting traditionChoice",
        "ModifySpellcasting traditionChoice",
        "SpellFilter traditionChoice",
      ].map((what) => `${what} \`d\` names no ChoiceSet in this entity`),
    );
    expect(entityLocalErrors(at(users("d")), { partial: true })).toEqual([]);
  });

  /** The errors of an effect that names choice `c`, made of `options`. */
  const naming = (
    effect: Record<string, unknown>,
    options: Record<string, unknown>,
  ): string[] =>
    entityLocalErrors(
      at([eff({ choiceSet: { id: "c", ...options } }), eff(effect)]),
    );
  const ids = (...list: string[]): Record<string, unknown> => ({
    explicit: { ids: list },
  });
  const ofKind = (kind: string): Record<string, unknown> => ({
    filter: { kind: `ENTITY_KIND_${kind}` },
  });
  /** Choices whose kind can't be told. */
  const untold: Record<string, unknown>[] = [
    { optionList: { options: [{ id: "a", label: "A" }] } },
    { filter: { rarity: "RARITY_COMMON" } },
    {
      filter: {
        anyOf: [
          { kind: "ENTITY_KIND_TRADITION" },
          { kind: "ENTITY_KIND_SPELL" },
        ],
      },
    },
  ];

  it.each<[string, Record<string, unknown>]>([
    [
      "GrantSpellcasting",
      { grantSpellcasting: { id: "s", traditionChoice: "c" } },
    ],
    ["ModifySpellcasting", { modifySpellcasting: { traditionChoice: "c" } }],
    [
      "SpellFilter",
      { choiceSet: { id: "f", filter: { spell: { traditionChoice: "c" } } } },
    ],
  ])("%s traditionChoice names a choice of a tradition", (what, effect) => {
    const problem = [
      `${what} traditionChoice \`c\` names a ChoiceSet that does not pick a tradition`,
    ];
    for (const good of [
      ids("tradition.a", "tradition.b"),
      ofKind("TRADITION"),
      ...untold,
    ])
      expect(naming(effect, good)).toEqual([]);
    for (const bad of [
      ids("spell.a"),
      ids("tradition.a", "spell.a"),
      ofKind("SPELL"),
      {
        filter: {
          kind: "ENTITY_KIND_SPELL",
          anyOf: [{ kind: "ENTITY_KIND_TRADITION" }],
        },
      },
    ])
      expect(naming(effect, bad)).toEqual(problem);
  });

  it.each<[string, Record<string, unknown>]>([
    [
      "GrantSpellcasting choiceIds entry",
      { grantSpellcasting: { id: "s", choiceIds: ["c"] } },
    ],
    ["GrantSpells choiceIds entry", { grantSpells: { choiceIds: ["c"] } }],
    ["GrantSpells replacesChoice", { grantSpells: { replacesChoice: "c" } }],
  ])("%s names a choice of spells", (what, effect) => {
    const problem = [
      `${what} \`c\` names a ChoiceSet that does not pick a spell`,
    ];
    for (const good of [
      ids("spell.a", "spell.b"),
      ofKind("SPELL"),
      { filter: { kind: "ENTITY_KIND_SPELL", spell: { pickRank: true } } },
      ...untold,
    ])
      expect(naming(effect, good)).toEqual([]);
    for (const bad of [
      ids("tradition.a"),
      ids("spell.a", "feat.a"),
      ofKind("TRADITION"),
    ])
      expect(naming(effect, bad)).toEqual(problem);
  });

  it("spellId and each of spellIds are spell ids, also in a PATCH partial", () => {
    const entity = (id: string): Json =>
      at([
        eff({ grantSpells: { spells: [{ spellId: id }] } }),
        eff({ grantSpellcasting: { id: "s", spellIds: ["spell.a", id] } }),
      ]);
    expect(entityLocalErrors(entity("spell.b"))).toEqual([]);
    const problems = [
      "spellId `deity.a` is not a `spell.<x>` entity id",
      "spellIds entry `deity.a` is not a `spell.<x>` entity id",
    ];
    expect(entityLocalErrors(entity("deity.a"))).toEqual(problems);
    expect(entityLocalErrors(entity("deity.a"), { partial: true })).toEqual(
      problems,
    );
  });

  it.each<[string, (traditionId: string) => Record<string, unknown>]>([
    [
      "GrantSpellcasting",
      (traditionId) => ({ grantSpellcasting: { id: "s", traditionId } }),
    ],
    [
      "ModifySpellcasting",
      (traditionId) => ({ modifySpellcasting: { traditionId } }),
    ],
    [
      "ChoiceFilter",
      (traditionId) => ({
        choiceSet: { id: "c", filter: { anyOf: [{ traditionId }] } },
      }),
    ],
  ])("%s traditionId is a tradition id", (_, effect) => {
    const errors = (id: string): string[] =>
      entityLocalErrors(at([eff(effect(id))]));
    expect(errors("tradition.a")).toEqual([]);
    expect(errors("skill.a")).toEqual([
      "traditionId `skill.a` is not a `tradition.<x>` entity id",
    ]);
  });

  it("each of SpellBody.traditions is a tradition id, also in a PATCH partial", () => {
    const spell = (id: string): Json => ({
      ...at([]),
      spell: { rank: 1, traditions: ["tradition.a", id] },
    });
    expect(entityLocalErrors(spell("tradition.b"))).toEqual([]);
    const problem = [
      "traditions entry `skill.a` is not a `tradition.<x>` entity id",
    ];
    expect(entityLocalErrors(spell("skill.a"))).toEqual(problem);
    expect(entityLocalErrors(spell("skill.a"), { partial: true })).toEqual(
      problem,
    );
  });

  it("[DATA-015] a filter's prerequisiteSkillId is a skill", () => {
    const of = (prerequisiteSkillId: string) => ({
      id: "feat.a",
      effects: [
        eff({
          choiceSet: {
            id: "c",
            filter: { kind: "ENTITY_KIND_FEAT", prerequisiteSkillId },
          },
        }),
      ],
    });
    expect(entityLocalErrors(of("skill.humming"))).toEqual([]);
    for (const partial of [false, true])
      expect(entityLocalErrors(of("feat.humming"), { partial })).toEqual([
        "prerequisiteSkillId `feat.humming` is not a `skill.<x>` entity id",
      ]);
  });

  it("[DATA-015] an action's skillIds are skills", () => {
    const of = (...skillIds: string[]) => ({
      id: "action.a",
      action: { skillIds },
    });
    expect(entityLocalErrors(of("skill.humming", "skill.reeds"))).toEqual([]);
    for (const partial of [false, true])
      expect(
        entityLocalErrors(of("skill.humming", "feat.a", "trait.b"), {
          partial,
        }),
      ).toEqual([
        "skillIds entry `feat.a` is not a `skill.<x>` entity id",
        "skillIds entry `trait.b` is not a `skill.<x>` entity id",
      ]);
  });

  it("[DATA-011] [DATA-015] validate refuses an action whose skillIds name another entity or a missing skill", () => {
    const tree = (skillId: string) =>
      validTree({
        "demo/2026-01-01/entities/action/action.example.yaml": ENTITY(
          "action.example",
          { body: `action: { skillIds: [${skillId}], trainedOnly: true }` },
        ),
        "demo/2026-01-01/entities/skill/skill.humming.yaml": ENTITY(
          "skill.humming",
          { body: "skill: { attribute: ATTRIBUTE_WISDOM }" },
        ),
      });
    expect(messages(tree("skill.humming"))).toEqual([]);
    expect(messages(tree("feat.example"))).toEqual([
      "skillIds entry `feat.example` is not a `skill.<x>` entity id",
    ]);
    const missing = messages(tree("skill.reeds"));
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain("`skill.reeds`");
  });

  it("[DATA-015] a ritual's cast is an activity", () => {
    const of = (cast?: Json) => ({
      id: "ritual.a",
      ritual: { rank: 2, ...(cast && { cast }) },
    });
    const day = { kind: "ACTION_KIND_ACTIVITY", activityText: "1 day" };
    for (const partial of [false, true]) {
      expect(entityLocalErrors(of(day), { partial })).toEqual([]);
      expect(entityLocalErrors(of(), { partial })).toEqual([]);
      expect(
        entityLocalErrors(of({ kind: "ACTION_KIND_ACTIONS", actions: 3 }), {
          partial,
        }),
      ).toEqual([
        "ritual cast has the kind ACTION_KIND_ACTIONS; expected ACTION_KIND_ACTIVITY",
      ]);
    }
    expect(
      entityLocalErrors({
        id: "spell.a",
        spell: { cast: { kind: "ACTION_KIND_ACTIONS", actions: 3 } },
      }),
    ).toEqual([]);
  });

  it("[DATA-015] validate refuses a ritual whose cast isn't an activity, also in a PATCH", () => {
    const base = (cast: string) =>
      validTree({
        "demo/2026-01-01/entities/ritual/ritual.example.yaml": ENTITY(
          "ritual.example",
          {
            body: `ritual: { rank: 2, cast: ${cast}, primaryCheck: { origin: TEXT_ORIGIN_ORIGINAL, markdown: Humming } }`,
          },
        ),
      });
    const day = "{ kind: ACTION_KIND_ACTIVITY, activityText: 1 day }";
    const reaction = "{ kind: ACTION_KIND_REACTION }";
    const patch = (mask: string, cast: string) => ({
      ...base(day),
      "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
      "demo/2026-06-01/overrides/ritual.example.yaml": `targetId: ritual.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n  id: ritual.example\n  ritual: { cast: ${cast} }\n`,
    });
    const problem = [
      "ritual cast has the kind ACTION_KIND_REACTION; expected ACTION_KIND_ACTIVITY",
    ];
    expect(messages(base(day))).toEqual([]);
    expect(messages(base(reaction))).toEqual(problem);
    expect(messages(patch("ritual.cast", day))).toEqual([]);
    for (const mask of ["ritual.cast", "ritual.cast.kind"])
      expect(messages(patch(mask, reaction)), mask).toEqual(problem);
  });

  it("[DATA-015] an armor's group is an armor-group, on the item and on a variant", () => {
    const armor = (groupId: string) => ({
      id: "item.a",
      item: { armor: { groupId } },
    });
    const variant = (groupId: string) => ({
      id: "item.a",
      item: {
        variants: [{ grade: "ITEM_GRADE_TACTICAL", armor: { groupId } }],
      },
    });
    const problem = [
      "armor groupId `weapon-group.a` is not a `armor-group.<x>` entity id",
    ];
    for (const of of [armor, variant]) {
      expect(entityLocalErrors(of("armor-group.a"))).toEqual([]);
      expect(entityLocalErrors(of("weapon-group.a"))).toEqual(problem);
      expect(
        entityLocalErrors(of("weapon-group.a"), { partial: true }),
      ).toEqual(problem);
    }
    expect(
      entityLocalErrors({
        id: "item.a",
        item: { weapon: { groupId: "weapon-group.a" } },
      }),
    ).toEqual([]);
  });

  const effects = (entryId: string, spellId: string): string =>
    "effects:\n" +
    "  - activation: ACTIVATION_PASSIVE\n    grantSpellcasting: { id: s, kind: SPELLCASTING_KIND_PREPARED }\n" +
    `  - activation: ACTIVATION_PASSIVE\n    grantSpells: { entry: { entryId: ${entryId} }, spells: [{ spellId: ${spellId} }] }\n` +
    `  - activation: ACTIVATION_PASSIVE\n    modifySpellcasting: { match: { entryIds: [s, ${entryId}] }, classStatistics: true }\n`;
  const feat = (yaml: string): Record<string, string> =>
    validTree({
      "demo/2026-01-01/entities/feat/feat.example.yaml":
        ENTITY("feat.example") + yaml,
    });

  it("end to end: an unknown entry id and an unknown spell are errors", () => {
    expect(messages(feat(effects("t", "spell.nope")))).toEqual([
      "references unknown id `spell.nope`",
      noEntry("t"),
    ]);
  });

  it("end to end: known entry ids and an existing spell give no error", () => {
    expect(
      messages({
        ...feat(effects("s", "spell.invented")),
        "demo/2026-01-01/entities/spell/spell.invented.yaml": ENTITY(
          "spell.invented",
          { body: "spell: { rank: 1 }" },
        ),
      }),
    ).toEqual([]);
  });

  it("end to end: a skipped release's ids are tolerated and its entities are not reported", () => {
    const entryProblems = (files: Record<string, string>): string[] =>
      messages(files).filter((m) => m.includes("GrantSpellcasting id"));
    const referring = feat(
      "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantSpells: { entry: { entryId: t }, deitySpells: true }\n",
    );
    const skipped = {
      "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
      "demo/2026-02-01/entities/trait/trait.broken.yaml": "id: trait.broken\n",
    };
    expect(entryProblems({ ...referring, ...skipped })).toEqual([noEntry("t")]);
    // The skipped release grants the id.
    expect(
      entryProblems({
        ...referring,
        ...skipped,
        "demo/2026-02-01/entities/feat/feat.late.yaml":
          ENTITY("feat.late", { date: "2026-02-01" }) +
          "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantSpellcasting: { id: t, kind: SPELLCASTING_KIND_PREPARED }\n",
      }),
    ).toEqual([]);
    // The skipped release overrides the referring entity, so its final state is unknown.
    expect(
      entryProblems({
        ...referring,
        ...skipped,
        "demo/2026-02-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: name\nentity: { id: feat.example, name: Other }\n",
      }),
    ).toEqual([]);
  });
});
