// SPDX-License-Identifier: Apache-2.0
import { entitySlug } from "../entity-slug.ts";
import { type DraftType, isPrintedAs } from "./record.ts";

export const TRAIT: DraftType = {
  name: "trait",
  field: "trait",
  labels: {},
  /** The glossary and each section of equipment traits define a trait on their own; the definitions make one record. */
  select: (entries) => [
    ...Map.groupBy(
      entries.filter((entry) => isPrintedAs(entry, "trait")),
      ({ name }) => entitySlug(name),
    ).values(),
  ],
  body: () => ({}),
};
