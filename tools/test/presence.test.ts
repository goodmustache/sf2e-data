// SPDX-License-Identifier: Apache-2.0
import { type DescField, type DescMessage, ScalarType } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { presenceErrors, REQUIRED_FIELDS } from "../presence.ts";
import { messageDesc } from "../schema.ts";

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
    case "scalar": return f.scalar === ScalarType.STRING ? "x" : 1;
    case "enum": return f.enum.values.find((v) => v.number !== 0)!.name;
    case "message": return depth > 6 ? {} : sample(f.message, depth + 1);
    case "list":
      if (f.listKind === "message") return [sample(f.message, depth + 1)];
      if (f.listKind === "enum") return [f.enum.values.find((v) => v.number !== 0)!.name];
      return ["x"];
    default: throw new Error(`unsupported field kind for ${f.name}`);
  }
}

/** The JSON key to delete for a required name (a oneof's sampled member). */
function keyFor(desc: DescMessage, name: string): string {
  return desc.fields.some((f) => f.jsonName === name) ? name : desc.oneofs.find((o) => o.name === name)!.fields[0]!.jsonName;
}

const ENTRIES = Object.entries(REQUIRED_FIELDS).flatMap(([msg, fields]) => fields.map((f) => [msg, f] as const));

describe("presence table", () => {
  it("[DATA-002] every entry names a real message and a real field or oneof of it", () => {
    for (const [msg, name] of ENTRIES) {
      const desc = messageDesc(msg);
      const known = desc.fields.some((f) => f.jsonName === name) || desc.oneofs.some((o) => o.name === name);
      expect(known, `${msg}.${name}`).toBe(true);
    }
  });

  it("[DATA-002] a sample with every required field set has no presence errors", () => {
    for (const msg of Object.keys(REQUIRED_FIELDS)) expect(presenceErrors(msg, sample(messageDesc(msg))), msg).toEqual([]);
  });

  it.each(ENTRIES)("[DATA-002] %s.%s is reported when unset", (msg, name) => {
    const desc = messageDesc(msg);
    const json = sample(desc);
    delete json[keyFor(desc, name)];
    const errors = presenceErrors(msg, json, { label: "x" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(new RegExp(`^x is missing required field \`${name}\``));
  });

  it("[DATA-002] an empty string or an empty list counts as unset", () => {
    const entity = sample(messageDesc("Entity"));
    expect(presenceErrors("Entity", { ...entity, name: "" })).toEqual(["entity is missing required field `name`"]);
    expect(presenceErrors("Entity", { ...entity, text: [] })).toEqual(["entity is missing required field `text`"]);
  });

  it("[DATA-002] nested messages are walked, with the JSON path", () => {
    const entity = {
      ...sample(messageDesc("Entity")),
      effects: [{ activation: "ACTIVATION_PASSIVE", modifier: { selector: {}, value: { constant: 1 } } }],
      provenance: { sourceId: "demo" },
    };
    expect(presenceErrors("Entity", entity)).toEqual([
      "entity is missing required field `provenance.releaseDate`",
      "entity is missing required field `effects[0].modifier.bonusType`",
      "entity is missing required field `effects[0].modifier.selector.target`",
    ]);
  });

  it("[DATA-002] `except` leaves a field to another rule", () => {
    const entity = sample(messageDesc("Entity"));
    delete entity[keyFor(messageDesc("Entity"), "body")];
    expect(presenceErrors("Entity", entity, { except: new Set(["Entity.body"]) })).toEqual([]);
  });

  it("[DATA-012] a PATCH partial needs only `id`, and is checked fully only at or below its mask", () => {
    expect(presenceErrors("Entity", { id: "feat.a" }, { partial: true, mask: "name" })).toEqual([]);
    expect(presenceErrors("Entity", { name: "A" }, { partial: true, mask: "name" })).toEqual(["entity is missing required field `id`"]);
    // `feat.level` reaches into FeatBody without replacing it: FeatBody's own required `category` is not demanded.
    expect(presenceErrors("Entity", { id: "feat.a", feat: { level: 2 } }, { partial: true, mask: "feat.level" })).toEqual([]);
    // At a mask leaf that is a body message or `Provenance`, that message's own required fields are
    // left to the patched result (whole-entity check); messages nested inside it are checked fully.
    expect(presenceErrors("Entity", { id: "feat.a", provenance: { page: 5 } }, { partial: true, mask: "provenance" })).toEqual([]);
    expect(presenceErrors("Entity", { id: "feat.a", feat: { level: 3 } }, { partial: true, mask: "feat" })).toEqual([]);
    expect(presenceErrors("Entity", { id: "feat.a", feat: { level: 3, actionCost: {} } }, { partial: true, mask: "feat" })).toEqual([
      "entity is missing required field `feat.actionCost.kind`",
    ]);
    expect(presenceErrors("Entity", { id: "feat.a", feat: { actionCost: {} } }, { partial: true, mask: "feat.actionCost" })).toEqual([
      "entity is missing required field `feat.actionCost.kind`",
    ]);
    // Other leaves are whole: a masked list of text blocks or effects carries complete items.
    expect(presenceErrors("Entity", { id: "feat.a", text: [{ origin: "TEXT_ORIGIN_ORIGINAL" }] }, { partial: true, mask: "text" })).toEqual([
      "entity is missing required field `text[0].markdown`",
    ]);
    // Fields outside the mask never reach the result and are not checked.
    expect(presenceErrors("Entity", { id: "feat.a", provenance: {} }, { partial: true, mask: "name" })).toEqual([]);
  });

  it("[DATA-012] an Override's entity is whole for REPLACE and partial (by its fieldMask) for PATCH", () => {
    expect(presenceErrors("Override", { targetId: "feat.a", op: "OVERRIDE_OP_REPLACE", entity: { id: "feat.a", feat: {} } })).toEqual([
      "override is missing required field `entity.name`",
      "override is missing required field `entity.text`",
      "override is missing required field `entity.provenance`",
      "override is missing required field `entity.feat.category`",
    ]);
    expect(presenceErrors("Override", { targetId: "feat.a", op: "OVERRIDE_OP_PATCH", fieldMask: "name", entity: { id: "feat.a", name: "B" } })).toEqual([]);
    expect(presenceErrors("Override", { op: "OVERRIDE_OP_PATCH", fieldMask: "text", entity: { id: "feat.a", text: [{ origin: "TEXT_ORIGIN_ORIGINAL" }] } })).toEqual([
      "override is missing required field `targetId`",
      "override is missing required field `entity.text[0].markdown`",
    ]);
  });
});
