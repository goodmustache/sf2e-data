import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../../scripts/cli.mjs";
import { committedPin } from "../../test/helpers/lock.ts";
import {
  BODY_MEMBERS,
  bodyMemberOf,
  checkMessage,
  enumDesc,
  type MessageName,
  messageDesc,
  readSchemaVersion,
  schemaVersion,
} from "../schema.ts";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const EXPECTED =
  process.env.EXPECTED_SCHEMA_VERSION ??
  committedPin(join(import.meta.dirname, "..", "..")).tag.slice(1);

const validSource = {
  id: "test-source",
  title: "Test Source",
  kind: "SOURCE_KIND_RULEBOOK",
  publisher: "Test Publisher",
  license: "LICENSE_ORIGINAL",
  attribution: "Test Source",
};

describe("schema layers", () => {
  it("[DATA-017] schemaVersion is the installed schema version", () => {
    expect(schemaVersion()).toBe(EXPECTED);
  });

  const parseError = (() => {
    try {
      JSON.parse("{ nope");
    } catch (e) {
      return (e as Error).message;
    }
    return "";
  })();
  it.each([
    [
      "{ nope",
      `the schema package.json is not valid JSON: ${escapeForLog(parseError)}`,
    ],
    ["null", "the schema package.json has no version string"],
    ['{"version":1}', "the schema package.json has no version string"],
  ])(
    "[DATA-017] readSchemaVersion refuses a package.json %s",
    (text, message) => {
      const file = join(
        mkdtempSync(join(tmpdir(), "schema-pkg-")),
        "package.json",
      );
      writeFileSync(file, text);
      expect(() => readSchemaVersion(file)).toThrow(new Error(message));
    },
  );

  it("[DATA-017] readSchemaVersion reads the version string", () => {
    const ok = join(mkdtempSync(join(tmpdir(), "schema-pkg-")), "ok.json");
    writeFileSync(ok, '{"version":"9.8.7"}');
    expect(readSchemaVersion(ok)).toBe("9.8.7");
  });

  it("accepts a valid Source", () => {
    expect(checkMessage("Source", validSource)).toEqual([]);
  });

  it("[DATA-002] [DATA-007] a missing required field is reported with its JSON path, beside other problems", () => {
    const untitled: Record<string, unknown> = { ...validSource };
    delete untitled["title"];
    expect(checkMessage("Source", untitled)).toEqual([
      "source is missing required field `title`",
    ]);
    expect(checkMessage("Source", untitled, "patched source")).toEqual([
      "patched source is missing required field `title`",
    ]);
    expect(checkMessage("Source", { ...untitled, zzz: 1 }).sort()).toEqual([
      "/zzz must NOT have additional properties",
      "source is missing required field `title`",
    ]);
    expect(
      checkMessage(
        "SourceRelease",
        {
          sourceId: "demo",
          releaseDate: "2026-01-01",
          supersedes: [{ sourceId: "demo" }],
        },
        "release",
      ),
    ).toEqual([
      "release is missing required field `supersedes[0].releaseDate`",
    ]);
    const modifier = {
      selector: {},
      bonusType: "BONUS_TYPE_UNTYPED",
      value: { constant: 1 },
    };
    expect(
      checkMessage("Entity", {
        id: "feat.a",
        effects: [{ activation: "ACTIVATION_PASSIVE", modifier }],
      }),
    ).toEqual([
      "entity is missing required field `effects[0].modifier.selector.target`",
    ]);
  });

  it("[DATA-007] a rejected empty string is one error, required or not, with or without a pattern", () => {
    const empty = (
      name: Parameters<typeof checkMessage>[0],
      json: unknown,
      path: string,
      label?: string,
    ): void =>
      expect(checkMessage(name, json, label)).toEqual([
        `${label ?? name.charAt(0).toLowerCase() + name.slice(1)} field \`${path}\` must not be empty`,
      ]);
    empty("Source", { ...validSource, title: "" }, "title");
    empty("Entity", { id: "" }, "id");
    empty(
      "SourceRelease",
      { sourceId: "demo", releaseDate: "" },
      "releaseDate",
      "release",
    );
    empty(
      "Entity",
      { id: "feat.a", provenance: { sourceId: "" } },
      "provenance.sourceId",
    );
    empty(
      "Entity",
      { id: "feat.a", provenance: { releaseDate: "" } },
      "provenance.releaseDate",
      "patched entity",
    );
    empty(
      "Entity",
      { id: "subclass.a", subclass: { classId: "" } },
      "subclass.classId",
    );
    empty(
      "Entity",
      {
        id: "feat.a",
        text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown: "" }],
      },
      "text[0].markdown",
    );
    expect(checkMessage("Entity", { id: "Bad Id" })).toEqual([
      '/id must match pattern "^[a-z][a-z0-9-]*(\\.[a-z0-9][a-z0-9-]*)+$"',
    ]);
  });

  it("[DATA-007] strict schema rejects an unprefixed enum", () => {
    const problems = checkMessage("Source", {
      ...validSource,
      kind: "RULEBOOK",
    });
    expect(problems).toEqual([
      '/kind must be equal to one of the allowed values: ["SOURCE_KIND_RULEBOOK","SOURCE_KIND_ERRATA","SOURCE_KIND_FAQ","SOURCE_KIND_GUIDE","SOURCE_KIND_SCENARIO","SOURCE_KIND_ADVENTURE"]',
    ]);
  });

  it("[DATA-007] strict schema rejects the Phase-0 type and level fields", () => {
    const base = { id: "feat.toughness", name: "Toughness", feat: {} };
    expect(checkMessage("Entity", base)).toEqual([]);
    expect(checkMessage("Entity", { ...base, type: "feat" })).toEqual([
      "/type must NOT have additional properties",
    ]);
    expect(checkMessage("Entity", { ...base, level: 1 })).toEqual([
      "/level must NOT have additional properties",
    ]);
  });

  it("[DATA-008] fromJson rejects a double-set body", () => {
    const problems = checkMessage("Entity", {
      id: "feat.toughness",
      feat: {},
      item: {},
    });
    expect(problems).toHaveLength(1);
  });

  it.each<[string, string, Record<string, unknown>]>([
    ["Expr", "value", {}],
    ["Predicate", "test", {}],
    ["Effect", "kind", { activation: "ACTIVATION_PASSIVE" }],
    ["GrantEntity", "source", {}],
    ["ChoicePreset", "value", { choiceId: "c" }],
    ["PresetPick", "kind", {}],
    ["ChoiceSet", "options", {}],
    ["Immunity", "target", {}],
    ["GrantPlace", "host", {}],
    ["GrantSlot", "target", { slot: { id: "s", kind: "SLOT_KIND_STORAGE" } }],
    ["GrantHands", "amount", {}],
    ["SetSize", "to", {}],
    ["SpellcastingRef", "ref", {}],
    [
      "ModifySpellcasting",
      "change",
      { match: { kind: "SPELLCASTING_KIND_INNATE" } },
    ],
  ])("[DATA-003] %s.%s is a required oneof", (message, oneof, json) => {
    expect(checkMessage(message as MessageName, json)).toEqual([
      `${oneof}: exactly one field is required in oneof [required]`,
    ]);
  });

  it("[DATA-009] protovalidate rejects an empty required oneof", () => {
    const problems = checkMessage("Entity", {
      id: "feat.toughness",
      feat: {},
      effects: [{ id: "e", activation: "ACTIVATION_PASSIVE" }],
    });
    expect(problems.length).toBeGreaterThan(0);
  });

  it("[DATA-009] [DATA-041] a SpellGrant without a spellId needs a note and a rank", () => {
    const note = {
      origin: "TEXT_ORIGIN_ORIGINAL",
      markdown: "A made-up spell.",
    };
    const check = (json: unknown) =>
      checkMessage("SpellGrant" as MessageName, json);
    const problem = [
      expect.stringContaining("without spell_id, note and rank are set"),
    ];
    expect(check({})).toEqual(problem);
    expect(check({ note })).toEqual(problem);
    expect(check({ rank: 1 })).toEqual(problem);
    expect(check({ note, rank: 1 })).toEqual([]);
    expect(check({ spellId: "spell.a" })).toEqual([]);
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

  it("BODY_MEMBERS has 26 members including class-feature, deity, philosophy, armor-group, ritual, action and material", () => {
    expect(BODY_MEMBERS).toHaveLength(26);
    for (const name of ["ritual", "action", "material"])
      expect(BODY_MEMBERS).toContainEqual({
        json: name,
        proto: name,
        prefix: name,
      });
    expect(BODY_MEMBERS.find((m) => m.proto === "armor_group")).toEqual({
      json: "armorGroup",
      proto: "armor_group",
      prefix: "armor-group",
    });
    expect(BODY_MEMBERS.find((m) => m.proto === "deity")).toEqual({
      json: "deity",
      proto: "deity",
      prefix: "deity",
    });
    expect(BODY_MEMBERS.find((m) => m.proto === "philosophy")).toEqual({
      json: "philosophy",
      proto: "philosophy",
      prefix: "philosophy",
    });
    const cf = BODY_MEMBERS.find((m) => m.proto === "class_feature");
    expect(cf).toEqual({
      json: "classFeature",
      proto: "class_feature",
      prefix: "class-feature",
    });
  });

  it("bodyMemberOf finds the set member", () => {
    expect(bodyMemberOf({ id: "x.y", classFeature: {} })).toBe("classFeature");
    expect(bodyMemberOf({ id: "x.y" })).toBeUndefined();
  });
});
