// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf, isBoxed } from "../corpus-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { type DraftType, isPrintedAs } from "./record.ts";

const LIST = "List of Conditions";

/** A condition stands directly below the list; the list's other headings are over boxes. */
const isListed = (entry: CorpusEntry): boolean =>
  entry.type === undefined &&
  headingsOf(entry).at(-2) === LIST &&
  !isBoxed(entry);

export const CONDITION: DraftType = {
  name: "condition",
  field: "condition",
  labels: {},
  select: (entries) => {
    const listed = entries.filter(isListed);
    const names = new Set(listed.map(({ name }) => entitySlug(name)));
    return [
      ...listed,
      ...entries.filter(
        (entry) =>
          isPrintedAs(entry, "condition") && !names.has(entitySlug(entry.name)),
      ),
    ].map((entry) => [entry]);
  },
  body: ({ entry, markdown }) => {
    const name = entry.name.toLowerCase();
    const text = markdown.toLowerCase();
    const highest = text.split(`reaches ${name} `)[1]?.match(/^\d+/)?.[0];
    const overridden = text.split(" overrides ")[1]?.split(".")[0];
    return {
      ...(text.includes("includes a value") ||
      text.includes(`${name} value`) ||
      text.includes(`${name} condition value`)
        ? { hasValue: true }
        : {}),
      ...(highest === undefined ? {} : { maxValue: Number(highest) }),
      ...(overridden === undefined
        ? {}
        : {
            overrides: overridden
              .split(/, (?:and )?| and /)
              .map((other) => `condition.${entitySlug(other)}`),
          }),
    };
  },
};
