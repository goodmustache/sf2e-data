import { describe, expect, it } from "vitest";
import { BODY_MEMBERS, bodyMemberOf, checkMessage, enumDesc, messageDesc, schemaVersion } from "../schema.ts";

const validSource = {
  id: "test-source",
  title: "Test Source",
  kind: "SOURCE_KIND_RULEBOOK",
  license: "LICENSE_ORIGINAL",
};

describe("schema layers", () => {
  it("[DATA-017] schemaVersion is the pinned 0.1.0", () => {
    expect(schemaVersion()).toBe("0.1.0");
  });

  it("accepts a valid Source", () => {
    expect(checkMessage("Source", validSource)).toEqual([]);
  });

  it("[DATA-007] strict schema rejects an unprefixed enum", () => {
    const problems = checkMessage("Source", { ...validSource, kind: "RULEBOOK" });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toContain("kind");
    expect(problems.join("\n")).toContain("SOURCE_KIND_RULEBOOK");
  });

  it("[DATA-007] strict schema rejects the Phase-0 type and level fields", () => {
    const base = { id: "feat.toughness", name: "Toughness", feat: {} };
    expect(checkMessage("Entity", base)).toEqual([]);
    expect(checkMessage("Entity", { ...base, type: "feat" }).join("\n")).toContain("type");
    expect(checkMessage("Entity", { ...base, level: 1 }).join("\n")).toContain("level");
  });

  it("[DATA-008] fromJson rejects a double-set body", () => {
    const problems = checkMessage("Entity", { id: "feat.toughness", feat: {}, item: {} });
    expect(problems).toHaveLength(1);
  });

  it("[DATA-009] protovalidate rejects an empty required oneof", () => {
    const problems = checkMessage("Entity", {
      id: "feat.toughness",
      feat: {},
      effects: [{ id: "e", activation: "ACTIVATION_PASSIVE" }],
    });
    expect(problems.length).toBeGreaterThan(0);
  });

  it("[DATA-009] protovalidate rejects a REPLACE override whose entity has no body", () => {
    const problems = checkMessage("Override", {
      targetId: "feat.toughness",
      op: "OVERRIDE_OP_REPLACE",
      entity: { id: "feat.toughness" },
    });
    expect(problems.length).toBeGreaterThan(0);
  });

  it("resolves descriptors", () => {
    expect(messageDesc("Entity").typeName).toBe("sf2e.v1.Entity");
    expect(enumDesc("SourceKind").typeName).toBe("sf2e.v1.SourceKind");
  });

  it("BODY_MEMBERS has 20 members including class-feature", () => {
    expect(BODY_MEMBERS).toHaveLength(20);
    const cf = BODY_MEMBERS.find((m) => m.proto === "class_feature");
    expect(cf).toEqual({ json: "classFeature", proto: "class_feature", prefix: "class-feature" });
  });

  it("bodyMemberOf finds the set member", () => {
    expect(bodyMemberOf({ id: "x.y", classFeature: {} })).toBe("classFeature");
    expect(bodyMemberOf({ id: "x.y" })).toBeUndefined();
  });
});
