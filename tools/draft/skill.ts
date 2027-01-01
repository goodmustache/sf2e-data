// SPDX-License-Identifier: Apache-2.0
import { type CorpusEntry, headingsOf, isBoxed } from "../corpus-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { type DraftType, isPrintedAs } from "./record.ts";
import { attributeOf } from "./tokens.ts";

/** Rules: Starfinder Player Core › Skills › Skills */
const HEADING = /^(.+) \((\p{L}{3})\)$/u;

const attributeIn = ({ name }: CorpusEntry): string | undefined =>
  attributeOf(HEADING.exec(name)?.[2] ?? "");

const isListed = (entry: CorpusEntry): boolean =>
  entry.type === undefined &&
  !isBoxed(entry) &&
  headingsOf(entry).at(-2) === "Skills" &&
  attributeIn(entry) !== undefined;

const nameOf = ({ name }: CorpusEntry): string =>
  entitySlug(HEADING.exec(name)?.[1] ?? name);

export const SKILL: DraftType = {
  name: "skill",
  field: "skill",
  labels: {},
  select: (entries) => {
    const listed = entries.filter(isListed);
    const names = new Set(listed.map(nameOf));
    return [
      ...listed,
      ...entries.filter(
        (entry) => isPrintedAs(entry, "skill") && !names.has(nameOf(entry)),
      ),
    ].map((entry) => [entry]);
  },
  body: ({ entry }, { todo }) => {
    const attribute = attributeIn(entry);
    if (attribute === undefined) todo.push("attribute");
    return {
      ...(attribute === undefined ? {} : { attribute }),
      ...(nameOf(entry) === "lore" ? { isLoreTemplate: true } : {}),
    };
  },
};
