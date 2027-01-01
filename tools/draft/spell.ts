// SPDX-License-Identifier: Apache-2.0
import { costOf, type DraftType, isPrintedAs } from "./record.ts";

export const SPELL: DraftType = {
  name: "spell",
  field: "spell",
  labels: {
    Traditions: "field",
    Cast: "field",
    Access: "text",
    Area: "text",
    Cost: "text",
    Defense: "text",
    Duration: "text",
    Range: "text",
    Requirements: "text",
    Target: "text",
    Targets: "text",
    Trigger: "text",
  },
  select: (entries) =>
    entries
      .filter((entry) => isPrintedAs(entry, "spell"))
      .map((entry) => [entry]),
  body: ({ entry, actions, traits, fields }, { todo }) => {
    const icons = costOf(actions);
    const line = fields.get("Cast");
    if (icons !== undefined && line !== undefined)
      todo.push(`icons and a Cast line: ${line.id}`);
    const cast =
      icons ??
      (line && { kind: "ACTION_KIND_ACTIVITY", activityText: line.text });
    if (cast === undefined) todo.push("no cast");
    const traditions = fields.get("Traditions")?.text.split(/, (?:and )?/);
    return {
      rank: Number(entry.level),
      ...(traditions && {
        traditions: traditions.map((name) => `tradition.${name.toLowerCase()}`),
      }),
      ...(cast && { cast }),
      ...(entry.type === "CANTRIP" || traits.includes("cantrip")
        ? { cantrip: true }
        : {}),
    };
  },
};
