// SPDX-License-Identifier: Apache-2.0
// What the text check needs of an entity's record: its verbatim blocks, and which labels its fields hold.
import type { Json } from "../load.ts";
import { walkDocument } from "../reserved.ts";
import type { Entity, StoredBlock } from "./compare.ts";

/** For each entity type, the fields that hold what the book prints after a label. */
const HELD: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  feat: {
    Prerequisites: "prerequisitesText",
    Frequency: "frequency",
    Trigger: "trigger",
    Requirements: "requirements",
  },
  spell: { Traditions: "traditions", Cast: "cast" },
  ritual: {
    Cast: "cast",
    Cost: "cost",
    Requirements: "requirements",
    "Secondary Casters": "secondaryCasters",
    "Primary Check": "primaryCheck",
    "Secondary Checks": "secondaryChecks",
  },
  action: {
    Prerequisites: "prerequisitesText",
    Trigger: "trigger",
    Requirements: "requirements",
  },
  item: { Level: "level", Price: "price", Usage: "usage", Bulk: "bulk" },
  deity: {
    Edicts: "edicts",
    Anathema: "anathema",
    "Divine Attribute": "divineAttributes",
    "Divine Sanctification": "sanctification",
    "Divine Skill": "divineSkillIds",
    "Cleric Spells": "spells",
  },
  philosophy: { Edicts: "edicts", Anathema: "anathema" },
};

function labelsOf(fields: Json, held = {} as Record<string, string>) {
  const isSet = (value: unknown): boolean =>
    value !== undefined && !(Array.isArray(value) && value.length === 0);
  return new Set(
    Object.keys(held).filter((label) => isSet(fields[held[label]!])),
  );
}

/** The verbatim blocks of an entity. */
function blocksOf(data: Json): StoredBlock[] {
  const blocks: StoredBlock[] = [];
  const spells = ((data.deity as Json | undefined)?.spells ?? []) as Json[];
  walkDocument("Entity", data, {
    text: (field, markdown, block, path) => {
      const { origin, page } = block.desc.field;
      const verbatim = origin!.enum!.values.find(
        (v) => v.name === "TEXT_ORIGIN_VERBATIM_ORC",
      );
      if (block.get(origin!) !== verbatim!.number) return;
      const at = /^deity\.spells\[(\d+)\]\.note$/.exec(path)?.[1];
      blocks.push({
        path,
        field: field.split(".")[1]!,
        markdown,
        page: block.isSet(page!) ? String(block.get(page!) as number) : "",
        ...(at === undefined
          ? {}
          : { spell: String(spells[Number(at)]!.spellId) }),
      });
    },
    string: () => {},
  });
  return blocks;
}

/** The entity that a record writes. */
export function entityOf(data: Json): Entity {
  const [type, fields] = Object.entries(HELD)
    .map(([name]) => [name, data[name] as Json | undefined] as const)
    .find(([, value]) => value) ?? ["", {}];
  const variants = ((fields as Json).variants ?? []) as Json[];
  return {
    id: String(data.id),
    name: String(data.name),
    blocks: blocksOf(data),
    fields: labelsOf(fields as Json, HELD[type]),
    grades: new Map(
      variants.map((variant) => [
        String(variant.grade).replace("ITEM_GRADE_", "").toLowerCase(),
        labelsOf(variant, HELD.item),
      ]),
    ),
  };
}
