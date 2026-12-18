// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRoot } from "../load.ts";
import { orderReleases } from "../order.ts";
import { applyPatch, fieldMaskErrors, foldReleases } from "../state.ts";
import { validateRoot } from "../validate.ts";
import {
  ENTITY,
  RELEASE,
  type Relations,
  sourceTree,
  tempRoot,
  validTree,
} from "./helpers.ts";

const indent = (text: string): string => text.replace(/^/gm, "  ").trimEnd();

interface OverrideOptions {
  entity?: string;
  mask?: string;
}

const override = (
  target: string,
  op: string,
  { entity, mask }: OverrideOptions = {},
): string =>
  `targetId: ${target}\nop: ${op}\nreason: errata\n${mask !== undefined ? `fieldMask: "${mask}"\n` : ""}${entity ? `entity:\n${indent(entity)}\n` : ""}`;

const OVR = "demo/2026-06-01/overrides";
const withOverrides = (files: Record<string, string>): Record<string, string> =>
  validTree({
    "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
    ...files,
  });

/** Validates and returns the errors reported against `demo/2026-06-01/overrides/<file>`. */
const overrideErrors = (
  files: Record<string, string>,
  file = "feat.example.yaml",
): string[] => {
  const root = tempRoot(withOverrides(files));
  return validateRoot(root)
    .filter((e) => e.path === join(root, OVR, file))
    .map((e) => e.message);
};
const allErrors = (files: Record<string, string>): string[] =>
  validateRoot(tempRoot(withOverrides(files))).map((e) => e.message);

const patchEntity = (id: string, extra = "feat: { level: 2 }"): string =>
  `id: ${id}\n${extra}\n`;

describe("override shape [DATA-012]", () => {
  it("REPLACE without entity fails", () => {
    expect(
      overrideErrors({
        [`${OVR}/feat.example.yaml`]: override(
          "feat.example",
          "OVERRIDE_OP_REPLACE",
        ),
      }),
    ).not.toEqual([]);
  });

  it("PATCH without fieldMask fails", () => {
    const errs = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_PATCH",
        { entity: patchEntity("feat.example") },
      ),
    });
    expect(errs.some((m) => m.includes("fieldMask"))).toBe(true);
  });

  it("REPLACE with fieldMask fails", () => {
    const errs = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_REPLACE",
        {
          entity: ENTITY("feat.example", { date: "2026-06-01" }),
          mask: "name",
        },
      ),
    });
    expect(
      errs.some((m) => m.includes("REPLACE") && m.includes("`fieldMask`")),
    ).toBe(true);
  });

  it("REMOVE with entity fails", () => {
    const errs = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_REMOVE",
        { entity: patchEntity("feat.example") },
      ),
    });
    expect(
      errs.some((m) => m.includes("REMOVE") && m.includes("`entity`")),
    ).toBe(true);
  });

  it("REMOVE with fieldMask fails", () => {
    const errs = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_REMOVE",
        { mask: "name" },
      ),
    });
    expect(
      errs.some((m) => m.includes("REMOVE") && m.includes("`fieldMask`")),
    ).toBe(true);
  });

  it("entity.id different from targetId fails for REPLACE and PATCH", () => {
    const replace = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_REPLACE",
        { entity: ENTITY("feat.other", { date: "2026-06-01" }) },
      ),
    });
    expect(
      replace.some(
        (m) =>
          m.includes("entity.id `feat.other`") && m.includes("`feat.example`"),
      ),
    ).toBe(true);
    const patch = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_PATCH",
        { entity: patchEntity("feat.other"), mask: "feat.level" },
      ),
    });
    expect(
      patch.some(
        (m) =>
          m.includes("entity.id `feat.other`") && m.includes("`feat.example`"),
      ),
    ).toBe(true);
  });

  it("a well-formed REMOVE and PATCH pass", () => {
    expect(
      allErrors({
        [`${OVR}/feat.example.yaml`]: override(
          "feat.example",
          "OVERRIDE_OP_REMOVE",
        ),
      }),
    ).toEqual([]);
    expect(
      allErrors({
        [`${OVR}/feat.example.yaml`]: override(
          "feat.example",
          "OVERRIDE_OP_PATCH",
          { entity: patchEntity("feat.example"), mask: "feat.level" },
        ),
      }),
    ).toEqual([]);
  });
});

describe("fieldMask paths [DATA-012]", () => {
  it("`feat.level,traits` on a feat target passes", () => {
    expect(fieldMaskErrors("feat.level,traits", "feat")).toEqual([]);
  });

  it("`item.level` on a feat target fails, naming the body mismatch", () => {
    const errs = fieldMaskErrors("item.level", "feat");
    expect(errs).toEqual([
      "fieldMask path `item.level` names body member `item` but the target's body member is `feat`",
    ]);
  });

  it("`Feat.level` (not lowerCamelCase) fails", () => {
    const errs = fieldMaskErrors("Feat.level", "feat");
    expect(errs).toEqual([
      "fieldMask path `Feat.level` segment `Feat` is not lowerCamelCase",
    ]);
  });

  it("`nope` fails", () => {
    expect(fieldMaskErrors("nope", "feat")).toHaveLength(1);
  });

  it("`id` fails", () => {
    const errs = fieldMaskErrors("id", "feat");
    expect(errs).toEqual([
      "fieldMask path `id` names `id`, which an override cannot change",
    ]);
  });

  it("a path through a scalar fails", () => {
    expect(fieldMaskErrors("name.x", "feat")).toHaveLength(1);
  });

  it("is reported against the override file by the validator", () => {
    const errs = overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_PATCH",
        { entity: patchEntity("feat.example"), mask: "item.level" },
      ),
    });
    expect(errs.some((m) => m.includes("`item`") && m.includes("`feat`"))).toBe(
      true,
    );
  });
});

describe("fieldMask paths naming inherited properties [DATA-012]", () => {
  it.each([
    "constructor",
    "toString",
    "valueOf",
    "feat.constructor",
    "text,constructor",
  ])(
    "applyPatch does not throw on the inherited property in fieldMask %s",
    (mask) => {
      expect(() =>
        applyPatch(
          { id: "feat.a", feat: { level: 1 } },
          { id: "feat.a" },
          mask,
        ),
      ).not.toThrow();
    },
  );

  it("applyPatch copies and deletes own properties only", () => {
    expect(
      applyPatch(
        { id: "feat.a", feat: { level: 1 } },
        { id: "feat.a" },
        "constructor",
      ),
    ).toEqual({ id: "feat.a", feat: { level: 1 } });
    expect(
      applyPatch(
        { feat: { level: 1 } },
        { feat: { level: 2 } },
        "feat.constructor,feat.level",
      ),
    ).toEqual({ feat: { level: 2 } });
  });

  it.each([
    [
      "constructor",
      "fieldMask path `constructor` `constructor` does not exist on Entity",
    ],
    [
      "toString",
      "fieldMask path `toString` `toString` does not exist on Entity",
    ],
    ["valueOf", "fieldMask path `valueOf` `valueOf` does not exist on Entity"],
    [
      "feat.constructor",
      "fieldMask path `feat.constructor` `constructor` does not exist on FeatBody",
    ],
    [
      "text,constructor",
      "fieldMask path `constructor` `constructor` does not exist on Entity",
    ],
  ])(
    "[DATA-012] a PATCH whose fieldMask names the inherited property %s is a per-file mask error, not a crash",
    (mask, message) => {
      const root = tempRoot(
        withOverrides({
          [`${OVR}/feat.example.yaml`]: override(
            "feat.example",
            "OVERRIDE_OP_PATCH",
            { entity: patchEntity("feat.example"), mask },
          ),
        }),
      );
      let errors: { path: string; message: string }[] = [];
      expect(() => (errors = validateRoot(root))).not.toThrow();
      expect(errors).toEqual([
        { path: join(root, OVR, "feat.example.yaml"), message },
      ]);
    },
  );
});

describe("override targets [DATA-012]", () => {
  it("an override of an id not in the state as of its release fails", () => {
    const errs = overrideErrors(
      {
        [`${OVR}/feat.ghost.yaml`]: override(
          "feat.ghost",
          "OVERRIDE_OP_REMOVE",
        ),
      },
      "feat.ghost.yaml",
    );
    expect(errs.some((m) => m.includes("`feat.ghost`"))).toBe(true);
  });

  it("an override of an entity defined later fails", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-01-01/overrides/feat.late.yaml": override(
          "feat.late",
          "OVERRIDE_OP_REMOVE",
        ),
        "demo/2026-06-01/entities/feat/feat.late.yaml": ENTITY("feat.late", {
          date: "2026-06-01",
        }),
      }),
    );
    expect(
      validateRoot(root).some(
        (e) =>
          e.path === join(root, "demo/2026-01-01/overrides/feat.late.yaml"),
      ),
    ).toBe(true);
  });

  it("an override of an entity defined earlier in the same release passes", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/overrides/feat.example.yaml": override(
          "feat.example",
          "OVERRIDE_OP_REMOVE",
        ),
      }),
    );
    expect(validateRoot(root)).toEqual([]);
  });

  it("an override of a removed entity fails", () => {
    const root = tempRoot(
      withOverrides({
        [`${OVR}/feat.example.yaml`]: override(
          "feat.example",
          "OVERRIDE_OP_REMOVE",
        ),
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/overrides/feat.example.yaml": override(
          "feat.example",
          "OVERRIDE_OP_REMOVE",
        ),
      }),
    );
    const errs = validateRoot(root);
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe(
      join(root, "demo/2026-09-01/overrides/feat.example.yaml"),
    );
  });
});

describe("targets in failed releases [DATA-012]", () => {
  const patchX = override("feat.x", "OVERRIDE_OP_PATCH", {
    entity: patchEntity("feat.x"),
    mask: "feat.level",
  });

  it("a failed release A plus a valid override in B gives exactly one error, against A's file", () => {
    const root = tempRoot(
      withOverrides({
        "demo/2026-01-01/entities/feat/feat.x.yaml": `${ENTITY("feat.x")}bogus: 1\n`,
        [`${OVR}/feat.x.yaml`]: patchX,
      }),
    );
    const errs = validateRoot(root);
    expect(errs).toHaveLength(1);
    expect(errs[0]!.path).toBe(
      join(root, "demo/2026-01-01/entities/feat/feat.x.yaml"),
    );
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
    expect(errs[0]!.path).toBe(
      join(root, "demo/2026-01-01/entities/feat/feat.x.yaml"),
    );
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
    const bad = override("feat.x", "OVERRIDE_OP_PATCH", {
      entity: patchEntity("feat.x"),
      mask: "nope",
    });
    const order = orderReleases(
      loadRoot(tempRoot(withOverrides({ [`${OVR}/feat.x.yaml`]: bad })))
        .sources,
    ).order;
    const plain = foldReleases(order).errors.map((e) => e.message);
    expect(plain).toEqual([
      "override target `feat.x` is not defined as of release `demo@2026-06-01`",
      "fieldMask path `nope` `nope` does not exist on Entity",
    ]);
    const tainted = foldReleases(order, new Set(["feat.x"])).errors.map(
      (e) => e.message,
    );
    expect(tainted).toEqual([
      "fieldMask path `nope` `nope` does not exist on Entity",
    ]);
  });
});

describe("applyPatch [DATA-012]", () => {
  const target = {
    feat: { level: 1, category: "FEAT_CATEGORY_GENERAL" },
    name: "A",
  };

  it("copies only masked paths", () => {
    const out = applyPatch(
      target,
      { feat: { level: 2 }, name: "B" },
      "feat.level",
    );
    expect(out).toEqual({
      feat: { level: 2, category: "FEAT_CATEGORY_GENERAL" },
      name: "A",
    });
    expect(target.feat.level).toBe(1);
  });

  it("deletes a masked path absent from the patch", () => {
    const out = applyPatch(target, { feat: { level: 2 } }, "feat.level,name");
    expect(out).toEqual({
      feat: { level: 2, category: "FEAT_CATEGORY_GENERAL" },
    });
    expect(applyPatch(target, {}, "feat.category")).toEqual({
      feat: { level: 1 },
      name: "A",
    });
  });
});

describe("PATCH provenance [DATA-019]", () => {
  const prov = (mask: string): string[] =>
    overrideErrors({
      [`${OVR}/feat.example.yaml`]: override(
        "feat.example",
        "OVERRIDE_OP_PATCH",
        {
          entity: patchEntity(
            "feat.example",
            'feat: { level: 2 }\nprovenance: { sourceId: other, releaseDate: "2026-06-01" }',
          ),
          mask,
        },
      ),
    });

  it("a mismatched provenance fails only when provenance is in the mask", () => {
    expect(prov("feat.level")).toEqual([]);
    expect(prov("feat.level,provenance")).toEqual([
      "provenance.sourceId `other` does not match source `demo`",
    ]);
  });

  it("checks only the provenance fields the mask copies", () => {
    const stale = (mask: string): string[] =>
      overrideErrors({
        [`${OVR}/feat.example.yaml`]: override(
          "feat.example",
          "OVERRIDE_OP_PATCH",
          {
            entity: patchEntity(
              "feat.example",
              'provenance: { sourceId: stale, releaseDate: "2026-01-01", page: 5 }',
            ),
            mask,
          },
        ),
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
        [`${OVR}/feat.x.yaml`]: override("feat.x", "OVERRIDE_OP_PATCH", {
          entity: patchEntity("feat.x", "feat: { level: 5 }"),
          mask: "feat.level",
        }),
        "demo/2026-09-01/release.yaml": RELEASE("2026-09-01"),
        "demo/2026-09-01/entities/feat/feat.x.yaml": ENTITY("feat.x", {
          date: "2026-09-01",
        }),
      }),
      "demo/2026-01-01/entities/feat/feat.x.yaml": ENTITY("feat.x"),
    });
    const { order, errors: orderErrors } = orderReleases(
      loadRoot(root).sources,
    );
    expect(orderErrors).toEqual([]);
    const { snapshots, final, errors } = foldReleases(order);
    expect(errors).toEqual([]);
    expect([...snapshots.keys()]).toEqual([
      "demo@2026-01-01",
      "demo@2026-06-01",
      "demo@2026-09-01",
    ]);
    expect(final.get("feat.x")!.path).toBe(
      join(root, "demo/2026-09-01/entities/feat/feat.x.yaml"),
    );
    const b = snapshots.get("demo@2026-06-01")!.get("feat.x")!;
    expect((b.json.feat as { level: number }).level).toBe(5);
    expect(b.path).toBe(join(root, OVR, "feat.x.yaml"));
    expect(
      (
        snapshots.get("demo@2026-01-01")!.get("feat.x")!.json.feat as {
          level: number;
        }
      ).level,
    ).toBe(1);
    expect(final.has("feat.example")).toBe(true);
  });

  it("REMOVE drops the entity from later snapshots", () => {
    const root = tempRoot(
      withOverrides({
        [`${OVR}/feat.example.yaml`]: override(
          "feat.example",
          "OVERRIDE_OP_REMOVE",
        ),
      }),
    );
    const { snapshots, final } = foldReleases(
      orderReleases(loadRoot(root).sources).order,
    );
    expect(snapshots.get("demo@2026-01-01")!.has("feat.example")).toBe(true);
    expect(final.has("feat.example")).toBe(false);
  });
});

// A core source that defines the trait every test feat carries, so every other source implies it (DATA-011).
const R = "SOURCE_KIND_RULEBOOK";
const CORE = {
  ...sourceTree("core", R, [["2020-01-01"]], { core: true }),
  "core/2020-01-01/entities/trait/trait.general.yaml": ENTITY("trait.general", {
    date: "2020-01-01",
  }).replace("sourceId: demo", "sourceId: core"),
  "../reserved-terms.yaml": "[]\n",
};
const entityIn = (source: string, id: string, date: string): string =>
  ENTITY(id, { date }).replace("sourceId: demo", `sourceId: ${source}`);
/** A source with one release at `date` that defines `defines` and overrides `overrides` (REPLACE). */
const sourceAt = (
  id: string,
  date: string,
  relations: Relations,
  {
    defines = [],
    overrides = [],
    kind = R,
  }: { defines?: string[]; overrides?: string[]; kind?: string } = {},
): Record<string, string> => ({
  ...sourceTree(id, kind, [[date]], relations),
  ...Object.fromEntries(
    defines.map((e) => [
      `${id}/${date}/entities/feat/${e}.yaml`,
      entityIn(id, e, date),
    ]),
  ),
  ...Object.fromEntries(
    overrides.map((e) => [
      `${id}/${date}/overrides/${e}.yaml`,
      override(e, "OVERRIDE_OP_REPLACE", { entity: entityIn(id, e, date) }),
    ]),
  ),
});
const run = (files: Record<string, string>) => {
  const root = tempRoot({ ...CORE, ...files });
  const errors = validateRoot(root).map((e) => ({
    path: e.path.slice(root.length + 1),
    message: e.message,
  }));
  const { final } = foldReleases(orderReleases(loadRoot(root).sources).order);
  /** The provenance of the entity's last writer (a define or an override); the owner shows only through which defines collide. */
  const writerOf = (id: string): string => {
    const p = final.get(id)?.json.provenance as
      { sourceId?: unknown; releaseDate?: unknown } | undefined;
    return `${String(p?.sourceId)}@${String(p?.releaseDate)}`;
  };
  const ownerOf = (id: string): unknown => writerOf(id).split("@")[0];
  return { errors, ownerOf, writerOf };
};

describe("same-id defines across sources [DATA-026]", () => {
  it("an unrelated source defining an existing id fails, and the entity stays as it was", () => {
    const { errors, ownerOf } = run({
      ...sourceAt("a", "2026-01-01", {}, { defines: ["feat.x"] }),
      ...sourceAt("b", "2026-06-01", {}, { defines: ["feat.x"] }),
    });
    expect(errors).toEqual([
      {
        path: "b/2026-06-01/entities/feat/feat.x.yaml",
        message:
          "`feat.x` is already defined by `a` (release `a@2026-01-01`), which `b` doesn't revise; this definition is ignored",
      },
    ]);
    expect(ownerOf("feat.x")).toBe("a");
  });

  it("the owner's own later release replaces the entity, with no collision", () => {
    const { errors, writerOf } = run({
      ...sourceTree("a", R, [["2026-01-01"], ["2026-06-01"]]),
      "a/2026-01-01/entities/feat/feat.x.yaml": entityIn(
        "a",
        "feat.x",
        "2026-01-01",
      ),
      "a/2026-06-01/entities/feat/feat.x.yaml": entityIn(
        "a",
        "feat.x",
        "2026-06-01",
      ),
    });
    expect(errors).toEqual([]);
    expect(writerOf("feat.x")).toBe("a@2026-06-01");
  });

  it("a source that requires the owner still collides", () => {
    const { errors } = run({
      ...sourceAt("a", "2026-01-01", {}, { defines: ["feat.x"] }),
      ...sourceAt(
        "b",
        "2026-06-01",
        { requires: ["a"] },
        { defines: ["feat.x"] },
      ),
    });
    expect(errors.map((e) => e.path)).toEqual([
      "b/2026-06-01/entities/feat/feat.x.yaml",
    ]);
  });

  it("a source that revises the owner, directly or transitively, replaces the entity", () => {
    const { errors, ownerOf } = run({
      ...sourceAt("a", "2026-01-01", {}, { defines: ["feat.x", "feat.y"] }),
      ...sourceAt(
        "b",
        "2027-01-01",
        { revises: ["a"] },
        { defines: ["feat.x"] },
      ),
      ...sourceAt(
        "c",
        "2028-01-01",
        { revises: ["b"] },
        { defines: ["feat.y"] },
      ),
    });
    expect(errors).toEqual([]);
    expect(ownerOf("feat.x")).toBe("b");
    expect(ownerOf("feat.y")).toBe("c");
  });

  it("a later printing of a revised book can't overwrite the remaster", () => {
    const { errors, ownerOf } = run({
      ...sourceTree("a", R, [["2026-01-01"], ["2031-01-01"]]),
      "a/2026-01-01/entities/feat/feat.x.yaml": entityIn(
        "a",
        "feat.x",
        "2026-01-01",
      ),
      "a/2031-01-01/entities/feat/feat.x.yaml": entityIn(
        "a",
        "feat.x",
        "2031-01-01",
      ),
      ...sourceAt(
        "b",
        "2030-01-01",
        { revises: ["a"] },
        { defines: ["feat.x"] },
      ),
    });
    expect(errors).toEqual([
      {
        path: "a/2031-01-01/entities/feat/feat.x.yaml",
        message:
          "`feat.x` is already defined by `b` (release `b@2030-01-01`), which `a` doesn't revise; this definition is ignored",
      },
    ]);
    expect(ownerOf("feat.x")).toBe("b");
  });

  it("a removed entity keeps its owner, so an unrelated define of its id still collides", () => {
    const { errors } = run({
      ...sourceTree("a", R, [["2026-01-01"], ["2026-06-01"]]),
      "a/2026-01-01/entities/feat/feat.x.yaml": entityIn(
        "a",
        "feat.x",
        "2026-01-01",
      ),
      "a/2026-06-01/overrides/feat.x.yaml": override(
        "feat.x",
        "OVERRIDE_OP_REMOVE",
      ),
      ...sourceAt("b", "2027-01-01", {}, { defines: ["feat.x"] }),
    });
    expect(errors.map((e) => e.path)).toEqual([
      "b/2027-01-01/entities/feat/feat.x.yaml",
    ]);
  });
});

describe("override scope [DATA-027]", () => {
  const E = "SOURCE_KIND_ERRATA";
  const F = "SOURCE_KIND_FAQ";

  it("an override of an entity owned by an unrelated source fails and isn't applied", () => {
    const { errors, ownerOf } = run({
      ...sourceAt("a", "2026-01-01", {}, { defines: ["feat.x"] }),
      ...sourceAt(
        "b",
        "2026-06-01",
        { requires: ["a"] },
        { overrides: ["feat.x"] },
      ),
    });
    expect(errors).toEqual([
      {
        path: "b/2026-06-01/overrides/feat.x.yaml",
        message:
          "override of `feat.x` is out of scope: `feat.x` belongs to `a`, which `b` neither is, amends nor revises; it is not applied",
      },
    ]);
    expect(ownerOf("feat.x")).toBe("a");
  });

  it("a FAQ and then an errata overriding one core entity both apply", () => {
    const { errors, ownerOf } = run({
      "core/2020-01-01/entities/feat/feat.x.yaml": entityIn(
        "core",
        "feat.x",
        "2020-01-01",
      ),
      ...sourceAt(
        "faq",
        "2026-01-01",
        { amends: "core" },
        { overrides: ["feat.x"], kind: F },
      ),
      ...sourceAt(
        "errata",
        "2026-06-01",
        { amends: "core" },
        { overrides: ["feat.x"], kind: E },
      ),
    });
    expect(errors).toEqual([]);
    expect(ownerOf("feat.x")).toBe("errata");
  });

  it("an override doesn't change the owner: the owner's later define still replaces, and an unrelated define still collides with it", () => {
    const { errors, writerOf } = run({
      ...sourceTree("core", R, [["2020-01-01"], ["2027-01-01"]], {
        core: true,
      }),
      "core/2020-01-01/entities/feat/feat.x.yaml": entityIn(
        "core",
        "feat.x",
        "2020-01-01",
      ),
      ...sourceAt(
        "errata",
        "2026-06-01",
        { amends: "core" },
        { overrides: ["feat.x"], kind: E },
      ),
      "core/2027-01-01/entities/feat/feat.x.yaml": entityIn(
        "core",
        "feat.x",
        "2027-01-01",
      ),
      ...sourceAt("b", "2028-01-01", {}, { defines: ["feat.x"] }),
    });
    expect(errors).toEqual([
      {
        path: "b/2028-01-01/entities/feat/feat.x.yaml",
        message:
          "`feat.x` is already defined by `core` (release `core@2027-01-01`), which `b` doesn't revise; this definition is ignored",
      },
    ]);
    expect(writerOf("feat.x")).toBe("core@2027-01-01");
  });

  it("a remaster overrides the entities of a source it revises, directly or transitively", () => {
    const { errors } = run({
      ...sourceAt("a", "2026-01-01", {}, { defines: ["feat.x"] }),
      ...sourceAt("b", "2027-01-01", { revises: ["a"] }),
      // `c` requires `a` too, so its REPLACE target is in its own selection (DATA-011).
      ...sourceAt(
        "c",
        "2028-01-01",
        { revises: ["b"], requires: ["a"] },
        { overrides: ["feat.x"] },
      ),
    });
    expect(errors).toEqual([]);
  });

  it("an errata of a revised source doesn't overwrite the remaster's entity", () => {
    const { errors, ownerOf } = run({
      ...sourceAt("a", "2026-01-01", {}, { defines: ["feat.x"] }),
      ...sourceAt(
        "b",
        "2027-01-01",
        { revises: ["a"] },
        { defines: ["feat.x"] },
      ),
      ...sourceAt(
        "e",
        "2028-01-01",
        { amends: "a" },
        { overrides: ["feat.x"], kind: E },
      ),
    });
    expect(errors).toEqual([
      {
        path: "e/2028-01-01/overrides/feat.x.yaml",
        message:
          "override of `feat.x` is out of scope: `feat.x` belongs to `b`, which `e` neither is, amends nor revises; it is not applied",
      },
    ]);
    expect(ownerOf("feat.x")).toBe("b");
  });
});
