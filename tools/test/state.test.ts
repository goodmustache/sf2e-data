// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRoot } from "../load.ts";
import { orderReleases } from "../order.ts";
import { applyPatch, fieldMaskErrors, foldReleases } from "../state.ts";
import { validateRoot } from "../validate.ts";
import { ENTITY, RELEASE, tempRoot, validTree } from "./helpers.ts";

const indent = (text: string): string => text.replace(/^/gm, "  ").trimEnd();

interface OverrideOptions {
  entity?: string;
  mask?: string;
}

const override = (target: string, op: string, { entity, mask }: OverrideOptions = {}): string =>
  `targetId: ${target}\nop: ${op}\nreason: errata\n${mask !== undefined ? `fieldMask: "${mask}"\n` : ""}${entity ? `entity:\n${indent(entity)}\n` : ""}`;

const OVR = "demo/2026-06-01/overrides";
const withOverrides = (files: Record<string, string>): Record<string, string> =>
  validTree({ "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"), ...files });

/** Validates and returns the errors reported against `demo/2026-06-01/overrides/<file>`. */
const overrideErrors = (files: Record<string, string>, file = "feat.example.yaml"): string[] => {
  const root = tempRoot(withOverrides(files));
  return validateRoot(root)
    .filter((e) => e.path === join(root, OVR, file))
    .map((e) => e.message);
};
const allErrors = (files: Record<string, string>): string[] => validateRoot(tempRoot(withOverrides(files))).map((e) => e.message);

const patchEntity = (id: string, extra = "feat: { level: 2 }"): string => `id: ${id}\n${extra}\n`;

describe("override shape [DATA-012]", () => {
  it("REPLACE without entity fails", () => {
    expect(overrideErrors({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REPLACE") })).not.toEqual([]);
  });

  it("PATCH without fieldMask fails", () => {
    const errs = overrideErrors({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.example") }) });
    expect(errs.some((m) => m.includes("fieldMask"))).toBe(true);
  });

  it("REPLACE with fieldMask fails", () => {
    const errs = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REPLACE", { entity: ENTITY("feat.example", { date: "2026-06-01" }), mask: "name" }),
    });
    expect(errs.some((m) => m.includes("REPLACE") && m.includes("`fieldMask`"))).toBe(true);
  });

  it("REMOVE with entity fails", () => {
    const errs = overrideErrors({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REMOVE", { entity: patchEntity("feat.example") }) });
    expect(errs.some((m) => m.includes("REMOVE") && m.includes("`entity`"))).toBe(true);
  });

  it("REMOVE with fieldMask fails", () => {
    const errs = overrideErrors({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REMOVE", { mask: "name" }) });
    expect(errs.some((m) => m.includes("REMOVE") && m.includes("`fieldMask`"))).toBe(true);
  });

  it("entity.id different from targetId fails for REPLACE and PATCH", () => {
    const replace = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REPLACE", { entity: ENTITY("feat.other", { date: "2026-06-01" }) }),
    });
    expect(replace.some((m) => m.includes("entity.id `feat.other`") && m.includes("`feat.example`"))).toBe(true);
    const patch = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.other"), mask: "feat.level" }),
    });
    expect(patch.some((m) => m.includes("entity.id `feat.other`") && m.includes("`feat.example`"))).toBe(true);
  });

  it("a well-formed REMOVE and PATCH pass", () => {
    expect(allErrors({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REMOVE") })).toEqual([]);
    expect(
      allErrors({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.example"), mask: "feat.level" }) }),
    ).toEqual([]);
  });
});

describe("fieldMask paths [DATA-012]", () => {
  it("`feat.level,traits` on a feat target passes", () => {
    expect(fieldMaskErrors("feat.level,traits", "feat")).toEqual([]);
  });

  it("`item.level` on a feat target fails, naming the body mismatch", () => {
    const errs = fieldMaskErrors("item.level", "feat");
    expect(errs).toEqual(["fieldMask path `item.level` names body member `item` but the target's body member is `feat`"]);
  });

  it("`Feat.level` (not lowerCamelCase) fails", () => {
    const errs = fieldMaskErrors("Feat.level", "feat");
    expect(errs).toEqual(["fieldMask path `Feat.level` segment `Feat` is not lowerCamelCase"]);
  });

  it("`nope` fails", () => {
    expect(fieldMaskErrors("nope", "feat")).toHaveLength(1);
  });

  it("`id` fails", () => {
    const errs = fieldMaskErrors("id", "feat");
    expect(errs).toEqual(["fieldMask path `id` names `id`, which an override cannot change"]);
  });

  it("a path through a scalar fails", () => {
    expect(fieldMaskErrors("name.x", "feat")).toHaveLength(1);
  });

  it("is reported against the override file by the validator", () => {
    const errs = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.example"), mask: "item.level" }),
    });
    expect(errs.some((m) => m.includes("`item`") && m.includes("`feat`"))).toBe(true);
  });
});

describe("fieldMask paths naming inherited properties [DATA-012]", () => {
  it.each(["constructor", "toString", "valueOf", "feat.constructor", "text,constructor"])("applyPatch does not throw on the inherited property in fieldMask %s", (mask) => {
    expect(() => applyPatch({ id: "feat.a", feat: { level: 1 } }, { id: "feat.a" }, mask)).not.toThrow();
  });

  it("applyPatch copies and deletes own properties only", () => {
    expect(applyPatch({ id: "feat.a", feat: { level: 1 } }, { id: "feat.a" }, "constructor")).toEqual({ id: "feat.a", feat: { level: 1 } });
    expect(applyPatch({ feat: { level: 1 } }, { feat: { level: 2 } }, "feat.constructor,feat.level")).toEqual({ feat: { level: 2 } });
  });

  it.each([
    ["constructor", "fieldMask path `constructor` `constructor` does not exist on Entity"],
    ["toString", "fieldMask path `toString` `toString` does not exist on Entity"],
    ["valueOf", "fieldMask path `valueOf` `valueOf` does not exist on Entity"],
    ["feat.constructor", "fieldMask path `feat.constructor` `constructor` does not exist on FeatBody"],
    ["text,constructor", "fieldMask path `constructor` `constructor` does not exist on Entity"],
  ])("[DATA-012] a PATCH whose fieldMask names the inherited property %s is a per-file mask error, not a crash", (mask, message) => {
    const root = tempRoot(withOverrides({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.example"), mask }) }));
    let errors: { path: string; message: string }[] = [];
    expect(() => (errors = validateRoot(root))).not.toThrow();
    expect(errors).toEqual([{ path: join(root, OVR, "feat.example.yaml"), message }]);
  });
});

describe("override targets [DATA-012]", () => {
  it("an override of an id not in the state as of its release fails", () => {
    const errs = overrideErrors({ [`${OVR}/feat.ghost.yaml`]: override("feat.ghost", "OVERRIDE_OP_REMOVE") }, "feat.ghost.yaml");
    expect(errs.some((m) => m.includes("`feat.ghost`"))).toBe(true);
  });

  it("an override of an entity defined later fails", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-01-01/overrides/feat.late.yaml": override("feat.late", "OVERRIDE_OP_REMOVE"),
        "demo/2026-06-01/entities/feat/feat.late.yaml": ENTITY("feat.late", { date: "2026-06-01" }),
      }),
    );
    expect(validateRoot(root).some((e) => e.path === join(root, "demo/2026-01-01/overrides/feat.late.yaml"))).toBe(true);
  });

  it("an override of an entity defined earlier in the same release passes", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/overrides/feat.example.yaml": override("feat.example", "OVERRIDE_OP_REMOVE") }));
    expect(validateRoot(root)).toEqual([]);
  });

  it("an override of a removed entity fails", () => {
    const root = tempRoot(
      withOverrides({
        [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REMOVE"),
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/overrides/feat.example.yaml": override("feat.example", "OVERRIDE_OP_REMOVE"),
      }),
    );
    const errs = validateRoot(root);
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe(join(root, "demo/2026-09-01/overrides/feat.example.yaml"));
  });
});

describe("targets in failed releases [DATA-012]", () => {
  const patchX = override("feat.x", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.x"), mask: "feat.level" });

  it("a failed release A plus a valid override in B gives exactly one error, against A's file", () => {
    const root = tempRoot(
      withOverrides({
        "demo/2026-01-01/entities/feat/feat.x.yaml": `${ENTITY("feat.x")}bogus: 1\n`,
        [`${OVR}/feat.x.yaml`]: patchX,
      }),
    );
    const errs = validateRoot(root);
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe(join(root, "demo/2026-01-01/entities/feat/feat.x.yaml"));
  });

  it("[DATA-011] an unparseable entity file taints its id: a later override of it adds no second error", () => {
    const root = tempRoot(
      withOverrides({
        "demo/2026-01-01/entities/feat/feat.x.yaml": "id: [unclosed\n",
        [`${OVR}/feat.x.yaml`]: patchX,
      }),
    );
    const errs = validateRoot(root);
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe(join(root, "demo/2026-01-01/entities/feat/feat.x.yaml"));
  });

  it("foldReleases tolerates an unknown tainted target, does not apply it, and returns the tainted set", () => {
    const root = tempRoot(withOverrides({ [`${OVR}/feat.x.yaml`]: patchX }));
    const order = orderReleases(loadRoot(root).sources).order;
    expect(foldReleases(order).errors).toHaveLength(1);
    const { errors, final, tainted } = foldReleases(order, new Set(["feat.x"]));
    expect(errors).toEqual([]);
    expect(final.has("feat.x")).toBe(false);
    expect(tainted.has("feat.x")).toBe(true);
  });

  it("an unknown target still gets target-independent fieldMask checks, tainted or not", () => {
    const bad = override("feat.x", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.x"), mask: "nope" });
    const order = orderReleases(loadRoot(tempRoot(withOverrides({ [`${OVR}/feat.x.yaml`]: bad }))).sources).order;
    const plain = foldReleases(order).errors.map((e) => e.message);
    expect(plain).toEqual(["override target `feat.x` is not defined as of release `demo@2026-06-01`", "fieldMask path `nope` `nope` does not exist on Entity"]);
    const tainted = foldReleases(order, new Set(["feat.x"])).errors.map((e) => e.message);
    expect(tainted).toEqual(["fieldMask path `nope` `nope` does not exist on Entity"]);
  });
});

describe("applyPatch [DATA-012]", () => {
  const target = { feat: { level: 1, category: "FEAT_CATEGORY_GENERAL" }, name: "A" };

  it("copies only masked paths", () => {
    const out = applyPatch(target, { feat: { level: 2 }, name: "B" }, "feat.level");
    expect(out).toEqual({ feat: { level: 2, category: "FEAT_CATEGORY_GENERAL" }, name: "A" });
    expect(target.feat.level).toBe(1);
  });

  it("deletes a masked path absent from the patch", () => {
    const out = applyPatch(target, { feat: { level: 2 } }, "feat.level,name");
    expect(out).toEqual({ feat: { level: 2, category: "FEAT_CATEGORY_GENERAL" } });
    expect(applyPatch(target, {}, "feat.category")).toEqual({ feat: { level: 1 }, name: "A" });
  });
});

describe("PATCH provenance [DATA-019]", () => {
  const prov = (mask: string): string[] =>
    overrideErrors({
      [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_PATCH", {
        entity: patchEntity("feat.example", 'feat: { level: 2 }\nprovenance: { sourceId: other, releaseDate: "2026-06-01" }'),
        mask,
      }),
    });

  it("a mismatched provenance fails only when provenance is in the mask", () => {
    expect(prov("feat.level")).toEqual([]);
    expect(prov("feat.level,provenance")).toEqual(["provenance.sourceId `other` does not match source `demo`"]);
  });

  it("checks only the provenance fields the mask copies", () => {
    const stale = (mask: string): string[] =>
      overrideErrors({
        [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_PATCH", {
          entity: patchEntity("feat.example", 'provenance: { sourceId: stale, releaseDate: "2026-01-01", page: 5 }'),
          mask,
        }),
      });
    expect(stale("provenance.page")).toEqual([]);
    expect(stale("provenance")).toEqual([
      "provenance.sourceId `stale` does not match source `demo`",
      "provenance.releaseDate `2026-01-01` does not match release `2026-06-01`",
    ]);
  });
});

describe("foldReleases [DATA-012]", () => {
  it("A defines, B patches, C redefines: final is C, B's snapshot holds B's patch", () => {
    const root = tempRoot({
      ...validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        [`${OVR}/feat.x.yaml`]: override("feat.x", "OVERRIDE_OP_PATCH", { entity: patchEntity("feat.x", "feat: { level: 5 }"), mask: "feat.level" }),
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/entities/feat/feat.x.yaml": ENTITY("feat.x", { date: "2026-09-01" }),
      }),
      "demo/2026-01-01/entities/feat/feat.x.yaml": ENTITY("feat.x"),
    });
    const { order, errors: orderErrors } = orderReleases(loadRoot(root).sources);
    expect(orderErrors).toEqual([]);
    const { snapshots, final, errors } = foldReleases(order);
    expect(errors).toEqual([]);
    expect([...snapshots.keys()]).toEqual(["demo@2026-01-01", "demo@2026-06-01", "demo@2026-09-01"]);
    expect(final.get("feat.x")!.path).toBe(join(root, "demo/2026-09-01/entities/feat/feat.x.yaml"));
    const b = snapshots.get("demo@2026-06-01")!.get("feat.x")!;
    expect((b.json.feat as { level: number }).level).toBe(5);
    expect(b.path).toBe(join(root, OVR, "feat.x.yaml"));
    expect((snapshots.get("demo@2026-01-01")!.get("feat.x")!.json.feat as { level: number }).level).toBe(1);
    expect(final.has("feat.example")).toBe(true);
  });

  it("REMOVE drops the entity from later snapshots", () => {
    const root = tempRoot(withOverrides({ [`${OVR}/feat.example.yaml`]: override("feat.example", "OVERRIDE_OP_REMOVE") }));
    const { snapshots, final } = foldReleases(orderReleases(loadRoot(root).sources).order);
    expect(snapshots.get("demo@2026-01-01")!.has("feat.example")).toBe(true);
    expect(final.has("feat.example")).toBe(false);
  });
});
