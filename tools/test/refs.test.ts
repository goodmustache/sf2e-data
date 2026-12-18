// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  closureErrors,
  collectRefs,
  entityLocalErrors,
  latestContributor,
  spellcastingErrors,
} from "../refs.ts";
import type { Resolved } from "../state.ts";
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
    const defining = {
      path: "/a.yaml",
      json: { id: "feat.a", x: { fooId: "a" } },
    };
    const renamed = { path: "/b.yaml", json: { name: "Renamed" } };
    const final = {
      ...defining,
      json: { ...defining.json, name: "Renamed" },
      path: "/b.yaml",
      contributors: [defining, renamed],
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
    expect(local(grant, choice("c"))).toEqual([]);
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
      { choiceSet: { id: "rep", explicit: { ids: ["feat.a"] } } },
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
      "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantSpellcasting: { id: s, traditionId: trait.general, kind: SPELLCASTING_KIND_PREPARED }\n";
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
