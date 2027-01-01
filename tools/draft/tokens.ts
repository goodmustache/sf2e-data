// SPDX-License-Identifier: Apache-2.0
import { entitySlug } from "../entity-slug.ts";

/** A cell or value that prints a dash, or nothing. */
export const isBlank = (text: string): boolean => /^\s*[—–-]?\s*$/.test(text);

/** The number that `text` starts with, whatever its sign or unit. */
export function numberOf(text: string): number | undefined {
  const digits = /^[+–-]?(\d[\d,]*)/.exec(text.trim())?.[1];
  return digits === undefined ? undefined : Number(digits.replaceAll(",", ""));
}

/** `{ [field]: value }`, or nothing for a value that isn't printed or an empty list. A printed 0 is a value. */
export const unlessEmpty = (
  field: string,
  value: unknown,
): Record<string, unknown> =>
  value === undefined || (Array.isArray(value) && value.length === 0)
    ? {}
    : { [field]: value };

export const enumOf = (prefix: string, name: string): string =>
  `${prefix}_${name.trim().toUpperCase().replaceAll(/[ -]+/g, "_")}`;

export const idOf = (prefix: string, name: string): string =>
  `${prefix}.${entitySlug(name)}`;

/** The parts of `text` between the matches of `separator` that stand outside brackets. */
export function splitOutside(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let from = 0;
  for (const match of text.matchAll(new RegExp(separator, "g"))) {
    const before = text.slice(0, match.index);
    if (before.split("(").length !== before.split(")").length) continue;
    parts.push(text.slice(from, match.index));
    from = match.index + match[0].length;
  }
  return [...parts, text.slice(from)];
}

/** The items of a printed list, such as `a, b, and c` or `a or b`. */
export const listOf = (text: string): string[] =>
  splitOutside(text, /, (?:and |or )?| and | or /)
    .map((part) => part.trim())
    .filter((part) => part !== "");

const ATTRIBUTES = [
  "Strength",
  "Dexterity",
  "Constitution",
  "Intelligence",
  "Wisdom",
  "Charisma",
];

/** The attribute of a printed name or its first three letters. */
export function attributeOf(text: string): string | undefined {
  const name = ATTRIBUTES.find((of) => of === text || of.slice(0, 3) === text);
  return name && enumOf("ATTRIBUTE", name);
}

/** The attributes of a printed list, or none when it names something else. */
export function attributesOf(text: string): string[] | undefined {
  const attributes = listOf(text).map(attributeOf);
  return attributes.every((of) => of !== undefined) ? attributes : undefined;
}

/** An effect that always holds. */
export const passive = (
  id: string,
  mechanic: Record<string, unknown>,
): Record<string, unknown> => ({
  id,
  activation: "ACTIVATION_PASSIVE",
  ...mechanic,
});

export const constant = (of: number): Record<string, unknown> => ({
  constant: of,
});
