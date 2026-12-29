// SPDX-License-Identifier: Apache-2.0
import {
  type DescField,
  type DescMessage,
  getOption,
  ScalarType,
} from "@bufbuild/protobuf";
import {
  field as fieldRules,
  message as messageRules,
} from "@goodmustache/sf2e-schema/ts/buf/validate/validate_pb.js";
import { describe, expect, it } from "vitest";
import { escapeRegExp } from "../../scripts/cli.mjs";
import {
  FIELD_ENTRIES,
  MIN_ITEMS,
  presenceErrors,
  REQUIRED_FIELDS,
} from "../presence.ts";
import { allMessages, BODY_MEMBERS, messageDesc } from "../schema.ts";

/** A minimal JSON value for `desc` that sets exactly its required fields (recursively). */
function sample(desc: DescMessage, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of REQUIRED_FIELDS[desc.name] ?? []) {
    const field = desc.fields.find((f) => f.jsonName === name);
    if (field) out[name] = valueFor(field, depth);
    else {
      const member = desc.oneofs.find((o) => o.name === name)!.fields[0]!;
      out[member.jsonName] = valueFor(member, depth);
    }
  }
  return out;
}

function valueFor(f: DescField, depth: number): unknown {
  switch (f.fieldKind) {
    case "scalar":
      return f.scalar === ScalarType.STRING ? "x" : 1;
    case "enum":
      return f.enum.values.find((v) => v.number !== 0)!.name;
    case "message":
      return depth > 6 ? {} : sample(f.message, depth + 1);
    case "list":
      if (f.listKind === "message") return [sample(f.message, depth + 1)];
      if (f.listKind === "enum") {
        const min = MIN_ITEMS[`${f.parent.name}.${f.jsonName}`] ?? 1;
        return f.enum.values
          .filter((v) => v.number !== 0)
          .slice(0, min)
          .map((v) => v.name);
      }
      return ["x"];
    default:
      throw new Error(`unsupported field kind for ${f.name}`);
  }
}

/** The JSON key to delete for a required name (a oneof's sampled member). */
function keyFor(desc: DescMessage, name: string): string {
  return desc.fields.some((f) => f.jsonName === name)
    ? name
    : desc.oneofs.find((o) => o.name === name)!.fields[0]!.jsonName;
}

const ENTRIES = Object.entries(REQUIRED_FIELDS).flatMap(([msg, fields]) =>
  fields.map((f) => [msg, f] as const),
);

describe("presence table", () => {
  it("[DATA-002] every entry names a real message and a real field or oneof of it", () => {
    for (const [msg, name] of ENTRIES) {
      const desc = messageDesc(msg);
      const known =
        desc.fields.some((f) => f.jsonName === name) ||
        desc.oneofs.some((o) => o.name === name);
      expect(known, `${msg}.${name}`).toBe(true);
    }
  });

  it("[DATA-002] a sample with every required field set has no presence errors", () => {
    for (const msg of Object.keys(REQUIRED_FIELDS))
      expect(presenceErrors(msg, sample(messageDesc(msg))), msg).toEqual([]);
  });

  it.each(ENTRIES)("[DATA-002] %s.%s is reported when unset", (msg, name) => {
    const desc = messageDesc(msg);
    const json = sample(desc);
    delete json[keyFor(desc, name)];
    const errors = presenceErrors(msg, json, { label: "x" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      new RegExp(
        `^x is missing required field \`${escapeRegExp(name)}\`( \\(one member of the oneof must be set\\))?$`,
      ),
    );
  });

  it("[DATA-002] an empty string or an empty list counts as unset", () => {
    const entity = sample(messageDesc("Entity"));
    expect(presenceErrors("Entity", { ...entity, name: "" })).toEqual([
      "entity is missing required field `name`",
    ]);
    expect(presenceErrors("Entity", { ...entity, text: [] })).toEqual([
      "entity is missing required field `text`",
    ]);
  });

  it("[DATA-002] a number set to 0 is present, and an unset one is missing", () => {
    const slots = sample(messageDesc("SpellSlots"));
    expect(presenceErrors("SpellSlots", { ...slots, rank: 0 })).toEqual([]);
    delete slots["rank"];
    expect(presenceErrors("SpellSlots", slots, { label: "x" })).toEqual([
      "x is missing required field `rank`",
    ]);
  });

  it("[DATA-002] nested messages are walked, with the JSON path", () => {
    const entity = {
      id: "feat.a",
      name: "A",
      text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown: "x" }],
      provenance: { sourceId: "demo" },
      feat: {},
    };
    expect(presenceErrors("Entity", entity)).toEqual([
      "entity is missing required field `provenance.releaseDate`",
      "entity is missing required field `feat.category`",
    ]);
  });

  it("[DATA-002] `except` leaves a field to another rule", () => {
    const entity = sample(messageDesc("Entity"));
    delete entity[keyFor(messageDesc("Entity"), "body")];
    expect(
      presenceErrors("Entity", entity, { except: new Set(["Entity.body"]) }),
    ).toEqual([]);
  });
});

describe("minimum sizes", () => {
  const deity = (divineAttributes: string[]): Record<string, unknown> => {
    const entity = sample(messageDesc("Entity"));
    delete entity[keyFor(messageDesc("Entity"), "body")];
    return {
      ...entity,
      deity: { divineAttributes, divineSkillIds: ["skill.x"] },
    };
  };
  it("[DATA-020] deity.divineAttributes needs two attributes", () => {
    const errors = (attrs: string[]): string[] =>
      presenceErrors("Entity", deity(attrs), {
        except: new Set(["Entity.body"]),
      });
    expect(errors(["ATTRIBUTE_STRENGTH"])).toEqual([
      "entity needs at least 2 items in `deity.divineAttributes`",
    ]);
    expect(errors(["ATTRIBUTE_STRENGTH", "ATTRIBUTE_WISDOM"])).toEqual([]);
  });
  it("[DATA-020] an empty list is reported as missing, not as too small", () => {
    expect(
      presenceErrors("Entity", deity([]), { except: new Set(["Entity.body"]) }),
    ).toEqual(["entity is missing required field `deity.divineAttributes`"]);
  });
  it("[DATA-020] every size entry is a required whole-entity field, and its bundle rule asks for that size", () => {
    const rules = getOption(
      messageDesc("ReleaseBundle").fields.find((f) => f.name === "entities")!,
      fieldRules,
    ).type;
    const cels = rules.case === "repeated" ? rules.value.items!.cel : [];
    for (const [entry, min] of Object.entries(MIN_ITEMS)) {
      const [msg, name] = entry.split(".") as [string, string];
      expect(REQUIRED_FIELDS[msg], entry).toContain(name);
      expect(FIELD_ENTRIES.has(entry), entry).toBe(false);
      const proto = messageDesc(msg).fields.find(
        (f) => f.jsonName === name,
      )!.name;
      const rule = cels.find(
        (c) =>
          c.id.endsWith(`_${proto}`) &&
          c.expression.includes(`.${proto}) >= ${min}`),
      );
      expect(rule, entry).toBeDefined();
    }
  });
});

describe("the presence table matches the pinned schema", () => {
  const suffixes = (ids: string[], prefix: string): string[] =>
    ids
      .filter((id) => id.startsWith(prefix))
      .map((id) => id.slice(prefix.length))
      .sort();

  /** The CEL rule id suffix of a whole-entity entry: `name`, `provenance_source_id`, `feat_category`. */
  const suffixOf = (msg: string, name: string): string => {
    const proto =
      messageDesc(msg).fields.find((f) => f.jsonName === name)?.name ?? name;
    if (msg === "Entity") return proto;
    const member = BODY_MEMBERS.find(
      (m) =>
        messageDesc("Entity").fields.find((f) => f.name === m.proto)!.message!
          .name === msg,
    );
    return `${member?.proto ?? "provenance"}_${proto}`;
  };
  const container = ENTRIES.filter(
    ([msg, name]) => !FIELD_ENTRIES.has(`${msg}.${name}`),
  )
    .map(([msg, name]) => suffixOf(msg, name))
    .sort();

  it("[DATA-020] the field entries are exactly the fields marked required", () => {
    const marked = allMessages().flatMap((m) =>
      m.fields
        .filter((f) => getOption(f, fieldRules).required)
        .map((f) => `${m.name}.${f.jsonName}`),
    );
    expect([...FIELD_ENTRIES].sort()).toEqual(marked.sort());
  });

  it("[DATA-020] the whole-entity entries are exactly the bundle entity rules", () => {
    const rules = getOption(
      messageDesc("ReleaseBundle").fields.find((f) => f.name === "entities")!,
      fieldRules,
    ).type;
    const ids =
      rules.case === "repeated" ? rules.value.items!.cel.map((c) => c.id) : [];
    expect(suffixes(ids, "release_bundle.entity_")).toEqual(container);
  });

  it("[DATA-020] the whole-entity entries are exactly the REPLACE override rules", () => {
    const ids = getOption(messageDesc("Override"), messageRules).cel.map(
      (c) => c.id,
    );
    expect(suffixes(ids, "override.replace_entity_")).toEqual(container);
  });

  it("[DATA-020] no whole-entity message is inside a list or map, so the walk can skip those", () => {
    const seen = new Set<string>();
    const inside: string[] = [];
    const visit = (m: DescMessage, inList: boolean): void => {
      const key = `${m.typeName} ${inList}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (
        inList &&
        (REQUIRED_FIELDS[m.name] ?? []).some(
          (f) => !FIELD_ENTRIES.has(`${m.name}.${f}`),
        )
      )
        inside.push(m.name);
      for (const f of m.fields)
        if (f.message)
          visit(
            f.message,
            inList || f.fieldKind === "list" || f.fieldKind === "map",
          );
    };
    visit(messageDesc("Entity"), false);
    expect(inside).toEqual([]);
  });
});
