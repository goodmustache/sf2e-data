// SPDX-License-Identifier: Apache-2.0
// Which lines of an entry a field of the entity holds (DATA-050).
import type { CorpusEntry } from "../corpus-text.ts";
import { typesIn, versionOf } from "../entity-text.ts";
import { entitySlug } from "../entity-slug.ts";
import { type Entity, textOf } from "./compare.ts";

/** The labels of lines that no text field holds. */
const LABELS =
  /^(Traditions|Cast|Price|Usage|Bulk|Divine Attribute|Divine Sanctification|Divine Skill) /;

/** The labels on a line; none when a part of it has another start. A part in lower case goes on with the one before. */
function labelsOn(line: string): string[] {
  if (/[.!?]$/.test(line)) return [];
  const labels = line
    .split("; ")
    .filter((part, i) => i === 0 || !/^\p{Ll}/u.test(part))
    .map((part) => LABELS.exec(part)?.[1]);
  return labels.filter((label) => label !== undefined).length === labels.length
    ? (labels as string[])
    : [];
}

/** Whether the item holds all values of its line `Type …`: in a variant for a grade, else in its own fields. */
function isTypeHeld(line: string, entity: Entity, entry: CorpusEntry): boolean {
  const { grade, name, values } = versionOf(line);
  const own = typesIn(entry).find(
    (type) => entitySlug(type.name) === entitySlug(entity.name),
  );
  if (name !== "" && name !== own?.type) return false;
  const fields =
    grade === undefined ? entity.fields : entity.grades?.get(grade);
  return [...values.keys()].every(
    (label) => label === "Type" || fields?.has(label),
  );
}

/**
 * The units of an entry that a field of the entity holds, and the labels of their lines. `used` are the units that a
 * block has. A field holds one line, so `taken` keeps the labels whose line is found.
 */
export function heldIn(
  entity: Entity,
  entry: CorpusEntry,
  used: ReadonlySet<number>,
  taken: Set<string>,
): { units: Set<number>; labels: string[] } {
  const { units, fields } = textOf(entry);
  const held = new Set<number>();
  const labels: string[] = [];
  const take = (found: string[], at: number[]): void => {
    if (
      found.length === 0 ||
      !found.every((label) => entity.fields?.has(label) && !taken.has(label))
    )
      return;
    for (const label of found) taken.add(label);
    for (const i of at) held.add(i);
    labels.push(...found);
  };
  for (const { label, units: at } of fields)
    if (at.some((i) => used.has(i))) taken.add(label);
    else take([label], at);
  for (const [i, { forms, row, silent }] of units.entries()) {
    if (used.has(i) || row || silent) continue;
    const line = forms[0]!;
    if (!line.startsWith("Type ")) take(labelsOn(line), [i]);
    else if (isTypeHeld(line, entity, entry)) {
      held.add(i);
      labels.push("Type");
    }
  }
  return { units: held, labels };
}
