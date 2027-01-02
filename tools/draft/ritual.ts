// SPDX-License-Identifier: Apache-2.0
import { type DraftType, isPrintedAs, labelled } from "./record.ts";

export const RITUAL: DraftType = {
  name: "ritual",
  field: "ritual",
  labels: {
    Cast: "field",
    Cost: "field",
    Requirements: "field",
    "Secondary Casters": "field",
    "Primary Check": "field",
    "Secondary Checks": "field",
    Area: "text",
    Duration: "text",
    Range: "text",
    Target: "text",
    Targets: "text",
  },
  select: (entries) =>
    entries
      .filter((entry) => isPrintedAs(entry, "ritual"))
      .map((entry) => [entry]),
  body: ({ entry, fields }, context) => {
    const { entries, todo } = context;
    const cast = fields.get("Cast");
    if (cast === undefined) todo.push("no cast");
    if (!fields.has("Primary Check")) todo.push("no primary check");
    const casters = fields.get("Secondary Casters");
    if (casters !== undefined && !/^\d+$/.test(casters.text))
      todo.push(`casters with a condition: ${casters.id}`);
    const cost = fields.get("Cost")?.text ?? "";
    for (const { name, blocks } of entries)
      if (cost.includes(name))
        for (const { id, kind } of blocks)
          if (kind === "table") todo.push(`cost in a table: ${id}`);
    return {
      rank: Number(entry.level),
      ...(cast && {
        cast: { kind: "ACTION_KIND_ACTIVITY", activityText: cast.text },
      }),
      ...labelled(context, "cost", "Cost"),
      ...labelled(context, "requirements", "Requirements"),
      ...labelled(context, "secondaryCasters", "Secondary Casters"),
      ...labelled(context, "primaryCheck", "Primary Check"),
      ...labelled(context, "secondaryChecks", "Secondary Checks"),
    };
  },
};
