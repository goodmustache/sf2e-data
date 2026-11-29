// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closureErrors, collectRefs, latestContributor } from "../refs.ts";
import { validateRoot } from "../validate.ts";
import { ENTITY, RELEASE, SOURCE_OF, RELEASE_OF, sourceTree, tempRoot, validTree } from "./helpers.ts";

const indent = (text: string): string => text.replace(/^/gm, "  ").trimEnd();
const messages = (files: Record<string, string>): string[] => validateRoot(tempRoot(files)).map((e) => e.message);
const dataEntity = (id: string, extra: string): string => ENTITY(id, { body: "" }) + extra;

describe("collectRefs [DATA-011]", () => {
  it("resolves a trait by name, never by value", () => {
    const { refs } = collectRefs({ traits: [{ name: "tech", value: "x" }] });
    expect([...refs]).toEqual(["trait.tech"]);
  });
  it("collects term values and selector keys", () => {
    const { refs } = collectRefs({ a: { kind: "TERM_KIND_HAS_ENTITY", value: "feat.x" }, b: { target: "SELECTOR_TARGET_SKILL", key: "skill.y" } });
    expect([...refs].sort()).toEqual(["feat.x", "skill.y"]);
  });
  it("reports an unknown id-like key", () => {
    expect(collectRefs({ fooId: "x" }).stray).toEqual(["fooId"]);
  });
});

describe("reference closure [DATA-011]", () => {
  it("a trait name with no trait entity fails", () => {
    const m = messages(validTree({
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("name: general", "name: tech\n    value: x"),
    }));
    expect(m).toContain("references unknown id `trait.tech`");
    expect(m.some((x) => x.includes("`trait.x`"))).toBe(false);
  });

  it("a grantLanguage.fixed id with no entity fails", () => {
    const m = messages(validTree({
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example") + "effects:\n  - activation: ACTIVATION_PASSIVE\n    grantLanguage:\n      fixed: [language.elven]\n      choiceCount: { constant: 1 }\n",
    }));
    expect(m).toContain("references unknown id `language.elven`");
  });

  it("a TERM_KIND_HAS_ENTITY value and a SELECTOR_TARGET_SKILL key are checked", () => {
    const m = messages(validTree({
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example") +
        "effects:\n  - activation: ACTIVATION_PASSIVE\n    when:\n      term: { kind: TERM_KIND_HAS_ENTITY, value: feat.nope }\n    modifier:\n      selector: { target: SELECTOR_TARGET_SKILL, key: skill.nope }\n      bonusType: BONUS_TYPE_CIRCUMSTANCE\n      value: { constant: 1 }\n      label: Example\n",
    }));
    expect(m).toContain("references unknown id `feat.nope`");
    expect(m).toContain("references unknown id `skill.nope`");
  });

  it("an unknown id-like key is an error on that file", () => {
    const e = { json: { id: "feat.a", x: { fooId: "a" } }, path: "/f.yaml" };
    expect(closureErrors([e, e], new Map([["feat.a", e]]))).toEqual([
      { path: "/f.yaml", message: "unknown id-like key `fooId`; closure list out of date" },
    ]);
  });

  it("a final-state id-like key is reported on the contributor that holds it, once per file", () => {
    const defining = { path: "/a.yaml", json: { id: "feat.a", x: { fooId: "a" } } };
    const renamed = { path: "/b.yaml", json: { name: "Renamed" } };
    const final = { ...defining, json: { ...defining.json, name: "Renamed" }, path: "/b.yaml", contributors: [defining, renamed] };
    const available = new Map([["feat.a", final]]);
    const stray = { path: "/a.yaml", message: "unknown id-like key `fooId`; closure list out of date" };
    expect(closureErrors([final], available, { everDefined: new Set() })).toEqual([stray]);
    const reported = new Set<string>();
    expect(closureErrors([defining], available, { reported })).toEqual([stray]);
    expect(closureErrors([final], available, { everDefined: new Set(), reported })).toEqual([]);
  });

  const TWO = (refDate: string, defDate: string): Record<string, string> => ({
    ...sourceTree("base", "SOURCE_KIND_RULEBOOK", [[defDate]]),
    ...sourceTree("later", "SOURCE_KIND_RULEBOOK", [[refDate]]),
    [`base/${defDate}/entities/trait/trait.general.yaml`]: ENTITY("trait.general", { date: defDate }).replace("sourceId: demo", "sourceId: base"),
    [`later/${refDate}/entities/feat/feat.example.yaml`]: ENTITY("feat.example", { date: refDate }).replace("sourceId: demo", "sourceId: later"),
    "../reserved-terms.yaml": "[]\n",
  });
  const closure = (files: Record<string, string>): { path: string; message: string }[] =>
    validateRoot(tempRoot(files)).filter((e) => e.message.includes("unknown id"));

  it("a reference to an earlier release of another source passes", () => {
    expect(closure(TWO("2026-02-01", "2026-01-01"))).toEqual([]);
  });

  it("a reference to a later release fails at the referencing release", () => {
    const errs = closure(TWO("2026-01-01", "2026-02-01"));
    expect(errs.map((e) => e.message)).toEqual(["references unknown id `trait.general`"]);
    expect(errs[0]!.path).toContain("later");
  });

  it("a REMOVE that strands an earlier reference fails on the final state, naming the referencing file", () => {
    const root = tempRoot(validTree({
      "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
      "demo/2026-06-01/overrides/trait.general.yaml": "targetId: trait.general\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
    }));
    const errs = validateRoot(root).filter((e) => e.message.includes("no longer exists"));
    expect(errs).toEqual([
      { path: join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"), message: "references `trait.general`, which no longer exists after all releases apply" },
    ]);
  });

  const removeGeneral = {
    "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
    "demo/2026-09-01/overrides/trait.general.yaml": "targetId: trait.general\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
  };
  const patchOverride = (mask: string, partial: string): Record<string, string> => ({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n${indent(partial)}\n`,
  });
  const dangling = (root: string): { path: string; message: string }[] =>
    validateRoot(root).filter((e) => e.message.includes("no longer exists"));

  it("a final-state dangling ref in a field a later PATCH never set is reported on the defining file", () => {
    const root = tempRoot(validTree({ ...patchOverride("name", "id: feat.example\nname: Renamed\n"), ...removeGeneral }));
    expect(dangling(root).map((e) => e.path)).toEqual([join(root, "demo/2026-01-01/entities/feat/feat.example.yaml")]);
  });

  it("a final-state dangling ref set by a PATCH's masked field is reported on the PATCH file", () => {
    const patch = "id: feat.example\ntraits:\n  - name: general\n";
    const root = tempRoot(validTree({ ...patchOverride("traits", patch), ...removeGeneral }));
    expect(dangling(root).map((e) => e.path)).toEqual([join(root, "demo/2026-06-01/overrides/feat.example.yaml")]);
  });

  const grants = (id: string): string => `effects:\n  - activation: ACTIVATION_PASSIVE\n    grantEntity: { entityId: ${id} }\n`;

  it("a never-defined id is reported once, on the file that holds it, not again on a later PATCH that only renames", () => {
    const root = tempRoot(validTree({
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example") + grants("feat.nope"),
      ...patchOverride("name", "id: feat.example\nname: Renamed\n"),
    }));
    expect(validateRoot(root)).toEqual([
      { path: join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"), message: "references unknown id `feat.nope`" },
    ]);
  });

  it("an id REMOVEd and then referenced in the same release is reported once, as unknown", () => {
    const root = tempRoot(validTree({
      "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
      "demo/2026-06-01/overrides/feat.example.yaml": "targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
      "demo/2026-06-01/entities/feat/feat.y.yaml": ENTITY("feat.y", { date: "2026-06-01" }) + grants("feat.example"),
    }));
    expect(validateRoot(root)).toEqual([
      { path: join(root, "demo/2026-06-01/entities/feat/feat.y.yaml"), message: "references unknown id `feat.example`" },
    ]);
  });

  it("an id REMOVEd and then referenced in a later release is reported once, as unknown", () => {
    const root = tempRoot(validTree({
      "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
      "demo/2026-06-01/overrides/feat.example.yaml": "targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
      "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
      "demo/2026-09-01/entities/feat/feat.y.yaml": ENTITY("feat.y", { date: "2026-09-01" }) + grants("feat.example"),
    }));
    expect(validateRoot(root)).toEqual([
      { path: join(root, "demo/2026-09-01/entities/feat/feat.y.yaml"), message: "references unknown id `feat.example`" },
    ]);
  });

  it("a REPLACE override entity is checked at its release", () => {
    const entity = ENTITY("feat.example", { date: "2026-06-01" }).replace("name: general", "name: tech");
    const m = messages(validTree({
      "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
      "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_REPLACE\nreason: errata\nentity:\n${indent(entity)}\n`,
    }));
    expect(m).toContain("references unknown id `trait.tech`");
  });

  const patchTree = (mask: string, partial: string): Record<string, string> => validTree({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_PATCH\nreason: errata\nfieldMask: ${mask}\nentity:\n${indent(partial)}\n`,
  });
  const partial = "id: feat.example\nname: Renamed\ntraits:\n  - name: nonexistent\n";

  it("a PATCH partial's unmasked fields are not closure-checked", () => {
    const m = messages(patchTree("name", partial));
    expect(m.filter((x) => x.includes("nonexistent"))).toEqual([]);
  });

  it("a PATCH partial's masked field with a dangling reference still fails", () => {
    const m = messages(patchTree("traits", partial));
    expect(m).toContain("references unknown id `trait.nonexistent`");
  });

  it("tolerates references to ids in a release skipped for a failed file", () => {
    const m = messages(validTree({
      "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
      "demo/2026-02-01/entities/trait/trait.broken.yaml": "id: trait.broken\n",
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("name: general", "name: broken"),
    }));
    expect(m.some((x) => x.includes("trait.broken") && x.includes("references"))).toBe(false);
  });

  it("tolerates references to the id of an entity file that fails YAML parsing", () => {
    const m = messages(validTree({
      "demo/2026-02-01/release.yaml": RELEASE("2026-02-01"),
      "demo/2026-02-01/entities/trait/trait.broken.yaml": "id: [unclosed\n",
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("name: general", "name: broken"),
    }));
    expect(m.some((x) => x.includes("trait.broken") && x.includes("references"))).toBe(false);
    expect(m.length).toBeGreaterThan(0);
  });

  it("tolerates references to ids in releases excluded by a supersedes cycle", () => {
    const a = [["demo", "2026-02-01"]] as [string, string][];
    const b = [["demo", "2026-03-01"]] as [string, string][];
    const root = tempRoot({
      "demo/source.yaml": SOURCE_OF("demo"),
      "demo/2026-01-01/release.yaml": RELEASE_OF("demo", "2026-01-01"),
      "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("name: general", "name: cyc"),
      "demo/2026-02-01/release.yaml": RELEASE_OF("demo", "2026-02-01", b),
      "demo/2026-03-01/release.yaml": RELEASE_OF("demo", "2026-03-01", a),
      "demo/2026-03-01/entities/trait/trait.cyc.yaml": ENTITY("trait.cyc", { date: "2026-03-01" }),
      "../reserved-terms.yaml": "[]\n",
    });
    const m = validateRoot(root).map((e) => e.message);
    expect(m.some((x) => x.includes("supersedes cycle"))).toBe(true);
    expect(m.some((x) => x.includes("trait.cyc") && x.includes("references"))).toBe(false);
  });
  describe("a broken or missing release.yaml or source.yaml is the only error", () => {
    const only = (files: Record<string, string | undefined>, file: string): void => {
      const tree = Object.fromEntries(Object.entries(files).filter((e): e is [string, string] => e[1] !== undefined));
      const root = tempRoot(tree);
      const errors = validateRoot(root);
      expect(errors.map((e) => [e.path, e.message.split(":")[0]])).toHaveLength(1);
      expect(errors[0]!.path).toBe(join(root, file));
    };

    for (const [name, contents] of [["broken", "releaseDate: [\n"], ["missing", undefined]] as const) {
      it(`${name} release.yaml: a later release superseding it and using its ids raises nothing more`, () => {
        only(
          {
            ...validTree(),
            "demo/2026-01-01/release.yaml": contents,
            "demo/2026-06-01/release.yaml": RELEASE_OF("demo", "2026-06-01", [["demo", "2026-01-01"]]),
            "demo/2026-06-01/entities/feat/feat.new.yaml": ENTITY("feat.new", { date: "2026-06-01" }),
            "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_REPLACE\nreason: errata\nentity:\n${indent(ENTITY("feat.example", { date: "2026-06-01" }))}\n`,
          },
          "demo/2026-01-01/release.yaml",
        );
      });
    }

    for (const [name, contents] of [["broken", "title: [\n"], ["missing", undefined]] as const) {
      it(`${name} source.yaml: another source using its traits raises nothing more`, () => {
        only(
          {
            ...validTree(),
            "demo/source.yaml": contents,
            "two/source.yaml": SOURCE_OF("two"),
            "two/2026-01-01/release.yaml": RELEASE_OF("two", "2026-01-01"),
            "two/2026-01-01/entities/feat/feat.other.yaml": ENTITY("feat.other").replace("sourceId: demo", "sourceId: two"),
          },
          "demo/source.yaml",
        );
      });
    }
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
    expect(latestContributor({ json: {}, path: "x.yaml" }, () => true)).toBe("x.yaml");
  });
});
